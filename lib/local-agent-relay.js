import { randomUUID } from "node:crypto";

const QUEUE_PREFIX = "local-apps-agent:queue:";
const RESULT_PREFIX = "local-apps-agent:result:";
const RESULT_TTL_SECONDS = 60;
const INVENTORY_PREFIX = "local-apps-agent:inventory:v1:";

function scopedKey(prefix, userId) {
    if (typeof userId !== "string" || !userId.trim()) throw new Error("Authenticated user context is required.");
    return prefix + Buffer.from(userId).toString("base64url");
}
const INVENTORY_WAIT_MS = 23_000;
const DEBUG = process.env.LOCAL_AGENT_DEBUG !== "0";

function log(event, fields = {}, level = "info") {
    if (level === "debug" && !DEBUG) return;
    console.log(JSON.stringify({ time: new Date().toISOString(), level, component: "local-apps-relay", event, ...fields }));
}

async function redis(command, context = {}) {
    const url = process.env.UPSTASH_REDIS_REST_KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
    const operation = String(command[0] ?? "unknown");
    const started = Date.now();
    if (!url || !token) {
        log("redis_config_missing", { operation, ...context }, "error");
        throw new Error("Le relais local n’est pas configuré (Upstash Redis manquant).");
    }
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(command),
            cache: "no-store",
            signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) {
            log("redis_http_error", { operation, status: response.status, durationMs: Date.now() - started, ...context }, "error");
            throw new Error("Le relais Redis est momentanément indisponible.");
        }
        const data = await response.json();
        if (data.error) {
            log("redis_command_error", { operation, durationMs: Date.now() - started, ...context }, "error");
            throw new Error("Le relais Redis a refusé la commande.");
        }
        if (operation !== "RPOP" || data.result != null) {
            log("redis_command_ok", { operation, durationMs: Date.now() - started, ...context }, "debug");
        }
        return data.result;
    } catch (error) {
        if (error.name === "AbortError" || error.name === "TimeoutError" || error.cause) {
            log("redis_network_error", { operation, errorName: error.name, durationMs: Date.now() - started, ...context }, "error");
        }
        throw error;
    }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function snapshotCounts(snapshot) {
    return Object.fromEntries(Object.entries(snapshot.managers).map(([name, apps]) => [name, apps.length]));
}

export async function saveInventorySnapshot(snapshot, context = {}) {
    if (!snapshot || typeof snapshot !== "object" || !snapshot.managers || typeof snapshot.managers !== "object" || Array.isArray(snapshot.managers)) {
        throw new Error("Inventaire local invalide.");
    }
    const managers = Object.fromEntries(Object.entries(snapshot.managers).filter(([, apps]) => Array.isArray(apps)));
    const stored = { managers, collectedAt: snapshot.collectedAt ?? new Date().toISOString(), cachedAt: new Date().toISOString() };
    const serialized = JSON.stringify(stored);
    await redis(["SET", scopedKey(INVENTORY_PREFIX, context.userId), serialized], { requestId: context.requestId });
    log("inventory_cache_updated", {
        requestId: context.requestId,
        managerCounts: snapshotCounts(stored),
        totalCount: Object.values(stored.managers).reduce((sum, apps) => sum + apps.length, 0),
        sizeBytes: Buffer.byteLength(serialized),
        collectedAt: stored.collectedAt,
        cachedAt: stored.cachedAt,
        persistent: true,
    });
    return { cachedAt: stored.cachedAt, collectedAt: stored.collectedAt };
}

export async function getInventorySnapshot(userId) {
    const value = await redis(["GET", scopedKey(INVENTORY_PREFIX, userId)]);
    if (!value) {
        log("inventory_cache_empty", {}, "debug");
        return null;
    }
    try {
        const snapshot = JSON.parse(value);
        if (!snapshot?.managers || typeof snapshot.managers !== "object" || Array.isArray(snapshot.managers)) {
            throw new Error("Invalid snapshot shape");
        }
        const collectedTime = Date.parse(snapshot.collectedAt);
        log("inventory_cache_read", {
            managerCounts: snapshotCounts(snapshot),
            totalCount: Object.values(snapshot.managers).reduce((sum, apps) => sum + (Array.isArray(apps) ? apps.length : 0), 0),
            ageMs: Number.isFinite(collectedTime) ? Math.max(0, Date.now() - collectedTime) : null,
            cachedAt: snapshot.cachedAt,
        }, "debug");
        return snapshot;
    } catch (error) {
        log("inventory_cache_invalid", { errorName: error.name }, "error");
        throw new Error("Le cache d’inventaire est illisible.");
    }
}

export async function takeAgentTask(userId) {
    return redis(["RPOP", scopedKey(QUEUE_PREFIX, userId)]);
}

export async function queueInventoryRefresh(reason = "mcp_request", userId) {
    const id = randomUUID();
    const task = JSON.stringify({ id, method: "refresh_inventory", params: {} });
    await redis(["LPUSH", scopedKey(QUEUE_PREFIX, userId), task], { requestId: id });
    log("inventory_refresh_queued", { requestId: id, reason });
    return id;
}

function normalized(value) {
    return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function filterSnapshot(snapshot, params) {
    const query = normalized(params.query);
    const keywords = Array.isArray(params.keywords) ? params.keywords.map(normalized).filter(Boolean) : [];
    const terms = [...new Set([...(query ? query.split(/\s+/) : []), ...keywords])];
    const requestedManagers = Array.isArray(params.managers) ? new Set(params.managers) : null;
    const limit = Math.max(1, Math.min(500, Number(params.limit) || 50));
    const results = [];
    for (const [manager, apps] of Object.entries(snapshot.managers)) {
        if (!Array.isArray(apps) || (requestedManagers && !requestedManagers.has(manager))) continue;
        for (const app of apps) {
            const haystack = normalized(`${app.name} ${app.id ?? ""} ${app.version ?? ""} ${manager}`);
            if (terms.length && !terms.every(term => haystack.includes(term))) continue;
            results.push({ manager, ...app });
        }
    }
    const collectedTime = Date.parse(snapshot.collectedAt);
    return {
        results: results.slice(0, limit),
        totalMatches: results.length,
        truncated: results.length > limit,
        collectedAt: snapshot.collectedAt,
        cachedAt: snapshot.cachedAt,
        snapshotAgeSeconds: Number.isFinite(collectedTime) ? Math.floor(Math.max(0, Date.now() - collectedTime) / 1000) : null,
        refreshRequested: Boolean(params.refresh),
    };
}

export async function getCachedApplications(params = {}, userId) {
    log("mcp_inventory_query", {
        queryProvided: Boolean(params.query),
        keywordCount: params.keywords?.length ?? 0,
        managers: params.managers,
        limit: params.limit,
        refresh: Boolean(params.refresh),
    });
    let snapshot = await getInventorySnapshot(userId);
    if (params.refresh || !snapshot) {
        await queueInventoryRefresh(snapshot ? "explicit_refresh" : "initial_cache_fill", userId);
    }
    if (!snapshot) {
        log("inventory_cache_wait_started", { timeoutMs: INVENTORY_WAIT_MS });
        const deadline = Date.now() + INVENTORY_WAIT_MS;
        while (Date.now() < deadline) {
            await pause(500);
            snapshot = await getInventorySnapshot(userId);
            if (snapshot) break;
        }
    }
    if (!snapshot) {
        log("inventory_cache_wait_timeout", { timeoutMs: INVENTORY_WAIT_MS }, "error");
        throw new Error("Aucun inventaire n’est encore en cache. Connecte et démarre l’agent Linux une première fois.");
    }
    const result = filterSnapshot(snapshot, params);
    log("mcp_inventory_response", {
        totalMatches: result.totalMatches,
        returnedCount: result.results.length,
        truncated: result.truncated,
        snapshotAgeSeconds: result.snapshotAgeSeconds,
        refreshRequested: result.refreshRequested,
    });
    return result;
}


// Keep the legacy request/result relay available for agents using the result action.
export async function saveAgentResult(id, value, userId) {
    return redis(["SET", scopedKey(RESULT_PREFIX, userId) + ":" + id, JSON.stringify(value), "EX", String(RESULT_TTL_SECONDS)]);
}

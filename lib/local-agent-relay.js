import { randomUUID } from "node:crypto";

const QUEUE_KEY = "local-apps-agent:queue";
const RESULT_PREFIX = "local-apps-agent:result:";
const RESULT_TTL_SECONDS = 60;
const REQUEST_TIMEOUT_MS = 20_000;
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

export async function takeAgentTask() {
    return redis(["RPOP", QUEUE_KEY]);
}

export async function saveAgentResult(id, value) {
    return redis(["SET", `${RESULT_PREFIX}${id}`, JSON.stringify(value), "EX", String(RESULT_TTL_SECONDS)]);
}

export async function requestLocalAgent(method, params) {
    params = params ?? {};
    const id = randomUUID();
    const task = JSON.stringify({ id, method, params });
    const started = Date.now();
    log("mcp_request_started", {
        requestId: id,
        method,
        filters: { queryProvided: Boolean(params.query), keywordCount: params.keywords?.length ?? 0, managers: params.managers, limit: params.limit, refresh: Boolean(params.refresh) },
    });
    await redis(["LPUSH", QUEUE_KEY, task], { requestId: id });
    log("agent_task_queued", { requestId: id, method });
    const deadline = Date.now() + REQUEST_TIMEOUT_MS;
    let lastWaitLog = started;
    while (Date.now() < deadline) {
        const value = await redis(["GET", `${RESULT_PREFIX}${id}`], { requestId: id });
        if (value) {
            const result = JSON.parse(value);
            if (result.error) {
                log("agent_returned_error", { requestId: id, method, durationMs: Date.now() - started }, "error");
                throw new Error(result.error);
            }
            const data = result.result;
            log("agent_result_received", {
                requestId: id,
                method,
                durationMs: Date.now() - started,
                totalMatches: data.totalMatches,
                returnedCount: data.results?.length,
                truncated: data.truncated,
            });
            return result.result;
        }
        if (Date.now() - lastWaitLog >= 5000) {
            log("agent_result_waiting", { requestId: id, method, elapsedMs: Date.now() - started }, "debug");
            lastWaitLog = Date.now();
        }
        await pause(500);
    }
    await redis(["LREM", QUEUE_KEY, "1", task], { requestId: id }).catch(() => {});
    log("agent_request_timeout", { requestId: id, method, durationMs: Date.now() - started }, "error");
    throw new Error("L’agent Linux ne répond pas. Vérifie que le service est actif et que l’ordinateur est connecté.");
}

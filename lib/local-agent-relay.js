import { randomUUID } from "node:crypto";

const QUEUE_KEY = "local-apps-agent:queue";
const RESULT_PREFIX = "local-apps-agent:result:";
const RESULT_TTL_SECONDS = 60;
const REQUEST_TIMEOUT_MS = 20_000;

async function redis(command) {
    const url = process.env.UPSTASH_REDIS_REST_KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) throw new Error("Le relais local n’est pas configuré (Upstash Redis manquant).");
    const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(command),
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Le relais Redis est momentanément indisponible.");
    const data = await response.json();
    if (data.error) throw new Error("Le relais Redis a refusé la commande.");
    return data.result;
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function takeAgentTask() {
    return redis(["RPOP", QUEUE_KEY]);
}

export async function saveAgentResult(id, value) {
    return redis(["SET", `${RESULT_PREFIX}${id}`, JSON.stringify(value), "EX", String(RESULT_TTL_SECONDS)]);
}

export async function requestLocalAgent(method, params) {
    const id = randomUUID();
    const task = JSON.stringify({ id, method, params });
    await redis(["LPUSH", QUEUE_KEY, task]);
    const deadline = Date.now() + REQUEST_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const value = await redis(["GET", `${RESULT_PREFIX}${id}`]);
        if (value) {
            const result = JSON.parse(value);
            if (result.error) throw new Error(result.error);
            return result.result;
        }
        await pause(500);
    }
    await redis(["LREM", QUEUE_KEY, "1", task]).catch(() => {});
    throw new Error("L’agent Linux ne répond pas. Vérifie que le service est actif et que l’ordinateur est connecté.");
}

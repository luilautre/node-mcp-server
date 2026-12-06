import { timingSafeEqual } from "node:crypto";
import { saveAgentResult, saveInventorySnapshot, takeAgentTask } from "@/lib/local-agent-relay.js";

export const runtime = "nodejs";
export const maxDuration = 30;

function log(event, fields = {}, level = "info") {
    if (level === "debug" && process.env.LOCAL_AGENT_DEBUG === "0") return;
    console.log(JSON.stringify({ time: new Date().toISOString(), level, component: "local-apps-agent-api", event, ...fields }));
}

function authorized(request) {
    const expected = process.env.LOCAL_AGENT_TOKEN;
    const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (!expected || !supplied) return false;
    const expectedBytes = Buffer.from(expected);
    const suppliedBytes = Buffer.from(supplied);
    return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

export async function POST(request) {
    const started = Date.now();
    if (!authorized(request)) {
        log("agent_auth_rejected", { method: request.method, path: "/api/agent" }, "warn");
        return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    let body;
    try { body = await request.json(); }
    catch {
        log("agent_invalid_json", {}, "warn");
        return Response.json({ error: "Invalid JSON" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        log("agent_invalid_body", {}, "warn");
        return Response.json({ error: "Invalid request" }, { status: 400 });
    }

    if (body.action === "inventory") {
        const requestId = typeof body.requestId === "string" && body.requestId.length <= 100 ? body.requestId : undefined;
        try {
            const saved = await saveInventorySnapshot(body.inventory, { requestId });
            log("agent_inventory_received", { requestId, durationMs: Date.now() - started, cachedAt: saved.cachedAt, collectedAt: saved.collectedAt });
            return Response.json({ ok: true, ...saved });
        } catch (error) {
            log("agent_inventory_rejected", { requestId, errorName: error.name, durationMs: Date.now() - started }, "error");
            return Response.json({ error: "Could not cache inventory" }, { status: 400 });
        }
    }

    if (body.action === "result") {
        if (typeof body.id !== "string" || body.id.length > 100) {
            log("agent_result_invalid_id", {}, "warn");
            return Response.json({ error: "Invalid id" }, { status: 400 });
        }
        try {
            await saveAgentResult(body.id, { result: body.result, error: body.error });
            const data = body.result;
            log("agent_result_saved", {
                requestId: body.id,
                durationMs: Date.now() - started,
                failed: Boolean(body.error),
                totalMatches: data?.totalMatches,
                returnedCount: data?.results?.length,
                truncated: data?.truncated,
            });
            return Response.json({ ok: true });
        } catch (error) {
            log("agent_result_save_failed", { requestId: body.id, errorName: error.name, durationMs: Date.now() - started }, "error");
            return Response.json({ error: "Could not save result" }, { status: 503 });
        }
    }
    if (body.action !== "poll") {
        log("agent_unknown_action", { action: String(body.action ?? "") }, "warn");
        return Response.json({ error: "Unknown action" }, { status: 400 });
    }

    log("agent_poll_started");
    const deadline = Date.now() + 21_000;
    let polls = 0;
    while (Date.now() < deadline) {
        polls += 1;
        try {
            const task = await takeAgentTask();
            if (task) {
                const parsed = JSON.parse(task);
                log("agent_task_delivered", { requestId: parsed.id, method: parsed.method, polls, durationMs: Date.now() - started });
                return Response.json({ task: parsed });
            }
        } catch (error) {
            log("agent_poll_redis_failed", { errorName: error.name, polls, durationMs: Date.now() - started }, "error");
            return Response.json({ error: "Relay unavailable" }, { status: 503 });
        }
        if (polls % 5 === 0) log("agent_poll_waiting", { polls, elapsedMs: Date.now() - started }, "debug");
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    log("agent_poll_idle", { polls, durationMs: Date.now() - started }, "debug");
    return Response.json({ task: null });
}

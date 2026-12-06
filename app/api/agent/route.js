import { timingSafeEqual } from "node:crypto";
import { saveAgentResult, takeAgentTask } from "@/lib/local-agent-relay.js";

export const runtime = "nodejs";
export const maxDuration = 30;

function authorized(request) {
    const expected = process.env.LOCAL_AGENT_TOKEN;
    const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (!expected || !supplied) return false;
    const expectedBytes = Buffer.from(expected);
    const suppliedBytes = Buffer.from(supplied);
    return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

export async function POST(request) {
    if (!authorized(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
    let body;
    try { body = await request.json(); }
    catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "Invalid request" }, { status: 400 });

    if (body.action === "result") {
        if (typeof body.id !== "string" || body.id.length > 100) return Response.json({ error: "Invalid id" }, { status: 400 });
        await saveAgentResult(body.id, { result: body.result, error: body.error });
        return Response.json({ ok: true });
    }
    if (body.action !== "poll") return Response.json({ error: "Unknown action" }, { status: 400 });

    const deadline = Date.now() + 21_000;
    while (Date.now() < deadline) {
        const task = await takeAgentTask();
        if (task) return Response.json({ task: JSON.parse(task) });
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    return Response.json({ task: null });
}

import { AsyncLocalStorage } from "node:async_hooks";
import { createPublicKey, timingSafeEqual, verify as verifySignature } from "node:crypto";

const requestContext = new AsyncLocalStorage();
const JWKS_CACHE_MS = 5 * 60 * 1000;
let jwksCache = null;

function bearerToken(request) {
    const value = request.headers.get("authorization") ?? "";
    const match = value.match(/^Bearer\s+([^\s]+)$/i);
    return match?.[1] ?? null;
}

function safeEqual(left, right) {
    if (!left || !right) return false;
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && timingSafeEqual(a, b);
}

function decodeJsonSegment(segment) {
    if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
    try { return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")); }
    catch { return null; }
}

async function loadJwks(force = false) {
    const uri = process.env.OIDC_JWKS_URI;
    if (!uri) throw new Error("OIDC_JWKS_URI is not configured");
    if (!force && jwksCache && jwksCache.expiresAt > Date.now()) return jwksCache.keys;
    const response = await fetch(uri, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("OIDC JWKS endpoint is unavailable");
    const document = await response.json();
    if (!Array.isArray(document.keys)) throw new Error("Invalid OIDC JWKS document");
    jwksCache = { keys: document.keys, expiresAt: Date.now() + JWKS_CACHE_MS };
    return jwksCache.keys;
}

async function verifyOidcAccessToken(request, audience, requiredScope) {
    const issuer = process.env.OIDC_ISSUER;
    const token = bearerToken(request);
    if (!issuer || !process.env.OIDC_JWKS_URI || !audience || !token || token.length > 16384) return null;

    try {
        const parts = token.split(".");
        if (parts.length !== 3) return null;
        const header = decodeJsonSegment(parts[0]);
        const claims = decodeJsonSegment(parts[1]);
        if (!header || !claims || header.alg !== "RS256" || typeof header.kid !== "string") return null;
        if (header.crit !== undefined) return null;

        let keys = await loadJwks();
        let jwk = keys.find(key => key.kid === header.kid);
        if (!jwk) {
            keys = await loadJwks(true);
            jwk = keys.find(key => key.kid === header.kid);
        }
        if (!jwk || jwk.kty !== "RSA" || (jwk.use && jwk.use !== "sig") || (jwk.alg && jwk.alg !== "RS256")) return null;

        const publicKey = createPublicKey({ key: jwk, format: "jwk" });
        const validSignature = verifySignature(
            "RSA-SHA256",
            Buffer.from(parts[0] + "." + parts[1]),
            publicKey,
            Buffer.from(parts[2], "base64url")
        );
        if (!validSignature) return null;

        const now = Math.floor(Date.now() / 1000);
        const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        const scopes = typeof claims.scope === "string" ? claims.scope.split(/\s+/) : [];
        if (claims.iss !== issuer || !audiences.includes(audience)) return null;
        if (!Number.isFinite(claims.exp) || claims.exp <= now) return null;
        if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 30)) return null;
        if (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat > now + 30)) return null;
        if (!scopes.includes(requiredScope)) return null;
        if (typeof claims.sub !== "string" || !claims.sub.trim() || claims.sub.length > 255) return null;

        return { userId: claims.sub, issuer: claims.iss };
    } catch (error) {
        console.error(JSON.stringify({ time: new Date().toISOString(), level: "error", component: "oidc-auth", event: "token_validation_failed", errorName: error?.name ?? "Error" }));
        return null;
    }
}

function legacyIdentity(request, secretName) {
    const expected = process.env[secretName];
    const supplied = bearerToken(request);
    return safeEqual(expected, supplied) ? { userId: "legacy" } : null;
}

export async function authenticateMcpRequest(request) {
    if (process.env.OIDC_ISSUER) {
        return verifyOidcAccessToken(request, process.env.MCP_OIDC_AUDIENCE, "mcp:access");
    }
    return legacyIdentity(request, "MCP_TOKEN");
}

export async function authenticateAgentRequest(request) {
    if (process.env.OIDC_ISSUER) {
        return verifyOidcAccessToken(request, process.env.AGENT_OIDC_AUDIENCE, "agent:access");
    }
    return legacyIdentity(request, "LOCAL_AGENT_TOKEN");
}

export function getCurrentUserId() {
    const identity = requestContext.getStore();
    if (!identity?.userId) throw new Error("No authenticated user context is available");
    return identity.userId;
}

export function protect(handler) {
    return async (request, ...args) => {
        const identity = await authenticateMcpRequest(request);
        if (!identity) {
            const headers = { "WWW-Authenticate": "Bearer" };
            if (process.env.OIDC_ISSUER) {
                const base = process.env.PUBLIC_BASE_URL || new URL(request.url).origin;
                const metadata = new URL("/.well-known/oauth-protected-resource/api/mcp", base).toString();
                headers["WWW-Authenticate"] = 'Bearer resource_metadata="' + metadata + '"';
            }
            return new Response("Unauthorized", { status: 401, headers });
        }
        return requestContext.run(identity, () => handler(request, ...args));
    };
}

export function getProtectedResourceMetadata(request) {
    const issuer = process.env.OIDC_ISSUER;
    if (!issuer) {
        return Response.json({ error: "OAuth2/OIDC is not configured" }, { status: 503 });
    }
    const base = process.env.PUBLIC_BASE_URL || new URL(request.url).origin;
    const resource = new URL("/api/mcp", base).toString();
    return Response.json({
        resource,
        authorization_servers: [issuer],
        scopes_supported: ["mcp:access"],
        bearer_methods_supported: ["header"],
        resource_name: "Node API MCP"
    }, { headers: { "Cache-Control": "public, max-age=300" } });
}

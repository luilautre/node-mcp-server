export function authenticate(request) {
    const token = process.env.MCP_TOKEN;

    if (!token) {
        return false;
    }

    return request.headers.get("authorization") === `Bearer ${token}`;
}

export function protect(handler) {
    return async (request, ...args) => {
        if (!authenticate(request)) {
            console.warn(JSON.stringify({
                time: new Date().toISOString(),
                level: "warn",
                component: "mcp-auth",
                event: process.env.MCP_TOKEN ? "mcp_auth_rejected" : "mcp_token_not_configured",
                method: request.method,
                path: new URL(request.url).pathname,
                authorizationHeaderPresent: Boolean(request.headers.get("authorization")),
            }));
            return new Response("Unauthorized", {
                status: 401,
                headers: {
                    "WWW-Authenticate": "Bearer"
                }
            });
        }

        console.info(JSON.stringify({
            time: new Date().toISOString(),
            level: "info",
            component: "mcp-auth",
            event: "mcp_auth_accepted",
            method: request.method,
            path: new URL(request.url).pathname,
        }));
        return handler(request, ...args);
    };
}

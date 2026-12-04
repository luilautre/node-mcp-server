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
            return new Response("Unauthorized", {
                status: 401,
                headers: {
                    "WWW-Authenticate": "Bearer"
                }
            });
        }

        return handler(request, ...args);
    };
}
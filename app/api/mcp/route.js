import { createMcpHandler } from "mcp-handler";
import { z } from "zod";

const handler = createMcpHandler((server) => {

    // Salutations
    server.registerTool(
        "hello",
        {
            description: "Retourne un message personnalisé",
            inputSchema: z.object({
                name: z.string()
            })
        },
        async ({ name }) => ({
            content: [{
                type: "text",
                text: JSON.stringify({
                    success: true,
                    message: `Bonjour ${name} !`,
                    runtime: "Node.js"
                })
            }]
        })
    );

    // Calculatrice
    server.registerTool(
        "calculate",
        {
            description: "Additionne deux nombres",
            inputSchema: z.object({
                a: z.number(),
                b: z.number()
            })
        },
        async ({ a, b }) => ({
            content: [{
                type: "text",
                text: JSON.stringify({
                    result: a + b
                })
            }]
        })
    );

    // Informations serveur
    server.registerTool(
        "server_info",
        {
            description: "Retourne les informations du serveur",
            inputSchema: z.object({})
        },
        async () => ({
            content: [{
                type: "text",
                text: JSON.stringify({
                    name: "Node API MCP",
                    version: "1.0.0",
                    node: process.version,
                    platform: process.platform
                })
            }]
        })
    );

});

function authenticate(request) {
    const token = process.env.MCP_TOKEN;

    if (!token) {
        return false;
    }

    return request.headers.get("authorization") === `Bearer ${token}`;
}

function protect(handler) {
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

export const GET = protect(handler);
export const POST = protect(handler);
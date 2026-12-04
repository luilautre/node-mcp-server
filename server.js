import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({
    name: "node-api-mcp",
    version: "1.0.0"
});

// Stockage des routes API
const routes = new Map();

// Enregistrement d'une route Node.js
function registerRoute(name, description, schema, handler) {
    routes.set(name, { description, schema, handler });

    server.tool(
        name,
        description,
        schema,
        async (params) => {
            try {
                const result = await handler(params);

                return {
                    content: [{
                        type: "text",
                        text: JSON.stringify(result, null, 2)
                    }]
                };
            } catch (error) {
                return {
                    isError: true,
                    content: [{
                        type: "text",
                        text: error.message
                    }]
                };
            }
        }
    );
}

// API de démonstration
registerRoute(
    "hello",
    "Retourne un message personnalisé",
    {
        name: z.string().describe("Nom de la personne")
    },
    async ({ name }) => ({
        success: true,
        message: `Bonjour ${name} !`,
        runtime: "Node.js"
    })
);

registerRoute(
    "calculate",
    "Effectue une addition",
    {
        a: z.number(),
        b: z.number()
    },
    async ({ a, b }) => ({
        result: a + b
    })
);

registerRoute(
    "server_info",
    "Informations sur le serveur",
    {},
    async () => ({
        name: "Node API MCP",
        version: "1.0.0",
        node: process.version,
        platform: process.platform,
        routes: [...routes.keys()]
    })
);

// Démarrage MCP
const transport = new StdioServerTransport();

await server.connect(transport);

console.error("Node API MCP démarré !");
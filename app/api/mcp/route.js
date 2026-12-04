import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { protect } from "@/lib/auth.js";            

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

    // Calculatrice avec affichage MCP Apps
    server.registerTool(
        "calculate",
        {
            description: "Additionne deux nombres et affiche le résultat",
            inputSchema: z.object({
                a: z.number(),
                b: z.number()
            }),
            _meta: {
                ui: {
                    resourceUri: WIDGET_URI
                }
            }
        },
        async ({ a, b }) => {
            const data = {
                result: a + b,
                comment: "Pourquoi faire simple quand on peut faire compliqué ?"
            };

            return {
                // Contenu utilisable sans widget.
                content: [{
                    type: "text",
                    text: JSON.stringify(data)
                }],

                // Données directement utilisées par le widget.
                structuredContent: data
            };
        }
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

export const GET = protect(handler);
export const POST = protect(handler);
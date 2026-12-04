import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { protect } from "@/lib/auth.js";

const WIDGET_URI = "ui://mon-mcp/calculatrice.html";
const WIDGET_MIME = "text/html;profile=mcp-app";

const widgetHtml = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Résultat du calcul</title>
  <style>
    body {
      font-family: system-ui, sans-serif;
      padding: 12px;
      margin: 0;
    }
    #result { font-weight: 600; }
    #comment { opacity: 0.8; }
  </style>
</head>
<body>
  <p id="result"></p>
  <p id="comment">En attente du résultat…</p>

  <script>
    const resultEl = document.getElementById("result");
    const commentEl = document.getElementById("comment");

    function send(message) {
      window.parent.postMessage({
        jsonrpc: "2.0",
        ...message
      }, "*");
    }

    window.addEventListener("message", (event) => {
      // N'accepter que les messages de l'application hôte.
      if (event.source !== window.parent) return;

      const message = event.data;
      if (!message || message.jsonrpc !== "2.0") return;

      // Réponse à l'initialisation du bridge.
      if (message.id === 1) {
        if (message.error) {
          commentEl.textContent = "Impossible d'initialiser le widget.";
          return;
        }

        if ("result" in message) {
          send({
            method: "ui/notifications/initialized",
            params: {}
          });
        }
      }

      // Réception du résultat de calculate.
      if (message.method === "ui/notifications/tool-result") {
        const data = message.params?.structuredContent;
        if (!data) return;

        resultEl.textContent = "Résultat : " + String(data.result ?? "");
        commentEl.textContent = String(data.comment ?? "");
      }
    });

    // Initialiser la communication avec le client MCP Apps.
    send({
      id: 1,
      method: "ui/initialize",
      params: {
        protocolVersion: "2026-01-26",
        appInfo: {
          name: "mon-mcp-calculatrice",
          version: "1.0.0"
        },
        appCapabilities: {}
      }
    });
  </script>
</body>
</html>`;

const handler = createMcpHandler((server) => {
    server.registerResource(
        "calculatrice-widget",
        WIDGET_URI,
        {
            mimeType: WIDGET_MIME
        },
        async () => ({
            contents: [{
                uri: WIDGET_URI,
                mimeType: WIDGET_MIME,
                text: widgetHtml
            }]
        })
    );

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
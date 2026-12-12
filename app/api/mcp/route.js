import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { getCurrentUserId, protect } from "@/lib/auth.js";
import { getCachedApplications } from "@/lib/local-agent-relay.js";

export const maxDuration = 30;
export const runtime = "nodejs";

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
            }),
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false
            }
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
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false
            },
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
            inputSchema: z.object({}),
            annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
                openWorldHint: false
            }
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

    const appSearchSchema = {
        query: z.string().optional().describe("Mots à rechercher dans le nom, l’identifiant, la version ou le gestionnaire."),
        keywords: z.array(z.string()).optional().describe("Mots supplémentaires à rechercher; tous doivent correspondre."),
        managers: z.array(z.enum(["apt", "snap", "flatpak", "rpm", "pacman", "brew", "pipx"])).optional(),
        limit: z.number().int().min(1).max(500).optional().describe("Nombre maximal de résultats (maximum 500)."),
        refresh: z.boolean().optional().describe("Demander un rafraîchissement du cache en arrière-plan; la réponse utilise l’instantané déjà en cache."),
    };

    server.registerTool("list_installed_apps", {
        description: "Liste les applications du dernier inventaire complet enregistré par le serveur. Fonctionne même si l’ordinateur Linux est hors ligne; indique l’âge du cache et limite le nombre de résultats.",
        inputSchema: z.object(appSearchSchema),
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        }
    }, async (params) => {
        try {
            return { content: [{ type: "text", text: JSON.stringify(await getCachedApplications(params, getCurrentUserId())) }] };
        } catch (error) {
            return { isError: true, content: [{ type: "text", text: error.message }] };
        }
    });

    server.registerTool("search_installed_apps", {
        description: "Recherche dans le dernier inventaire complet enregistré par le serveur, même si l’ordinateur Linux est hors ligne. Tous les mots de query et keywords doivent correspondre; indique l’âge du cache.",
        inputSchema: z.object(appSearchSchema),
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        }
    }, async (params) => {
        try {
            return { content: [{ type: "text", text: JSON.stringify(await getCachedApplications(params, getCurrentUserId())) }] };
        } catch (error) {
            return { isError: true, content: [{ type: "text", text: error.message }] };
        }
    });

});

export const GET = protect(handler);
export const POST = protect(handler);

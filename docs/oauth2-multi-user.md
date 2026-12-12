# OAuth2/OIDC multi-utilisateur

## Architecture retenue

Le serveur d'identité auto-hébergé recommandé est Keycloak. Il est l'unique émetteur des jetons utilisés par le MCP et par les agents Linux. Google et GitHub sont ajoutés comme fournisseurs d'identité en amont dans Keycloak (Identity Providers) ; ils ne deviennent pas des autorités séparées pour les API.

Après connexion, Keycloak émet un jeton d'accès dont le claim `sub` est l'identifiant interne de l'utilisateur Keycloak. Le serveur vérifie la signature RS256 avec les clés publiques JWKS, puis vérifie l'émetteur, l'audience, l'expiration et le scope requis. Le `sub` détermine l'espace Redis de l'utilisateur.

Les clés d'inventaire, de file de tâches et de résultats sont séparées par utilisateur. Un agent ne peut donc récupérer que les tâches de son compte et le MCP ne consulte que l'inventaire de l'utilisateur authentifié.

## Déployer Keycloak

Déployer une instance Keycloak persistante derrière HTTPS, avec une base PostgreSQL persistante. L'URL publique du realm doit être stable. Exemple d'émetteur : `https://auth.example.com/realms/mon-mcp`.

Dans le realm `mon-mcp` :

1. Créer un client public `linux-agent` et activer le flux OAuth 2.0 Device Authorization Grant.
2. Créer/assigner le scope client `agent:access` et un mapper Audience qui ajoute `linux-agent` au claim `aud` des jetons d'accès.
3. Créer les clients OAuth des applications MCP (Authorization Code avec PKCE S256), leur attribuer le scope `mcp:access` et un mapper Audience qui ajoute `mcp-api` au claim `aud`.
4. Vérifier que les scopes apparaissent bien dans le claim `scope` des access tokens. Le serveur exige exactement `agent:access` ou `mcp:access` selon la route.
5. Dans Identity Providers, ajouter Google et GitHub avec leurs identifiants client et secrets configurés chez ces fournisseurs. Ne jamais placer ces secrets dans le dépôt.

Keycloak doit conserver un compte utilisateur interne stable. Si une même personne se connecte via plusieurs fournisseurs, configure le rattachement/liaison des identités dans Keycloak ; sinon Keycloak peut créer plusieurs comptes internes, donc plusieurs espaces de données.

Documentation officielle :
- https://www.keycloak.org/securing-apps/oidc-layers
- https://www.keycloak.org/docs/latest/server_admin/#_device-authorization-grant
- https://www.keycloak.org/docs/latest/server_admin/#_identity_broker

## Variables d'environnement de l'API

Configurer dans l'environnement de déploiement :

- `OIDC_ISSUER` : URL exacte de l'émetteur du realm, sans slash final.
- `OIDC_JWKS_URI` : URL des certificats JWKS du realm, généralement `https://auth.example.com/realms/mon-mcp/protocol/openid-connect/certs`.
- `MCP_OIDC_AUDIENCE=mcp-api`.
- `AGENT_OIDC_AUDIENCE=linux-agent`.
- `PUBLIC_BASE_URL` : URL publique HTTPS de ce serveur MCP.
- Les deux variables Upstash Redis habituelles.

Dès que `OIDC_ISSUER` est défini, les anciens jetons statiques `MCP_TOKEN` et `LOCAL_AGENT_TOKEN` ne sont plus acceptés. Le mode statique n'existe que pour faciliter une migration temporaire quand `OIDC_ISSUER` est absent ; il représente un compte unique `legacy` et ne fournit pas d'isolation multi-utilisateur.

## Connexion de l'agent Linux (Device Authorization Grant)

L'agent Linux doit être un client public Keycloak et demander `openid profile agent:access`.

1. Il appelle l'endpoint de device authorization :

~~~bash
curl -X POST "$OIDC_ISSUER/protocol/openid-connect/auth/device" \
  -d "client_id=linux-agent" \
  -d "scope=openid profile agent:access"
~~~

2. Il affiche à l'utilisateur le `verification_uri` et le `user_code` retournés.
3. Il interroge ensuite l'endpoint token avec le `device_code` jusqu'à validation, en respectant `interval` et les erreurs `authorization_pending` / `slow_down` :

~~~bash
curl -X POST "$OIDC_ISSUER/protocol/openid-connect/token" \
  -d "grant_type=urn:ietf:params:oauth:grant-type:device_code" \
  -d "client_id=linux-agent" \
  -d "device_code=DEVICE_CODE"
~~~

4. L'agent conserve le refresh token de façon protégée, renouvelle l'access token avec `grant_type=refresh_token`, puis appelle `/api/agent` avec `Authorization: Bearer ACCESS_TOKEN`.
5. Il doit utiliser le même compte Keycloak à chaque démarrage. Le serveur lie automatiquement l'inventaire, les tâches et les résultats au `sub` du jeton.

Le dépôt actuel ne contient pas le programme client Linux : cette adaptation du client (device flow, stockage sécurisé et renouvellement du jeton) reste à appliquer dans son propre dépôt/script.

## Connexion des clients MCP

Les clients MCP doivent utiliser OAuth2 Authorization Code avec PKCE S256, demander `mcp:access` et recevoir `mcp-api` dans leur audience. Le serveur publie les métadonnées Protected Resource aux URLs :

- `/.well-known/oauth-protected-resource`
- `/.well-known/oauth-protected-resource/api/mcp`

Chaque utilisateur MCP voit uniquement son inventaire. Les clients MCP ne doivent pas réutiliser un access token d'agent Linux : audiences et scopes sont distincts.

## Migration des données existantes

L'ancien inventaire Redis global n'est volontairement pas copié dans les espaces des nouveaux utilisateurs : le copier partout divulguerait les applications d'un utilisateur aux autres. Après activation d'OIDC, chaque utilisateur doit connecter son agent Linux afin de remplir son propre inventaire. Les données globales historiques restent dans Redis mais ne sont plus lues par les routes cloisonnées.

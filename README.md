# HaloPSA MCP Server

A Model Context Protocol (MCP) server for interacting with HaloPSA, featuring a decision tree architecture for efficient tool loading.

## One-Click Deployment

> [!NOTE]
> **DigitalOcean App Platform** deploys the prebuilt release image
> `ghcr.io/wyre-ai/halopsa-mcp:latest`. The image is public, so no GitHub token or
> registry credentials are needed. App Platform does not automatically redeploy
> from GitHub Container Registry when a new image is pushed; manually redeploy the
> app to pick up a newer release.

> [!IMPORTANT]
> **Before deploying to Cloudflare Workers:** this server depends on `@wyre-technology/node-halopsa`,
> which is hosted on the **GitHub Packages** npm registry. GitHub Packages has no
> anonymous access — even though the package is public, every `npm install` needs a
> token. The cloud builder runs `npm install` for you, so you must give it one, or
> the build fails with `npm error 401 Unauthorized ... npm.pkg.github.com`.
>
> 1. Create a GitHub **Personal Access Token** with the `read:packages` scope
>    ([classic token](https://github.com/settings/tokens/new?scopes=read:packages&description=halopsa-mcp%20deploy)).
>    Any GitHub account works — you do **not** need to be a member of the
>    `wyre-technology` org to read its public packages.
> 2. Set a build variable named **`NODE_AUTH_TOKEN`** to your PAT
>    (Workers → Settings → Build → Variables and Secrets).

[![Deploy to DO](https://www.deploytodo.com/do-btn-blue.svg)](https://cloud.digitalocean.com/apps/new?repo=https://github.com/WYRE-AI/halopsa-mcp/tree/main)

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/WYRE-AI/halopsa-mcp)

> [!NOTE]
> The DigitalOcean target deploys the prebuilt image `ghcr.io/wyre-ai/halopsa-mcp:latest`
> and runs the complete MCP server over HTTP — this is the recommended path for operators. The Cloudflare
> Workers target is currently a thin entrypoint (the `/mcp` route returns 501 until
> the Workers transport adapter lands) and is best suited to gateway-style
> deployments; for a full self-hosted server prefer DigitalOcean or the prebuilt
> container image (`ghcr.io/wyre-ai/halopsa-mcp`).

**Existing DigitalOcean apps:** Apps created from the old spec built from source using a `GITHUB_TOKEN` build variable. That build variable is no longer used, and rebuilds of those apps will now fail. Edit your existing app's spec: in the DigitalOcean console, open **App Settings > App Spec**, or save the current spec with `doctl apps spec get <app-id> > app.yaml`. Remove the service's `github`, `dockerfile_path`, and `source_dir` (if present), remove the old `GITHUB_TOKEN` build variable, and add the following image source. Keep your other environment variables, secrets, and settings. Save the console changes, or apply the edited file with `doctl apps update <app-id> --spec app.yaml`. Don't apply this repository's `.do/app.yaml` directly: it is a deployment template wrapped in `spec:` and does not contain your app's environment variable values.

```yaml
image:
  registry_type: GHCR
  registry: wyre-ai
  repository: halopsa-mcp
  tag: latest
```

Alternatively, the **Deploy to DO** button above creates a **new** app; it does not update your existing app. Set the new app's environment variables and secrets from the old app (the old `GITHUB_TOKEN` is no longer needed), then move any custom domains or client connections to the new app. Once you have verified that the new app works, delete the old app.

**Pinning the DigitalOcean image:** The deploy spec (`.do/app.yaml` and `.do/deploy.template.yaml`) uses `latest` by default. For production, we recommend pinning to a specific release. Set `tag:` to a release tag, for example:

```yaml
tag: v1.10.6
```

To pin an exact image instead (this digest is v1.10.6), remove `tag:` and set `digest:` under `image:`:

```yaml
digest: sha256:9183166421ada52a6116ffafc802cb56f91e144c4dc65e71ecd66701f457b6f0
```

Use either `tag:` or `digest:`, not both. When you are ready to update a pinned app, change the pinned value and redeploy. See the [DigitalOcean app spec reference](https://docs.digitalocean.com/products/app-platform/reference/app-spec/) for details.

Docker images built directly from source require a BuildKit secret named `npmrc`
containing your GitHub Packages registry configuration and a token with the
`read:packages` scope:

```bash
docker build --secret id=npmrc,src=/path/to/npmrc -t halopsa-mcp .
```

## Architecture

This MCP server uses a **hierarchical tool loading approach** instead of exposing all tools upfront:

1. **Navigation Phase**: Initially exposes only a navigation tool (`halopsa_navigate`)
2. **Domain Selection**: User selects a domain (tickets, clients, assets, agents, invoices, categories, statuses, items, contracts)
3. **Domain Tools**: Server exposes domain-specific tools after selection
4. **Lazy Loading**: Domain handlers and the HaloPSA client are loaded on-demand

This architecture provides:
- Reduced cognitive load (fewer tools to choose from)
- Faster initial load times
- Better organization of related operations
- Clear navigation state

### Interactive Ticket Card (MCP Apps)

`halopsa_tickets_get` renders as an interactive card in MCP Apps hosts
(Claude Desktop/web) with an in-card "Add note" round-trip via
`halopsa_tickets_add_action`; plain-JSON behavior is unchanged in other hosts.
The card is neutral by default and brandable via `window.__BRAND__` injection
or `MCP_BRAND_*` env vars (`MCP_BRAND_NAME`, `MCP_BRAND_LOGO_URL`,
`MCP_BRAND_PRIMARY_COLOR`, `MCP_BRAND_ACCENT_COLOR`, `MCP_BRAND_BG`,
`MCP_BRAND_TEXT`) — no rebuild needed.

## Installation

This package is published to the **GitHub Packages** npm registry, which requires a
token even for public packages. Authenticate once, then install:

```bash
# Authenticate npm to GitHub Packages (token needs the read:packages scope)
export NODE_AUTH_TOKEN=$(gh auth token)   # or a PAT with read:packages

npm install @wyre-ai/halopsa-mcp
```

The repo's `.npmrc` already points the `@wyre-technology` scope at GitHub Packages and
reads the token from `NODE_AUTH_TOKEN`, so no further config is needed.

## Configuration

We recommend granting your Halo API app the All Standard (`all:standard`)
permission. By default, the connector asks for All Standard. If HaloPSA rejects
it as an invalid scope, the connector falls back to All (`all`) for apps set to
All, so those apps still work.

The connector requests only these scopes. Adding `all:teams` to the Halo API
app does not add it to the token request. With All Standard, team-scoped reads
are limited to what `all:standard` allows.

Set the following environment variables:

| Variable | Required | Description |
|----------|----------|-------------|
| `HALOPSA_CLIENT_ID` | Yes | OAuth 2.0 Client ID |
| `HALOPSA_CLIENT_SECRET` | Yes | OAuth 2.0 Client Secret |
| `HALOPSA_TENANT` | One of | Tenant name (e.g., `yourcompany`) |
| `HALOPSA_BASE_URL` | these | Explicit base URL (e.g., `https://yourcompany.halopsa.com`) |
| `CHANGE_RECEIPTS` | No | Change receipt mode (`off`, `header`, or `on`). Defaults to `off`. |

## Change receipts (pilot)

Ticket updates and actions can return an opt-in change receipt in MCP metadata. The receipt records field names, entity IDs, and any warning codes. Ticket update undo is planned for phase 2. See the schema and opt-in settings in [Change receipts](docs/CHANGE_RECEIPTS.md).

## Usage

### Running Standalone

```bash
# Set credentials
export HALOPSA_CLIENT_ID="your-client-id"
export HALOPSA_CLIENT_SECRET="your-client-secret"
export HALOPSA_TENANT="yourcompany"

# Run the server
npx @wyre-ai/halopsa-mcp
```

### Claude Desktop Configuration

Add to your Claude Desktop `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "halopsa": {
      "command": "npx",
      "args": ["@wyre-ai/halopsa-mcp"],
      "env": {
        "HALOPSA_CLIENT_ID": "your-client-id",
        "HALOPSA_CLIENT_SECRET": "your-client-secret",
        "HALOPSA_TENANT": "yourcompany"
      }
    }
  }
}
```

### Docker

`$HOME/.npmrc` must contain your GitHub Packages registry configuration for `@wyre-ai` on `npm.pkg.github.com` and a token with the `read:packages` scope.

```bash
DOCKER_BUILDKIT=1 docker build --secret id=npmrc,src="$HOME/.npmrc" -t halopsa-mcp .
docker run -e HALOPSA_CLIENT_ID=xxx -e HALOPSA_CLIENT_SECRET=xxx -e HALOPSA_TENANT=yourcompany halopsa-mcp
```

## Available Domains

### Tickets
Manage support tickets, create new tickets, update status, add actions/notes.

Tools:
- `halopsa_tickets_list` - List tickets with filters (`category_1` only; `category_2`–`category_4` are rejected)
- `halopsa_tickets_get` - Get ticket details
- `halopsa_tickets_create` - Create a new ticket (optional `category_1`–`category_4`)
- `halopsa_tickets_update` - Update an existing ticket (optional `category_1`–`category_4`)
- `halopsa_tickets_add_action` - Add a note/action to a ticket. Supply time spent in minutes using `time_minutes` (preferred) or the deprecated `timetaken` alias. The server converts minutes to Halo decimal hours (15 minutes → 0.25 hours); `time_minutes` wins when both are supplied. Values must be finite and non-negative; zero is allowed.

### Categories
Look up Halo ticket categories so triage can assign `category_1`–`category_4` (the category name, matched to its level).

Tools:
- `halopsa_categories_list` - List one page of ticket categories (`limit` defaults to 50; `page_no` starts at 1)
- `halopsa_categories_get` - Get a category by ID

### Statuses
Look up Halo ticket statuses (id and name). Records are returned as Halo supplies them.

Tools:
- `halopsa_statuses_list` - List one page of statuses (`limit` defaults to 50; `page_no` starts at 1)
- `halopsa_statuses_get` - Get a status by ID

### Items
Read the Halo items catalog (products, services, bundles).

Tools:
- `halopsa_items_list` - List one page of catalog items; filter by `type`, `category`, `supplier_id`, `inactive`, or `search` (filters are sent to Halo as query parameters and are best-effort until checked against a tenant)
- `halopsa_items_get` - Get a catalog item by ID

### Contracts
Read Halo client contracts. Records are returned as Halo supplies them.

Tools:
- `halopsa_contracts_list` - List one page of contracts; filter by `client_id`, `site_id`, `status`, `type`, `inactive`, or `search` (filters are sent to Halo as query parameters and are best-effort until checked against a tenant)
- `halopsa_contracts_get` - Get a contract by ID

### Clients
Manage companies/clients in HaloPSA.

Tools:
- `halopsa_clients_list` - List clients
- `halopsa_clients_get` - Get client details
- `halopsa_clients_create` - Create a new client
- `halopsa_clients_search` - Search clients by name

### Assets
Manage configuration items/assets.

Tools:
- `halopsa_assets_list` - List assets with filters
- `halopsa_assets_get` - Get asset details
- `halopsa_assets_search` - Search assets
- `halopsa_assets_list_types` - List available asset types

### Agents
View technicians and teams.

Tools:
- `halopsa_agents_list` - List agents/technicians
- `halopsa_agents_get` - Get agent details
- `halopsa_teams_list` - List teams

### Invoices
View billing and invoices.

Tools:
- `halopsa_invoices_list` - List invoices with filters
- `halopsa_invoices_get` - Get invoice details

## Navigation Tools

Always available:
- `halopsa_navigate` - Select a domain to work with
- `halopsa_status` - Show current state and credential status
- `halopsa_back` - Return to main menu (when in a domain)

## Example Workflow

```
User: Check my tickets
Claude: [calls halopsa_navigate with domain="tickets"]
       -> Navigated to tickets domain. Available tools: ...

User: List open tickets
Claude: [calls halopsa_tickets_list with open_only=true]
       -> [ticket list results]

User: Now show me clients
Claude: [calls halopsa_back]
       -> Navigated back to main menu.
       [calls halopsa_navigate with domain="clients"]
       -> Navigated to clients domain.
```

## Rate Limiting

HaloPSA has a rate limit of 500 requests per 3-minute window. The underlying `@asachs01/node-halopsa` client handles this automatically with request throttling.

## Verifying the image

Release images on `ghcr.io/wyre-ai/halopsa-mcp` are signed with
[cosign](https://docs.sigstore.dev/cosign/overview/) keyless signing (Sigstore,
GitHub OIDC) by the shared
[release workflow](https://github.com/WYRE-AI/reusable-workflows#verifying-the-image).
Releases published before signing was turned on are not signed.

**cosign v3 or later is required.** Images are signed with cosign v3, which uses
the new Sigstore bundle format; cosign v2 does not find the signature.

Resolve the tag to a digest, then verify the digest:

```bash
IMAGE=ghcr.io/wyre-ai/halopsa-mcp
DIGEST=$(docker buildx imagetools inspect "$IMAGE:latest" --format '{{json .Manifest.Digest}}' | tr -d '"')

cosign verify "$IMAGE@$DIGEST" \
  --certificate-identity-regexp '^https://github\.com/WYRE-AI/reusable-workflows/\.github/workflows/mcp-server-release\.yml@.+$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-repository WYRE-AI/halopsa-mcp \
  --certificate-github-workflow-ref refs/heads/main \
  --certificate-github-workflow-trigger push
```

Deploy by the `@sha256:...` digest, not a tag. Each release's workflow summary
prints the digest and this command with the values filled in.

## License

Apache-2.0

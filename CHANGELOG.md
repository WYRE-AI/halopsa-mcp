## [Unreleased]

### Security

- Bump `@hono/node-server` from 1.19.x to 2.1.13 (npm override `^2.1.6`; transitive via `@modelcontextprotocol/sdk`) to clear GHSA-rmxm-3fg6-px4f (`serveStatic` double-decodes the request path) and the 2.1.6 fixes for GHSA-jpvv-r467-5p4w and GHSA-qv5m-9pm6-hqp3. Major bump: 2.x needs Node 20 or later, and the MCP HTTP transport API is unchanged.

### Added

- **Status, items catalog, and contract lookups (WYREAI-763).** New read-only
  tools `halopsa_statuses_list` / `halopsa_statuses_get`,
  `halopsa_items_list` / `halopsa_items_get`, and
  `halopsa_contracts_list` / `halopsa_contracts_get`, each in its own
  navigation domain. Lists are paginated (`limit` default 50, `page_no` from 1)
  and reject invalid input before calling Halo. Contract records are returned
  as Halo supplies them; computing hours used vs remaining is not done yet.
  The item and contract filters are sent to Halo as query parameters and are
  best-effort until confirmed against a tenant.
- **Ticket category lookup and assignment.** `halopsa_categories_list` and
  `halopsa_categories_get` look up Halo category names. Ticket create and
  update accept optional `category_1`–`category_4`. `halopsa_tickets_list`
  filters on `category_1` only and rejects `category_2`, `category_3`, and
  `category_4` instead of ignoring them.
- **`halopsa_tickets_list` now supports full-text `search`.** HaloPSA's
  `/Tickets` endpoint already accepts a `search` query parameter; it just
  wasn't exposed on this tool, forcing a multi-page sweep for what a single
  search call can answer.

### Security

- **HTTP MCP fails closed without a real S2S secret.** The HTTP
  transport exits on startup when `CONDUIT_S2S_SECRET` is empty or a known
  placeholder. `MCP_ALLOW_INSECURE_DEV=1` is the only empty-secret bypass, and
  it binds `127.0.0.1` only. Gateway mode requires Halo credential headers on
  each `/mcp` request and does not fall back to `HALOPSA_*`. `.do/app.yaml`
  and `.do/deploy.template.yaml` declare `CONDUIT_S2S_SECRET` as a run-time
  secret with no value committed. `/health` is a shallow liveness probe and does not read credentials.

### Fixed

- **Category, status, item, and contract lists accept a bare JSON array.**
  If Halo answers a lookup with an array instead of a wrapped object, the
  rows are now returned instead of being dropped and reported as empty.
- **`halopsa_tickets_add_action` sent minutes as hours (WYREAI-762).**
  The preferred `time_minutes` parameter and deprecated `timetaken` alias
  both accept minutes and now convert to Halo decimal hours before posting
  (15 minutes becomes 0.25 hours). `time_minutes` takes precedence when both
  are supplied. Negative and non-finite values are rejected before API calls.

- **The HTTP transport no longer exits on a malformed request.** The request
  target was parsed against the client-supplied `Host` header, and a value
  that does not parse (or a target such as `//`) threw inside the request
  listener and terminated the process. The target is now parsed against a
  fixed base, so `Host` is no longer consulted, and a target that still cannot
  be parsed gets a `400` JSON response while the server keeps running.
- **HaloPSA token mint could 500 while `halopsa_status` still said credentials
  were OK (WYREAI-370).** Status only checked that a client id, secret, and
  tenant/base URL were *present* — it never called `/auth/token`. Data tools
  (`tickets_list`, `clients_list`, …) then failed with a bare
  `Failed to acquire token: 500` from `@wyre-ai/node-halopsa`, dropping the
  upstream HTML body. Three connector-side fixes:
  1. Pass hosted `tenant` through to the SDK as `tenantId` so the
     client-credentials request includes Halo's required OAuth tenant
     parameter (previously used only to build `https://{tenant}.halopsa.com`).
  2. `halopsa_status` probes token mint with a cheap authenticated call and
     returns `isError` with `Token mint: FAILED` instead of a false-green
     "Configured".
  3. Tool errors from a failed mint are typed as `AUTH_FAILED` and include
     the HTTP status plus a stripped upstream body, not a bare 500.
     Other vendor failures include `HTTP <status>` on the same line.
     Error text stays HTML-stripped and length-capped, and credentials,
     tokens, client ids, auth headers, and credentialed URLs are scrubbed.
     `tenantId` is only a hosted subdomain or a bare tenant label.
     An error that is not a recognized mint failure and not a post-token
     API error is `Token mint: UNKNOWN` (`isError`), not OK.
- **`halopsa_tickets_add_action` silently failed on a hidden action with no
  `outcome` supplied.** Halo's API rejects any posted action lacking an
  `outcome` field, even when `hidden_from_user` is set, and the rejection
  read as intermittent since it only surfaced when the caller omitted the
  field. Hidden actions now default `outcome` to `"Private Note"` when not
  supplied, and a Halo validation rejection now names the specific field it
  failed on instead of a generic error message.
- **`serverInfo.version` was hardcoded `1.0.0` while the image label was the
  release version (for example 1.7.9).** Release builds already pass that
  version as the Docker `VERSION` build-arg. The image now stores it in
  `MCP_SERVER_VERSION`, and the MCP handshake reports that value. Local
  runs without the stamp report `package.json`'s version instead.
- **Container health check probed `localhost`, which fails closed.** The
  image `HEALTHCHECK` and Compose healthcheck called
  `wget --spider http://localhost:8080/health`. The server binds
  `MCP_HTTP_HOST=0.0.0.0` (IPv4 only). Inside the image, `localhost`
  resolves to `::1` first, so the probe gets connection refused and the
  container stays unhealthy. Both probes now use `127.0.0.1` and
  `MCP_HTTP_PORT` (default 8080). Same probe bug as ninjaone-mcp.
- **`halopsa_tickets_list` always requests a numbered page and the total
  count.** HaloPSA ignores `page_size` unless `page_no` is on the same
  request, and then returns its own first page of 50. A following
  `page_no=2` starts at offset `limit`, so the records between that short
  first page and the offset are never returned. The tool now sends page 1
  when `page_no` is omitted, and `count=true` so `record_count` is the
  total number of matching tickets on every call (not the length of the
  page). A page number that is not a whole number of 1 or greater is
  rejected and does not call Halo. The result also includes `page_no` and
  `page_size`. Date-occurred
  filters are still forwarded for the Halo client to translate into
  `datesearch` / `startdate` / `enddate` — those wrapper names are not Halo
  query parameters and are ignored if sent unchanged. Full-text `search`
  remains on the tool.
- **`halopsa_status` and the unknown-tool error advised calling `halopsa_navigate`
  to discover tools without qualification.** Conduit suppresses `*_navigate` /
  `*_back` at the gateway (tier filtering lives in the grant resolver, which the
  container cannot see) and replaces them with `conduit__my_access`, so that
  advice pointed callers behind the gateway at a tool that returns
  method-not-found. Both strings now point to `conduit__my_access` for
  gateway callers and keep `halopsa_navigate` as the standalone-mode
  discovery path. The tool itself is unchanged. (WYRE-AI/conduit#1236)
- **`limit` was silently ignored on the first page of `halopsa_tickets_list`,
  and `record_count` reported two different things depending on the call.**
  Traced to `@wyre-technology/node-halopsa` (bumped to 1.0.10): HaloPSA only
  honors a caller's `page_size` when `page_no` is *also* present on the same
  request. A `.list({ pageSize: 100 })` call with no explicit `page_no` was
  accepted and silently fell back to HaloPSA's own default page size (50)
  for that implicit first page — no error. Paging the same client with
  `page_no=2, limit=100` correctly started at offset 100, leaving the
  records between the truncated first page and that offset (ids 50–99 of
  the requested window) never returned by any call in the sequence.
  `record_count` was affected the same way — it only reported the true
  total once pagination was genuinely active on every request, which is
  what caused `record_count` to look like it meant different things on the
  first call versus a paged one. See
  [node-halopsa#63](https://github.com/wyre-technology/node-halopsa/pull/63).
- **`dateoccurred_start`/`dateoccurred_end` were accepted and silently
  ignored on `halopsa_tickets_list`.** Neither is a real HaloPSA query
  parameter — confirmed against HaloPSA's own `/api/swagger/v2/swagger.json`
  spec. The actual mechanism is `datesearch=dateoccured` (HaloPSA's own
  misspelling of the field) plus `startdate`/`enddate`; sending the wrapper's
  field names verbatim, as `@wyre-technology/node-halopsa` did before 1.0.10,
  produced no filtering and no error — a passed date window silently
  returned the same unfiltered result as no filter at all.

### Security


- Bump vite to 8.4.3 (via lockfile refresh) to fix CVE-2026-140097 / GHSA-p4f5-76q4-ffq7 in the dev server (WYREAI-2194).
- **Cross-tenant elicitation/confirmation misroute (gateway mode).** The
  "server reference" used by elicitation helpers (`src/utils/elicitation.ts`
  — `elicitSelection` / `elicitText` / `elicitConfirmation`) was stored in a
  module-level `let _server: Server | null` singleton in
  `src/utils/server-ref.ts`, set synchronously per request via
  `setServerRef(server)` (called from `createMcpServer()` in
  `src/mcp-server.ts`) and read back later via `getServerRef()` — including
  after `await` gaps inside async tool handlers (e.g. after awaiting a
  vendor/HaloPSA API call, before sending an elicitation or confirmation
  prompt back through "the" server).
  - **Impact:** in gateway (multi-tenant HTTP) mode — `AUTH_MODE=gateway`,
    used in production by `connect-halopsa` in WYRE Connect — a fresh
    `Server` instance is created per inbound request, so two concurrent
    tenant requests could race through the shared global: tenant A's
    request sets the ref and starts awaiting async work; before A resumes,
    tenant B's request runs and overwrites the module-level ref with B's
    server/transport; when A's awaited work resolves and it reads the ref
    back to call `elicitInput`, it gets B's server — so A's
    elicitation/confirmation prompt is sent down B's connection instead of
    A's (or vice versa, depending on timing). Same shared-mutable-state
    -across-await-gaps bug class as the credential-leak fixes in
    liongard-mcp#58, ninjaone-mcp#71, sherweb-mcp#60, avanan-mcp#48, and
    salesbuildr-mcp#58, but in the server/transport routing subsystem for
    elicitation, not credential/token caching.
  - **Fix:** replaced the module-level singleton with an `AsyncLocalStorage<Server>`
    context (`runWithServerRef` for per-request transports — HTTP, Workers —
    and `bindServerRef` for the single-session stdio transport), mirroring
    the existing per-request credential isolation pattern already used for
    HaloPSA credentials (`credentialStore` / `runWithCredentials` in
    `src/utils/client.ts`). `getServerRef()` now reads from the ALS context
    instead of a shared variable, so it is correctly scoped to the request
    that created it and survives arbitrary `await` gaps without observing a
    concurrent request's server. There is no module-level mutable
    server/transport state left in `src/utils/server-ref.ts`. Call sites
    updated: `src/mcp-server.ts` (`createMcpServer` no longer calls
    `setServerRef`), `src/index.ts` (Node HTTP `handleMcp` wraps the
    connect/handleRequest chain in `runWithServerRef`; stdio calls
    `bindServerRef` once at startup), `src/worker.ts` (Cloudflare Workers
    `handleMcp` wraps the connect/handleRequest chain in `runWithServerRef`).
  - **Regression test:** `src/__tests__/server-ref.test.ts` forces a
    deterministic interleave (a manually-resolved "gate" promise, not a
    timing stagger) where tenant A binds its server and suspends on an
    await gap, tenant B's entire request runs to completion in the
    meantime, and only then does tenant A resume and elicit. The test
    asserts by value which tenant's mock `elicitInput` actually received
    each message. Verified to fail with the exact predicted symptom
    (`expected 'tenant-B' to be 'tenant-A'`) against a reinstated
    module-singleton implementation, and to pass against the ALS-based fix.

### Added

- **Interactive ticket card via MCP Apps (SEP-1865).** `halopsa_tickets_get` results now render as an interactive card in MCP Apps hosts (Claude Desktop/web, and other hosts advertising the `io.modelcontextprotocol/ui` extension), instead of a wall of JSON. The card shows status, priority, client, agent, and team as human-readable labels, key dates, and recent actions — and includes a working "Add note" round-trip that calls `halopsa_tickets_add_action` from inside the card. Non-App hosts are unaffected: the tool's JSON payload is unchanged apart from a new `_card` field.
  - The two renderable tools advertise the UI via `_meta` (`ui/resourceUri`, plus the nested `ui.resourceUri` form) pointing at a new `ui://halopsa/ticket-card.html` resource served as `text/html;profile=mcp-app`. The card HTML is a self-contained vite single-file bundle embedded at build time (`src/generated/ticket-card-html.ts`, committed), so it serves identically from stdio, Node HTTP, and the fs-less Cloudflare Workers runtime. The server now declares the `resources` capability and answers `resources/list` / `resources/read` (`src/resources.ts`).
  - The card is neutral by default (system fonts, no vendor identity, no external fetches) and brandable via `window.__BRAND__` injection or `MCP_BRAND_*` env vars (`MCP_BRAND_NAME`, `MCP_BRAND_LOGO_URL`, `MCP_BRAND_PRIMARY_COLOR`, `MCP_BRAND_ACCENT_COLOR`, `MCP_BRAND_BG`, `MCP_BRAND_TEXT`): at serve time the server replaces the card's BRAND_INJECT marker with an inline, `<`-escaped `window.__BRAND__` script, so self-hosters can theme the card without rebuilding. No brand configured = HTML served unchanged.
  - The card's "Add note" round-trip always posts with `hidden_from_user: true` — HaloPSA's client-portal visibility control is a universal boolean (not a tenant-specific enum), so an internal-only default is safe everywhere and the card never guesses visibility itself (`src/card.builder.ts`).
  - The card payload builder is best-effort: a failed action fetch degrades the card (or drops it) without affecting the tool result. 17 new contract tests in `src/__tests__/mcp-apps.test.ts` pin the `_meta` advertisement, the `ui://` resource wire shape, the neutral-default/brand-injection behavior, and the card normalization.

### Fixed

- **Unbounded tenant client cache (memory-leak risk, gateway mode).** The
  per-credential HaloPSA client cache (`clientCache` in `src/utils/client.ts`,
  keyed by `clientId:tenant:baseUrl`) is tenant-keyed rather than a shared
  singleton, so it was never the cross-tenant credential-leak bug class — but
  it had no cap or eviction: `getClient()` only ever added entries, and the
  only removal path (`clearClient()`) is a full-clear used solely in tests.
  In a long-running Node HTTP gateway (`AUTH_MODE=gateway`), each distinct
  tenant credential fingerprint seen over the process lifetime adds one more
  permanent entry, so the Map grows without bound for as long as the process
  runs. Added a 500-entry LRU cap: `getClient()` now bumps a hit to
  most-recently-used and, on a miss with the cache full, evicts the
  least-recently-used entry (oldest by Map insertion order) before inserting
  the new client. No behavior change below the cap. New test in
  `src/__tests__/client.test.ts` fills the cache past the limit and asserts
  the oldest tenant's client is recreated (evicted), not reused.
- **SDK single-read HTTP responses:** bumped `@wyre-technology/node-halopsa` to
  [1.0.6](https://github.com/wyre-technology/node-halopsa/releases/tag/v1.0.6),
  which reads each HTTP response body exactly once. Previously a failed
  double-read could swallow API error details into an empty `{}`; errors now
  surface with a descriptive message. Same pattern as
  [connectwise-automate-mcp#54](https://github.com/wyre-technology/connectwise-automate-mcp/issues/54).
- **Config placeholders:** an unresolved MCPB/DXT `${user_config.X}` placeholder
  in `HALOPSA_TENANT` / `HALOPSA_BASE_URL` (injected verbatim when an optional
  field is left blank in the desktop bundle) is now treated as absent instead of
  a real value. Previously a blank Base URL left the literal
  `${user_config.halopsa_base_url}` in the env var; being truthy it defeated the
  `!tenant && !baseUrl` guard, was passed to the SDK, and threw on `new URL(...)`
  — breaking even a correct tenant-only setup. Mirrors itglue-mcp #73.
- **Deploy buttons:** one-click "Deploy to Cloudflare Workers" and "Deploy to
  DigitalOcean" builds no longer fail with `npm error 401 Unauthorized` from
  `npm.pkg.github.com`. The `.npmrc` now reads a `read:packages` token from
  `NODE_AUTH_TOKEN`, `.do/app.yaml` declares a `GITHUB_TOKEN` build-time secret,
  and the README documents how operators supply their own GitHub PAT.
- **Cloudflare Workers:** `wrangler.json` `main` now points at `src/worker.ts`
  so Wrangler bundles the TypeScript entrypoint directly instead of a missing
  `dist/worker.js` build artifact.

### Changed

- Require a valid X-Gateway-S2S header on the Cloudflare Workers /mcp route by default; refuse requests when CONDUIT_S2S_SECRET is unset unless MCP_ALLOW_INSECURE_DEV=1. Restrict CORS: no Access-Control-Allow-Origin by default, optional CORS_ALLOWED_ORIGINS allowlist. README: corrected Workers notes, removed the Workers deploy button, added Deployment models.

- **Publishing:** the `@wyre-technology/halopsa-mcp` package is now published to
  the GitHub Packages npm registry on release (`npmPublish: true`, with a
  `publishConfig.registry` pointing at `https://npm.pkg.github.com`).
- Release images are now signed with cosign keyless signing (Sigstore, GitHub OIDC), by digest. The release workflow pin moves to `WYRE-AI/reusable-workflows@4c8ca03`, and the caller grants `actions: read` where it was missing. See "Verifying the image" in the README.
## [1.2.2](https://github.com/wyre-technology/halopsa-mcp/compare/v1.2.1...v1.2.2) (2026-04-06)


### Bug Fixes

* per-request MCP Server+Transport for gateway compatibility ([eafc93d](https://github.com/wyre-technology/halopsa-mcp/commit/eafc93d199d500edc76e6eb681cc7a4174add0f5))

## [1.2.1](https://github.com/wyre-technology/halopsa-mcp/compare/v1.2.0...v1.2.1) (2026-03-31)


### Bug Fixes

* **deploy:** replace node_compat with nodejs_compat for Wrangler v4 ([974b566](https://github.com/wyre-technology/halopsa-mcp/commit/974b5660324131550a035d5e33656ad495dd0252))

# [1.2.0](https://github.com/wyre-technology/halopsa-mcp/compare/v1.1.5...v1.2.0) (2026-03-10)


### Features

* **elicitation:** add MCP elicitation support with graceful fallback ([86c9c54](https://github.com/wyre-technology/halopsa-mcp/commit/86c9c545410ed4bf155132abd299590beec6984d))

## [1.1.5](https://github.com/wyre-technology/halopsa-mcp/compare/v1.1.4...v1.1.5) (2026-03-02)


### Bug Fixes

* **ci:** fix broken YAML in Discord notification step ([7d0e7d0](https://github.com/wyre-technology/halopsa-mcp/commit/7d0e7d074bc9a394eb335591fffc0f8f8a3af4d8))
* **ci:** move Discord notification into release workflow ([59afb78](https://github.com/wyre-technology/halopsa-mcp/commit/59afb78f4cfd8fb78576e0717ac938623bffabc4))

## [1.1.4](https://github.com/wyre-technology/halopsa-mcp/compare/v1.1.3...v1.1.4) (2026-02-23)


### Bug Fixes

* quote MCPB bundle filename to prevent shell glob expansion failure ([d1ec9db](https://github.com/wyre-technology/halopsa-mcp/commit/d1ec9db5d613dfec001826e84904c648e3fd3e08))
* regenerate package-lock.json to sync with package.json ([d389207](https://github.com/wyre-technology/halopsa-mcp/commit/d38920797a695d010f792cb172d555128d29ec6c))

## [1.1.3](https://github.com/wyre-technology/halopsa-mcp/compare/v1.1.2...v1.1.3) (2026-02-18)


### Bug Fixes

* **ci:** convert pack-mcpb.js to ESM imports ([8dad858](https://github.com/wyre-technology/halopsa-mcp/commit/8dad858ff1b66bc5e9836c32ed212706236a6415))

## [1.1.2](https://github.com/wyre-technology/halopsa-mcp/compare/v1.1.1...v1.1.2) (2026-02-18)


### Bug Fixes

* strip scope from MCPB bundle filename ([65c2a27](https://github.com/wyre-technology/halopsa-mcp/commit/65c2a27f4ad4f2b09674af4f36cbb1bd48fa9a93))

## [1.1.1](https://github.com/wyre-technology/halopsa-mcp/compare/v1.1.0...v1.1.1) (2026-02-18)


### Bug Fixes

* rename pack-mcpb.js to .cjs for ESM compatibility ([c722340](https://github.com/wyre-technology/halopsa-mcp/commit/c7223404a1d220880328b9b869acfaf4387e1e39))

# [1.1.0](https://github.com/wyre-technology/halopsa-mcp/compare/v1.0.0...v1.1.0) (2026-02-18)


### Bug Fixes

* **ci:** fix release workflow failures ([8292243](https://github.com/wyre-technology/halopsa-mcp/commit/829224386f0edc4f79771d4ffcd58a00af655416))
* **docker:** drop arm64 platform to fix QEMU build failures ([de206bc](https://github.com/wyre-technology/halopsa-mcp/commit/de206bccd2a93395bbd49dcda192b3c0bdecb5a6))
* use npm install instead of npm ci for lock file compatibility ([04d1882](https://github.com/wyre-technology/halopsa-mcp/commit/04d1882b4958c2021083f9e28ceebbb9fb564f4e))


### Features

* add MCPB bundle to release workflow ([6de2350](https://github.com/wyre-technology/halopsa-mcp/commit/6de2350901cfafe4f9a1ae8ecaf68788651770ea))
* add MCPB manifest for desktop installation ([f2b77ac](https://github.com/wyre-technology/halopsa-mcp/commit/f2b77acb65b62a78fd63d0837ea3c7f94cee079b))
* add MCPB pack script ([440ed6e](https://github.com/wyre-technology/halopsa-mcp/commit/440ed6e4b8e628f091b9d5cb53fbf3165d3edfc7))

# 1.0.0 (2026-02-17)


### Bug Fixes

* **ci:** replace release workflow with working Node 22+ version ([a06b5b3](https://github.com/wyre-technology/halopsa-mcp/commit/a06b5b3e94edf63fc00922f5ecb8b12f5a3d11ec))
* **ci:** revert release workflow to [@asachs01](https://github.com/asachs01) npm scope ([8fb04a6](https://github.com/wyre-technology/halopsa-mcp/commit/8fb04a65fdb165a5f78acf666238208179bdb451))
* **ci:** update .npmrc to use [@wyre-technology](https://github.com/wyre-technology) scope ([fa5a82b](https://github.com/wyre-technology/halopsa-mcp/commit/fa5a82ba1a4e0dc1d2b1592b167dfa6af9dcfc3f))
* **ci:** update Dockerfile to use ARG-based GitHub Packages auth ([d1997b4](https://github.com/wyre-technology/halopsa-mcp/commit/d1997b4fac6bf5476479c5d9fa0f51c3d4c9153c))
* **ci:** update node-halopsa dependency to [@wyre-technology](https://github.com/wyre-technology) scope ([2f5325d](https://github.com/wyre-technology/halopsa-mcp/commit/2f5325d08509e6c9c88f992aebe43caa6ff4b3b2))
* **config:** revert .npmrc to [@asachs01](https://github.com/asachs01) registry scope ([c616b87](https://github.com/wyre-technology/halopsa-mcp/commit/c616b87510577b0d05471404efeca927f42d663b))
* **deps:** add semantic-release plugins as devDependencies ([7593516](https://github.com/wyre-technology/halopsa-mcp/commit/7593516c589eea00c4a5a90c740e7f303ed97afb))
* **deps:** revert to @asachs01/node-halopsa package scope ([5456067](https://github.com/wyre-technology/halopsa-mcp/commit/54560674c800bb00f4dd5612c35139c22a6e95c9))
* escape newlines in .releaserc.json message template ([29069e3](https://github.com/wyre-technology/halopsa-mcp/commit/29069e3862ae1d58cf4f6534bb416b2078ced27b))
* regenerate package-lock.json with semantic-release deps ([2e97c61](https://github.com/wyre-technology/halopsa-mcp/commit/2e97c61bdb0f366ae0405c900e15efcbc8507327))


### Features

* add deploy infrastructure (docker-compose, DO, Cloudflare) and badges ([77133e0](https://github.com/wyre-technology/halopsa-mcp/commit/77133e07852fe79181585bc80bd61dcfee6f8000))
* add mcpb packaging support ([f4aa606](https://github.com/wyre-technology/halopsa-mcp/commit/f4aa6065835c978782d56db6f4f4911b9516670b))
* add mcpb packaging support ([ec1e067](https://github.com/wyre-technology/halopsa-mcp/commit/ec1e06710add15833e23721aeeb9dc127b70b85a))
* add mcpb packaging support ([9b47b4a](https://github.com/wyre-technology/halopsa-mcp/commit/9b47b4a7a9fb4c3a9ea0a7b39bf1c92fa6258c5e))
* add mcpb packaging support ([a130d1f](https://github.com/wyre-technology/halopsa-mcp/commit/a130d1f23e33bb19efd75c25bc44a650f2348848))
* add mcpb packaging support ([325052a](https://github.com/wyre-technology/halopsa-mcp/commit/325052abf8cbbf612a8d006fecaf34d918c91683))
* Implement decision tree architecture for HaloPSA MCP server ([7845fdf](https://github.com/wyre-technology/halopsa-mcp/commit/7845fdff187090dafb585bd61244caf47132706a))

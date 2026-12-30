FROM node:26.15.1-alpine AS builder
WORKDIR /app
COPY package*.json .npmrc ./
ARG GITHUB_TOKEN
RUN echo "//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}" >> .npmrc && \
    npm ci && \
    rm -f .npmrc
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26.15.1-alpine AS runner
LABEL io.modelcontextprotocol.server.name="io.github.WYRE-AI/halopsa-mcp"
WORKDIR /app
ENV NODE_ENV=production
RUN apk upgrade --no-cache && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx && \
    addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 mcp
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./
USER mcp
EXPOSE 8080
# Probe 127.0.0.1, not localhost. Inside the image, localhost resolves to ::1
# first, but the server binds MCP_HTTP_HOST=0.0.0.0 (IPv4 only), so the IPv6
# attempt is connection refused and the container stays unhealthy. The port
# comes from MCP_HTTP_PORT so a non-default port is probed too.
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider "http://127.0.0.1:${MCP_HTTP_PORT:-8080}/health" || exit 1
# 0.0.0.0 is the in-container bind. Startup still refuses to listen without
# a real CONDUIT_S2S_SECRET. MCP_ALLOW_INSECURE_DEV=1 overrides this host and
# binds 127.0.0.1 only. AUTH_MODE=gateway does not fall back to image env
# credentials.
ENV MCP_TRANSPORT=http
ENV MCP_HTTP_PORT=8080
ENV MCP_HTTP_HOST=0.0.0.0
ENV AUTH_MODE=gateway
# Release builds pass VERSION equal to the image tag / OCI version label.
# serverInfo.version reads MCP_SERVER_VERSION so it matches that label
# instead of a hardcoded 1.0.0. Empty when unset; the process then falls
# back to package.json.
ARG VERSION
ENV MCP_SERVER_VERSION=${VERSION}
CMD ["node", "dist/index.js"]

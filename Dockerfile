# One container: the API (apps/api, Node) serving /api and the built writer app (apps/writer).
# Build from the repository root: both apps depend on workspace packages.
# Without DATABASE_URL the API keeps drafts in memory (testing only; the writer shows a banner).

FROM node:22-alpine AS base
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/schema/package.json packages/schema/
COPY packages/renderer/package.json packages/renderer/
COPY packages/editor/package.json packages/editor/
COPY apps/writer/package.json apps/writer/
COPY apps/api/package.json apps/api/

# Build the writer's static files.
FROM base AS writer
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @pocketpress/writer build

# Production dependencies of the API only.
FROM base AS api-deps
RUN pnpm install --prod --frozen-lockfile --filter "@pocketpress/api..."

FROM node:22-alpine
WORKDIR /repo
ENV NODE_ENV=production PORT=8080
COPY --from=api-deps /repo/node_modules ./node_modules
COPY --from=api-deps /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=api-deps /repo/packages/schema/node_modules ./packages/schema/node_modules
COPY --from=api-deps /repo/packages/renderer/node_modules ./packages/renderer/node_modules
COPY package.json ./
COPY packages/schema/package.json packages/schema/
COPY packages/schema/src packages/schema/src
COPY packages/renderer/package.json packages/renderer/
COPY packages/renderer/src packages/renderer/src
COPY apps/api/package.json apps/api/
COPY apps/api/src apps/api/src
COPY --from=writer /repo/apps/writer/dist apps/writer/dist
USER node
EXPOSE 8080
# The same address the host's health check should use; busybox wget ships with alpine.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/status" || exit 1
# Node 22 runs the TypeScript sources directly (type stripping), so the API has no build step.
CMD ["node", "apps/api/src/main.ts"]

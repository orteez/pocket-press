# Writer app (apps/writer): a static Vite build served by nginx.
# Build from the repository root: the app depends on workspace packages.

FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
# Manifests first so the dependency layer is cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/schema/package.json packages/schema/
COPY packages/editor/package.json packages/editor/
COPY apps/writer/package.json apps/writer/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @pocketpress/writer build

FROM nginx:1.29-alpine
COPY apps/writer/deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/writer/dist /usr/share/nginx/html
EXPOSE 8080

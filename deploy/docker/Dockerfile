ARG NODE_IMAGE=docker.m.daocloud.io/library/node:24.13.0-bookworm-slim
FROM ${NODE_IMAGE} AS build
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@10.4.1 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
COPY config ./config
COPY db ./db
COPY scripts ./scripts
RUN pnpm install --frozen-lockfile && pnpm build
RUN pnpm --filter @home-health/infrastructure deploy --prod --legacy /runtime-deps

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg poppler-utils && rm -rf /var/lib/apt/lists/*
RUN printf '{"type":"module"}\n' > package.json
RUN printf '#!/bin/sh\nexec node /app/dist/server/admin.js "$@"\n' > /usr/local/bin/home-health-admin && chmod 0755 /usr/local/bin/home-health-admin
COPY --from=build --chown=node:node /workspace/dist/server ./dist/server
COPY --from=build --chown=node:node /workspace/apps/pwa/dist ./public
COPY --from=build --chown=node:node /runtime-deps/node_modules ./node_modules
COPY --chmod=0755 deploy/docker/entrypoint.sh /usr/local/bin/home-health-entrypoint
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/home-health-entrypoint"]
CMD ["node", "dist/server/web.js"]

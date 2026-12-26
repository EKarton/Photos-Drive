# Use Debian slim (glibc) rather than alpine (musl) so onnxruntime-node
# native bindings load cleanly for CLIP text embeddings.
FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.6.0 --activate
WORKDIR /app

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --prod --frozen-lockfile

FROM base AS build
COPY package.json pnpm-lock.yaml tsconfig.json tsconfig.build.json ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY src ./src
RUN pnpm run build

FROM node:24-slim AS runtime
WORKDIR /app
RUN mkdir -p /app/.cache/photos-drive/models && chown -R node:node /app

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./package.json

USER node

ENV NODE_ENV=production
ENV PHOTOS_DRIVE_MCP_TRANSPORT=http
ENV PHOTOS_DRIVE_MCP_HOST=0.0.0.0
ENV PORT=3001
ENV PHOTOS_DRIVE_MODEL_CACHE_DIR=/app/.cache/photos-drive/models

EXPOSE 3001
CMD ["node", "dist/index.js"]

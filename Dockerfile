# Multi-stage production Dockerfile for Verio
# Includes Node.js 22 + FFmpeg/FFprobe for server-side 1080x1920 H.264/AAC MP4 mastering

FROM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app

# Install FFmpeg (includes ffprobe), fonts, flite speech, and curl for container health checks
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl fontconfig fonts-dejavu-core flite \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV PORT=3000
ENV STUDIO_BIND_HOST=0.0.0.0
ENV DATA_DIR=/app/data

# Copy production runtime files and built client bundle
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/docs ./docs
COPY --from=builder --chown=node:node /app/server.ts ./server.ts
COPY --from=builder --chown=node:node /app/mcp-stdio.ts ./mcp-stdio.ts
COPY --from=builder --chown=node:node /app/server ./server
COPY --from=builder --chown=node:node /app/scripts ./scripts
COPY --from=builder --chown=node:node /app/src ./src
COPY --from=builder --chown=node:node /app/tsconfig.json ./tsconfig.json

# Any deployment UID must be able to read the app: build-context modes depend on the builder's umask.
RUN find /app -path /app/data -prune -o -exec chmod a+rX {} +

# Prepare persistent data directory owned by non-root user
RUN mkdir -p /app/data/renders && chown -R node:node /app/data
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

# node --import tsx, not npx: npx writes a cache under $HOME, which a UID without a passwd entry cannot write.
CMD ["node", "--import", "tsx", "server.ts"]

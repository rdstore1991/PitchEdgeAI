# syntax=docker/dockerfile:1

FROM node:24-alpine AS production

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

# Install production dependencies only
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy backend source files and OpenAPI spec
COPY "Express API Server (srcserver.ts).ts" ./
COPY "Gemini Function Calling Orchestrator (srcagentpitchEdgeAnalyst.ts).ts" ./
COPY "In-Memory TTL Cache (srcutilscache.ts).ts" ./
COPY "Live Cricket Score Connector (srcservicescricketApi.ts).ts" ./
COPY "The Odds API v4 Connector & Vig-Stripper (srcservicesoddsApi.ts).ts" ./
COPY src ./src
COPY openapi.yaml ./

# Run as non-root user
RUN chown -R node:node /app
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "Express API Server (srcserver.ts).ts"]

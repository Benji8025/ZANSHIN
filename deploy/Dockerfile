# Imágenes de producción (api, web y migrate) desde el monorepo.
#   docker build -f deploy/Dockerfile --target api -t clinica-api .
# Las imágenes corren sin root, sin herramientas de compilación y con solo las dependencias de producción.
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1 \
    NODE_EXTRA_CA_CERTS=/usr/local/share/build-extra.pem
# CA adicional opcional, solo para compilar detrás de un proxy con inspección TLS
# (--secret id=extra_ca,src=ca.pem). No llega a las imágenes finales.
RUN --mount=type=secret,id=extra_ca,required=false \
    (cat /run/secrets/extra_ca 2>/dev/null || true) > /usr/local/share/build-extra.pem \
 && corepack enable && corepack prepare pnpm@10.28.0 --activate
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/permissions/package.json packages/permissions/
COPY db/package.json db/
RUN pnpm install --frozen-lockfile

FROM deps AS build
# El dominio de Jitsi y la URL interna de la API quedan fijos en la configuración de Next al compilar.
ARG JITSI_DOMAIN=""
ENV API_URL=http://api:4000 JITSI_DOMAIN=${JITSI_DOMAIN} NEXT_OUTPUT=standalone
COPY . .
RUN pnpm --filter @clinica/permissions build \
 && pnpm --filter @clinica/api build \
 && pnpm --filter @clinica/web build \
 && pnpm deploy --legacy --filter @clinica/api --prod /out/api \
 && pnpm deploy --legacy --filter @clinica/db --prod /out/db

# --- API (NestJS) ---
FROM node:22-bookworm-slim AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=root:root /out/api/node_modules ./node_modules
COPY --from=build --chown=root:root /out/api/package.json ./package.json
COPY --from=build --chown=root:root /repo/apps/api/dist ./dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]

# --- Migraciones y tareas de operación (check-decrypt) ---
FROM node:22-bookworm-slim AS migrate
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=root:root /out/db/node_modules ./node_modules
COPY --from=build --chown=root:root /repo/db/package.json ./package.json
COPY --from=build --chown=root:root /repo/db/scripts ./scripts
COPY --from=build --chown=root:root /repo/db/migrations ./migrations
USER node
CMD ["node", "scripts/migrate.mjs"]

# --- Web (Next.js, salida standalone) ---
FROM node:22-bookworm-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=root:root /repo/apps/web/.next/standalone ./
COPY --from=build --chown=root:root /repo/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]

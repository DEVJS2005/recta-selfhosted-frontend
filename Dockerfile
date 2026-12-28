# syntax=docker/dockerfile:1

# Build stage: Vite embeds VITE_* values at build time.
FROM node:20-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
# HUSKY=0 keeps the prepare script from looking for a .git directory.
RUN HUSKY=0 npm ci

COPY . .

# Default assumes the bundled nginx.conf proxies /api to the backend,
# so the browser only ever talks to this origin and CORS is not involved.
# Override for a split deployment, e.g.
#   docker build --build-arg VITE_API_BASE_URL=https://api.example.com .
ARG VITE_API_BASE_URL=/api
# Optional: force local or firebase auth. Empty means the backend decides
# through GET /auth/config. No VITE_FIREBASE_* values are required for
# local auth; pass them as build args only for Firebase mode.
ARG VITE_AUTH_MODE=
# Subpath deploy, e.g. /recta/ behind Tailscale Serve. Default root.
ARG VITE_BASE=/
ARG VITE_MCP_ENABLED=
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL} \
    VITE_AUTH_MODE=${VITE_AUTH_MODE} \
    VITE_BASE=${VITE_BASE} \
    VITE_MCP_ENABLED=${VITE_MCP_ENABLED}

RUN npm run build

# Runtime stage: unprivileged nginx serving the static build on 8080.
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1

# syntax=docker/dockerfile:1

# ---- build stage ----
FROM node:24-alpine AS builder

# Install build tools needed for native modules (better-sqlite3)
RUN apk add --no-cache python3 make g++

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json package-lock.json ./
COPY apps/backend/package.json ./apps/backend/

# Install all workspace dependencies (including devDependencies needed for build)
RUN npm ci

# Copy source and build
COPY apps/backend/ ./apps/backend/
RUN npm run build:backend

# Prune devDependencies so the runtime stage gets a lean node_modules
RUN npm prune --omit=dev

# ---- runtime stage ----
FROM node:24-alpine AS runtime

WORKDIR /app

# Copy pruned node_modules and compiled bundle from the build stage
COPY --from=builder /app/node_modules/ ./node_modules/
COPY --from=builder /app/apps/backend/dist/ ./apps/backend/dist/
COPY package.json ./
COPY apps/backend/package.json ./apps/backend/

# Create a non-root user for security
RUN addgroup -S streammate && adduser -S streammate -G streammate
USER streammate

# SQLite data directory (mount a volume here for persistence)
VOLUME ["/data"]

EXPOSE 3001

ENV NODE_ENV=production
ENV PORT=3001

CMD ["node", "apps/backend/dist/app.bundle.js"]

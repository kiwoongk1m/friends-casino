# syntax=docker/dockerfile:1

# node:sqlite (DatabaseSync) requires Node >= 22.5 — use 24.
# Fly's Dockerfile generator otherwise defaults to Node 20, which would crash
# at startup, so the version is pinned explicitly here.
ARG NODE_VERSION=24
FROM node:${NODE_VERSION}-slim

ENV NODE_ENV=production
WORKDIR /app

# Install workspace production deps from the ROOT lockfile. Every workspace's
# package.json is copied first so this layer caches until deps change and so
# `npm ci` can validate the whole workspace against package-lock.json.
COPY package.json package-lock.json ./
COPY client/package.json ./client/package.json
COPY server/package.json ./server/package.json
RUN npm ci --omit=dev

# Server source only — the client isn't needed to run the API.
COPY server ./server

# Fly maps external 80/443 -> this internal port; PORT is set in fly.toml [env].
EXPOSE 8080
CMD ["node", "server/src/index.js"]

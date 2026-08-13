# syntax=docker/dockerfile:1

# ---- deps: install all dependencies (dev + prod) for building -------------
FROM node:22-slim AS deps
WORKDIR /app
# `playwright` (devDependency, used only for local Chromium in dev) would
# otherwise try to download a browser here — skip it, this image only ever
# uses the remote browser at runtime.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json package-lock.json ./
# node:22-slim ships npm 10, which rejects lock files written by npm 11 (it
# prunes peer-dependency entries npm 10 still expects). Match the npm most
# devs run locally so `npm ci` stays in sync with the committed lock file.
RUN npm i -g npm@11 && npm ci

# ---- build: compile TypeScript ---------------------------------------------
FROM node:22-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# ---- prod-deps: install only production dependencies -----------------------
FROM node:22-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm i -g npm@11 && npm ci --omit=dev

# ---- runtime ----------------------------------------------------------------
# Scraping happens against a remote browser (browserless/playwright-over-CDP),
# so this image never launches a local Chromium — no Playwright browser
# download needed, which keeps the image small.
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./

# Railway (and most PaaS) inject PORT at runtime; main.ts reads it.
EXPOSE 8000

CMD ["node", "dist/main.js"]

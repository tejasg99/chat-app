# API + Socket.io image. Build from this folder:
#   docker build -t chat2vent-api .
#   docker run --env-file .env.production -p 5000:5000 chat2vent-api
# Release scripts run in the same image, e.g.
#   docker run --env-file .env.production chat2vent-api npm run migrate:indexes:prod

# ── Build: compile TypeScript to dist/ ──
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ── Runtime: production dependencies and compiled JS only ──
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
EXPOSE 5000
# The host's health check should call GET /health (200 when Mongo and Redis answer)
CMD ["node", "dist/server.js"]

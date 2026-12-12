FROM node:24-bookworm-slim AS build
WORKDIR /srv
ENV NEXT_TELEMETRY_DISABLED=1
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /srv
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build /srv/node_modules ./node_modules
COPY --from=build --chown=node:node /srv/.next ./.next
COPY package.json next.config.mjs ./
USER node
CMD ["node","node_modules/next/dist/bin/next","start","--hostname","0.0.0.0"]

# syntax=docker/dockerfile:1

ARG NODE_IMAGE=node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
FROM ${NODE_IMAGE} AS builder

WORKDIR /usr/src/goose
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build

FROM ${NODE_IMAGE} AS runner

WORKDIR /usr/src/goose
ENV NODE_ENV=production
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev && npm cache clean --force && mkdir -p logs src/data/verification && chown node:node logs
COPY --from=builder /usr/src/goose/dist dist
COPY src/web/public src/web/public
COPY src/web/verification-assets src/web/verification-assets

ARG GIT_COMMIT
ENV GIT_COMMIT=$GIT_COMMIT
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget -q --spider "http://127.0.0.1:${PORT:-5000}/" || exit 1

CMD ["node", "dist/main.js"]

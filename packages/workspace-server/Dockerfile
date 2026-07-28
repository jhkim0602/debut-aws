FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json ./
RUN npm install --production=false

COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/

RUN npm run build

FROM node:22-alpine

WORKDIR /app

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY package.json ./

ENV NODE_ENV=production
ENV WORKSPACE_PORT=3002

EXPOSE 3002

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3002/health/live || exit 1

USER node

CMD ["node", "dist/index.js"]

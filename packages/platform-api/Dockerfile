FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json tsconfig.json nest-cli.json ./
RUN npm install

COPY src/ ./src/
RUN npm run build

FROM node:22-alpine AS runner

WORKDIR /app

COPY --from=builder /app/package.json ./
RUN npm install --omit=dev

COPY --from=builder /app/dist ./dist

ENV NODE_ENV=production
EXPOSE 3001

USER node

CMD ["node", "dist/main.js"]

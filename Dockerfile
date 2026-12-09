# ---------- Build the React client ----------
FROM node:22-alpine AS client
WORKDIR /app/client
COPY client/package*.json ./
RUN npm install
COPY client/ ./
RUN npm run build

# ---------- Build the NestJS server ----------
FROM node:22-alpine AS server
WORKDIR /app/server
COPY server/package*.json ./
RUN npm install
COPY server/ ./
RUN npm run build && npm prune --omit=dev

# ---------- Runtime ----------
FROM node:22-alpine
ENV NODE_ENV=production \
    CLIENT_DIR=/app/client/dist \
    MIGRATIONS_DIR=/app/database/migrations
WORKDIR /app/server
COPY --from=server /app/server/dist ./dist
COPY --from=server /app/server/node_modules ./node_modules
COPY --from=server /app/server/package.json ./package.json
COPY --from=client /app/client/dist /app/client/dist
COPY database/migrations /app/database/migrations
COPY scripts/backup-crypt.js /app/scripts/backup-crypt.js
EXPOSE 3000
USER node
CMD ["node", "dist/main.js"]

# 1. build the React dashboard
FROM node:22-alpine AS client
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# 2. API server + built dashboard (no dev dependencies)
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY src ./src
COPY fixtures ./fixtures
COPY --from=client /app/client/dist ./client/dist
USER node
EXPOSE 8080
CMD ["node", "server.js"]

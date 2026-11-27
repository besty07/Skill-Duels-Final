# Multi-stage image: builds the React client, then runs the API/Socket.IO server which
# serves the built client (SERVE_CLIENT=true). Build from the repository root:
#   docker build -f server/Dockerfile -t skillduels .
#   docker run -p 4000:4000 -e MONGO_URI=mongodb://host.docker.internal:27017/skillduels -e JWT_SECRET=... skillduels

FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --no-audit --no-fund

FROM deps AS build
WORKDIR /app
COPY client client
RUN npm run build -w client

FROM node:20-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json* ./
COPY server/package.json server/
RUN npm ci --omit=dev --no-audit --no-fund -w server --include-workspace-root=false \
 && npm cache clean --force
COPY server/src server/src
COPY server/seed server/seed
COPY server/data server/data
COPY --from=build /app/client/dist client/dist
ENV PORT=4000 SERVE_CLIENT=true
EXPOSE 4000
USER node
CMD ["node", "server/src/index.js"]

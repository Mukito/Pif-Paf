FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY client/package.json ./client/package.json
RUN npm ci --workspace=server --include-workspace-root=false
COPY server/tsconfig.json ./server/tsconfig.json
COPY server/src ./server/src
COPY server/db ./server/db
RUN npm run build --workspace=server

FROM build AS client-build
COPY client ./client
RUN npm ci --workspace=client --include-workspace-root=false && npm run build --workspace=client

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY client/package.json ./client/package.json
RUN npm ci --omit=dev --workspace=server --include-workspace-root=false && npm cache clean --force
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/db ./server/db
COPY --from=client-build /app/client/dist ./client/dist
ENV NODE_OPTIONS=--enable-source-maps
USER node
EXPOSE 3001
CMD ["npm", "run", "start", "--workspace=server"]

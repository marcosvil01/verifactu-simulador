# verifactu-simulador en un contenedor. Publica el puerto solo en loopback:
#   docker build -t verifactu-simulador .
#   docker run --rm -p 127.0.0.1:8080:8080 verifactu-simulador
FROM node:24.22.2-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build && pnpm prune --prod

FROM node:24.22.2-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY schemas ./schemas
COPY LICENSE ./
USER node
EXPOSE 8080
# 0.0.0.0 dentro del contenedor: el aislamiento lo da publicar el puerto en 127.0.0.1 del anfitrión.
ENTRYPOINT ["node", "dist/cli.js", "--host", "0.0.0.0", "--port", "8080"]

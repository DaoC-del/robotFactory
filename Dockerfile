FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
COPY services ./services
RUN npm ci && npx tsc -b && npm prune --omit=dev

FROM node:22-alpine
# iproute2 provides `ss` for the read-only network monitor
RUN apk add --no-cache iproute2
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
USER node
CMD ["node", "apps/core/dist/cli.js", "start"]

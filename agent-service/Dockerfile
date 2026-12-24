FROM node:20.19.5-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:20.19.5-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=builder /app/dist ./dist
COPY migrations ./migrations
# Fixed numeric UID/GID so Kubernetes can verify runAsNonRoot (it can't for a
# named user) and k8s/base/deployment.yaml can pin the same IDs.
RUN addgroup -S -g 10001 carbon && adduser -S -u 10001 -G carbon carbon
USER 10001:10001
EXPOSE 4500
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4500)+'/health/liveness').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]

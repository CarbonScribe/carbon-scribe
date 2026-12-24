FROM node:22-alpine AS build

WORKDIR /app

ENV DATABASE_URL=postgresql://user:password@localhost:5432/carbonscribe
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.js ./
RUN npm ci

COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine

WORKDIR /app
RUN apk add --no-cache openssl
ENV NODE_ENV=development

COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

EXPOSE 3000
CMD ["node", "dist/main"]
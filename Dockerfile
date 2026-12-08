# Stage 1: Build Vite + React frontend
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build

# Stage 2: Production Express server serving both API and built frontend
FROM node:22-alpine AS runtime
WORKDIR /app/server

COPY server/package.json server/package-lock.json ./
RUN npm ci

COPY server/index.ts ./
COPY --from=builder /app/dist /app/dist

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001

EXPOSE 3001

CMD ["npm", "start"]

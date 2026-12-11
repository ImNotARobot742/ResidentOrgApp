
# Build the frontend and backend in a separate stage so build tools stay out
# of the published runtime image.
FROM node:22-bookworm-slim AS build

WORKDIR /app

# Copy workspace manifests first
COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/package.json
COPY backend/package.json ./backend/package.json

# Install root and workspace dependencies
RUN npm ci

# Copy the application, including shared/
COPY . .

# Build frontend and backend
RUN npm run build

RUN npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production

EXPOSE 3001

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/backend/package.json ./backend/package.json
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/frontend/dist ./frontend/dist

CMD ["node", "backend/dist/index.js"]

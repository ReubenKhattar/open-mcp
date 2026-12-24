FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.34.10 --activate
WORKDIR /app

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/mcp-core/package.json packages/mcp-core/
COPY packages/tools-notes/package.json packages/tools-notes/
COPY apps/server/package.json apps/server/

RUN pnpm install --frozen-lockfile || pnpm install

COPY . .
RUN pnpm build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0

COPY --from=base /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=base /app/node_modules ./node_modules
COPY --from=base /app/packages ./packages
COPY --from=base /app/apps/server/package.json ./apps/server/package.json
COPY --from=base /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=base /app/apps/server/dist ./apps/server/dist

WORKDIR /app/apps/server
EXPOSE 3000
CMD ["node", "dist/server/index.js"]

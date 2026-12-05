# Shobdayon: the website and the `shobdayon` command in one image.
# The word database is not baked in; mount the data directory at /app/data (see compose.yaml).

FROM oven/bun:1.3.14-slim AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY web/package.json web/bun.lock web/
RUN cd web && bun install --frozen-lockfile
COPY . .
# The site's domain is part of the build (Astro trusts forwarded headers only for it).
ARG SHOBDAYON_DOMAIN
RUN bun run web:build

FROM oven/bun:1.3.14-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4321
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY web/package.json web/bun.lock web/
RUN cd web && bun install --frozen-lockfile --production
COPY src src
COPY schema schema
COPY data/sources data/sources
COPY --from=build /app/web/dist web/dist
USER bun
EXPOSE 4321
CMD ["bun", "run", "web:start"]

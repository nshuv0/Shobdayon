# Shobdayon: the website and the `shobdayon` command in one image.
# The word database is not baked in; mount the data directory at /app/data (see compose.yaml).

FROM oven/bun:1.3.14-slim AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY web/package.json web/bun.lock web/
RUN cd web && bun install --frozen-lockfile
COPY . .
# The site's domain is part of the build (Astro trusts forwarded headers only for it), so the build
# reads config/settings.json and config/settings.Production.json. The final image does not keep them.
ENV SHOBDAYON_ENV=Production
RUN bun run web:build

FROM oven/bun:1.3.14-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4321 SHOBDAYON_ENV=Production
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY web/package.json web/bun.lock web/
RUN cd web && bun install --frozen-lockfile --production
COPY src src
COPY schema schema
# Generated database migrations (see docs/contribution-guidelines.md).
COPY drizzle drizzle
# Interface text files, for `shobdayon text import locales` on a new database.
COPY locales locales
COPY data/sources data/sources
COPY --from=build /app/web/dist web/dist
USER bun
EXPOSE 4321
CMD ["bun", "run", "web:start"]

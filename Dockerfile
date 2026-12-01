FROM oven/bun:1.4.5 AS builder
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN bun run check:bun-version && bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM nginx/nginx-unprivileged:1.30-alpine-slim
USER root
COPY --from=builder /app/build /usr/share/nginx/engine
RUN apk update && \
    apk upgrade --available
COPY engine-ui-defaults.envsh /docker-entrypoint.d/05-engine-ui-defaults.envsh
RUN chmod +x /docker-entrypoint.d/05-engine-ui-defaults.envsh
COPY boot.sh /docker-entrypoint.d/30-fix-ui-vars.sh
RUN chmod +x /docker-entrypoint.d/30-fix-ui-vars.sh
COPY engine.conf /etc/nginx/templates/default.conf.template
COPY engine-ssl.conf /etc/nginx/templates/default.conf.template-secure
USER 101

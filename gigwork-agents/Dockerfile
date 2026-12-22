FROM oven/bun:1.4.2-alpine@sha256:d888c0ae6c86d7866ff10c5aafdd9077b36aee6455b33dd270fb93c0dd5cef6f
WORKDIR /app
ARG GIT_SHA=unknown
ENV NODE_ENV=production GIT_SHA=${GIT_SHA}
LABEL org.opencontainers.image.source="https://github.com/gigworkhq/gigwork"
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY src ./src
USER bun
EXPOSE 3210
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3210}/health" > /dev/null || exit 1
CMD ["bun", "run", "start"]

FROM node:24-alpine
WORKDIR /app
COPY package.json server.js .env.example ./
COPY lib ./lib
COPY public ./public
COPY test ./test
COPY scripts ./scripts
ENV PORT=3000
EXPOSE 3000
# Run as the non-root node user; the app never writes to disk at runtime.
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://localhost:${PORT:-3000}/api/health || exit 1
CMD ["node", "server.js"]

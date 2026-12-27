# Built from the repo root: see docker-compose.yml
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
# Only what the server needs. No npm packages.
COPY index.html styles.css version.js script.js bankbox.js sw.js manifest.webmanifest favicon.svg ./
COPY icons ./icons
COPY api ./api
COPY server/server.mjs ./server/server.mjs
USER node
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8090/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/server.mjs"]

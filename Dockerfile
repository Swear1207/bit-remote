FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/Swear1207/bit-remote"
WORKDIR /app
COPY server.mjs clients.mjs ./
COPY public/ ./public/
ENV HOST=0.0.0.0 PORT=43127 DATA_DIR=/home/node/data
USER node
EXPOSE 43127
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:43127/').then(r=>process.exit(r.status===401?0:1))"
CMD ["node","server.mjs"]

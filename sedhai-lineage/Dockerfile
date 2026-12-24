FROM node:22-alpine
WORKDIR /app

COPY app ./app
COPY assets ./assets

ENV NODE_ENV=production
ENV PORT=3860
ENV DATA_DIR=/app/data
ENV ASSETS_DIR=/app/assets

EXPOSE 3860
USER node

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3860/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "app/server.js"]
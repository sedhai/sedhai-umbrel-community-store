FROM node:22-alpine

WORKDIR /app

# Create runtime directories for persistent state and custom assets
RUN mkdir -p /app/data /app/assets

# Copy application source and bundled assets
COPY app/server.js /app/server.js
COPY app/assets/ /app/assets/

# Run as non-root user for safer container execution on Umbrel
USER node

ENV NODE_ENV=production
ENV PORT=3845
ENV DATA_DIR=/app/data
ENV ASSETS_DIR=/app/assets

EXPOSE 3845

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3845/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/server.js"]
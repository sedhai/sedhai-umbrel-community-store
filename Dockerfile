FROM node:22-alpine
WORKDIR /app
COPY app/server.js ./server.js
COPY app/assets ./assets
EXPOSE 3840
CMD ["node", "server.js"]
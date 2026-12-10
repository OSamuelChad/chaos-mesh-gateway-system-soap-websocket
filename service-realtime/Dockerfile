FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8090
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js consumer.js ./
COPY public/ public/
USER node
EXPOSE 8090
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8090/health >/dev/null || exit 1
CMD ["node", "server.js"]

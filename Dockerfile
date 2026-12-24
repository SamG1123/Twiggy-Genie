# api + mcp server. the web app goes on vercel separately
FROM node:24-slim
WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci -w server --include-workspace-root

COPY server server
COPY data/restaurants.json data/dishes.json data/intents.json data/
RUN npm run build -w server

ENV NODE_ENV=production
ENV DB_FILE=/app/db/twiggy.db
EXPOSE 4000
CMD ["node", "server/dist/index.js"]

FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server ./server
COPY public ./public

# Projects, comments and snapshots live here: mount a volume to keep them.
RUN mkdir -p /data && chown node:node /data
VOLUME /data

USER node
EXPOSE 8080
CMD ["node", "server/index.js"]

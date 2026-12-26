FROM node:24-slim
WORKDIR /app
# Keep dependency installation cached when only application files change.
COPY package*.json ./
RUN npm ci --omit=dev
COPY *.mjs ./
COPY public ./public
RUN mkdir /data && chown node /data
ENV DB=/data/tomato.db
USER node
EXPOSE 3000
CMD ["node","server.mjs"]

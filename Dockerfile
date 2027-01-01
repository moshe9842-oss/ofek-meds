FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY app ./app
COPY cloud-run ./cloud-run
ENV PORT=8080
ENV INTERNAL_AUTH=1
ENV DB_IAM_AUTH=1
EXPOSE 8080
CMD ["node", "cloud-run/server.js"]

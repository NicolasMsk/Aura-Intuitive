FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY scripts/voice-bridge.cjs scripts/voice-test.cjs ./scripts/
RUN mkdir -p /app/output/voice-test/runtime && chown -R node:node /app/output
USER node
ENV NODE_ENV=production
ENV VOICE_TEST_BIND_ADDRESS=0.0.0.0
EXPOSE 3101
CMD ["node", "--max-old-space-size=128", "scripts/voice-bridge.cjs", "--serve"]

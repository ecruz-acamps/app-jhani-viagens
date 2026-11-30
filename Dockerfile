FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# cloudflared, para publicar pela Cloudflare a partir da tela de Configurações
RUN node -e "const a={x64:'amd64',arm64:'arm64',arm:'arm'}[process.arch];fetch('https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-'+a).then(r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.arrayBuffer()}).then(b=>require('fs').writeFileSync('/usr/local/bin/cloudflared',Buffer.from(b),{mode:0o755})).catch(e=>{console.error(e);process.exit(1)})" \
 && /usr/local/bin/cloudflared --version
COPY server ./server
COPY public ./public
ENV DATA_DIR=/data PORT=4012
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 4012
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:4012/api/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]

FROM node:24-bookworm-slim

WORKDIR /app
COPY worker.js ./

USER node
EXPOSE 3211

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://localhost:3211/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "worker.js"]

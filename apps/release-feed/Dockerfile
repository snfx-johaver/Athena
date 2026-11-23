FROM node:24.22.1-alpine
WORKDIR /
COPY server.cjs /server.cjs
USER node
EXPOSE 8443
CMD ["node", "/server.cjs"]

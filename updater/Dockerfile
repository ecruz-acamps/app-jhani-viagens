# Atualizador: um serviço pequeno, só com git e docker, que o app chama para se atualizar.
FROM node:22-alpine
RUN apk add --no-cache git docker-cli docker-cli-compose
WORKDIR /updater
COPY server.js ./
USER root
EXPOSE 4013
CMD ["node", "/updater/server.js"]

FROM node:24-bookworm-slim

WORKDIR /opt/cloud-dsh

COPY package.json tsconfig.json ./
COPY src ./src
COPY apps ./apps
COPY scripts ./scripts

RUN printf '%s\n' '#!/bin/sh' 'exec node --experimental-strip-types /opt/cloud-dsh/src/sandbox-run.ts "$@"' > /usr/local/bin/sandbox-run \
  && chmod 755 /usr/local/bin/sandbox-run \
  && mkdir -p /opt/cloud-dsh/data

ENV CLOUD_DSH_HOST=127.0.0.1 \
    CLOUD_DSH_PORT=3200 \
    CLOUD_DSH_SECRETS=/opt/cloud-dsh/data/bridge-secrets.json \
    DSH_USERS_DIR=/opt/deepseek-harness/users

EXPOSE 3200

CMD ["node", "--experimental-strip-types", "src/bridge.ts"]

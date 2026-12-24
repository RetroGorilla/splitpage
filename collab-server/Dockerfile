FROM node:24.22.1-bookworm-slim AS app
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY build.mjs VERSION sw.js manifest.webmanifest icon.svg icon-maskable.svg ./
COPY src/ src/
COPY shared/ shared/
COPY docs/help.md docs/help.md
COPY tools/css-inputs.mjs tools/css-sheets.mjs tools/css-inputs.json tools/main-module.mjs tools/release-hooks.mjs tools/build-preload.mjs tools/
COPY desktop/preload.ts desktop/relay-setup-preload.ts desktop/
COPY desktop/relay-setup/index.html desktop/relay-setup/setup.css desktop/relay-setup/
COPY desktop/tabstrip/chivo-latin.woff2 desktop/tabstrip/chivo-latin-ext.woff2 desktop/tabstrip/
RUN node build.mjs

FROM node:24.22.1-bookworm-slim
WORKDIR /service/collab-server
COPY collab-server/package.json collab-server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && install -d -o node -g node /data
COPY collab-server/*.ts ./
COPY shared/blob-policy.ts ../shared/blob-policy.ts
COPY shared/collaboration-durability.ts ../shared/collaboration-durability.ts
COPY shared/collaboration-presence.ts ../shared/collaboration-presence.ts
COPY shared/collaboration-ownership.ts ../shared/collaboration-ownership.ts
COPY shared/collaboration-sharing.ts ../shared/collaboration-sharing.ts
COPY shared/collaboration-roles.ts ../shared/collaboration-roles.ts
COPY shared/collaboration-restore.ts ../shared/collaboration-restore.ts
COPY shared/collaboration-schema.ts ../shared/collaboration-schema.ts
COPY shared/collaboration-transfer.ts ../shared/collaboration-transfer.ts
COPY shared/link-password.ts ../shared/link-password.ts
COPY --from=app /build/index.html /build/sw.js /build/manifest.webmanifest /build/icon.svg /build/icon-maskable.svg /app/
ENV SPLITPAGE_DATA_DIR=/data SPLITPAGE_PORT=8080 SPLITPAGE_APP_DIR=/app
USER node
VOLUME ["/data"]
EXPOSE 8080
CMD ["node", "main.ts"]

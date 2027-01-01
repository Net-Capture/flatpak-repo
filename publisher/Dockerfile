# Signs and imports Flatpak bundles uploaded by the browser release workflow.
FROM fedora:45

RUN useradd -u 1000 -U -d /tmp -M -s /sbin/nologin napture \
    && dnf install -y --setopt=install_weak_deps=False flatpak gnupg2 nodejs \
    && dnf clean all

WORKDIR /app
COPY publisher/server.js ./server.js

ENV PORT=8793 \
    REPO_DIR=/srv/repo \
    KEY_DIR=/keys

VOLUME ["/srv/repo", "/keys"]
EXPOSE 8793

USER napture

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8793/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]

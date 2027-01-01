# Napture Flatpak repository

This folder serves the official Flatpak remote at `https://flatpak.napture.xyz`.
Flatpak repositories are static HTTPS directories, so no application server is
needed.

## What is here

| Path | Purpose |
| --- | --- |
| `public/` | Landing page, `napture.flatpakrepo` and the public signing key. |
| `repo/` | The OSTree repository, built locally and served at `/repo/`. It is not committed. |
| `scripts/build-repo.sh` | Builds the browser from `../browser` and updates `repo/`. |
| `scripts/init-signing-key.sh` | Creates the GPG signing key and writes the public files. |
| `Dockerfile`, `docker-compose.yml` | Serves the folder with nginx on the server. |
| `nginx.conf` | Static server config. `/` is `public/` and `/repo/` is the OSTree repo. |

# Kingdactyl

Kingdactyl is a self-hosted Minecraft management panel with a live console, file and configuration editing, plugin management, player tools, schedules, backups, staff permissions, and audit logs.

[Community Discord](https://discord.gg/uwDzfsysVs) · [Installation](docs/INSTALL.md) · [Security](SECURITY.md)

This repository contains the recovered application source, not private server data. Frontend and backend builds are verified on Windows with Node.js 24. Clean Ubuntu source installation and private-panel health checks passed CI; live Discord/Minecraft integration and production reverse proxies still require verification. See [known limits](docs/LIMITATIONS.md) before deploying publicly.

## Quick source setup

Install Git, Node.js 24 LTS with npm, and the Java version required by your chosen Minecraft server. Ubuntu LTS is the recommended documentation target; this is not a claim that every VPS has been tested.

```bash
git clone https://github.com/kayden-pixel/Kingdactyl.git
cd Kingdactyl
npm ci --ignore-scripts
npm run build
npm run setup
```

Download your server JAR from its official project website and put it at `minecraft/server.jar`. Configure `.env`, review and accept the Minecraft EULA yourself, then start the panel:

```bash
npm start
```

The panel listens at `http://127.0.0.1:8080`. It deliberately does not expose itself publicly or start Minecraft automatically. Follow the full installation guide for remote access, HTTPS, Java, ports, and persistent processes.

## Terminal installation into another folder

After cloning and reviewing the source, run:

```bash
bash scripts/install.sh "$HOME/apps/kingdactyl"
```

This Linux helper requires existing Git, Node.js 24+, npm and tar. It refuses to overwrite an existing destination, builds the checked-out Git commit, and creates fresh credentials. It does not install system packages, change firewall rules or modify other services. A versioned binary release installer with release checksum verification is not yet available.

## Development

```bash
npm ci --ignore-scripts
npm run build
npm test
npm run typecheck
```

The backend is TypeScript/Express/Socket.IO with SQLite. The frontend is React/Vite. Existing server source and tests were recovered alongside frontend build files from a previous preserved source snapshot.

## Minecraft and integration plugin

Kingdactyl launches the selected JAR as a child process and captures its console. This basic management does not require a Minecraft plugin. Bukkit/Paper plugins require compatible server software; vanilla Minecraft cannot load them. The original `KingDactylDiscord` source could not be recovered. A new independent bridge is in `minecraft-plugin/`; its Java 25/Paper 26.3 build is verified locally, but live chat/linking still needs testing. See [Discord setup](docs/DISCORD.md).

## AI-assisted setup

Send this public repository URL to Codex, ChatGPT, Claude or a compatible assistant and ask: “Read the installation guide, inspect my VPS without changing existing services, and help install Kingdactyl in a separate directory.” Ask it to verify the build, Java compatibility and public HTTPS access before exposing the panel.

Never share passwords, private keys, bot tokens, session secrets, player data or private backups with an AI assistant. Use your own terminal or approved credential mechanism for authentication. Review commands before running them.

## License

Kingdactyl and the new integration plugin source are licensed under [GPL-3.0-only](LICENSE), following the project owner's explicit ownership and licensing confirmation on 2026-12-04. Dependencies retain their respective licenses; see [third-party notices](THIRD_PARTY_NOTICES.md). Minecraft server binaries, private settings, databases, worlds and third-party plugin JARs are not included.

## Intelligent management feature branch

The feature branch adds bounded console diagnostics and HTML reports, optional private Python AI, encrypted provider settings, a floating Control/Deep Research chat, a limited permission-checked tool set, local knowledge retrieval and an independent Discord bridge. This remains a review/development snapshot, not a fully verified release.

- [AI installation and security](docs/AI.md)
- [Provider support and eligibility](docs/AI-PROVIDERS.md)
- [Knowledge and research](docs/KNOWLEDGE.md)
- [Error reports](docs/ERRORS.md)
- [Discord/plugin setup and protocol](docs/DISCORD.md)
- [Actual verification and remaining work](docs/VERIFICATION.md)

The AI engine is optional and disabled by default. No credentials are needed for basic panel installation. No VPS, production world, ModAI or production database was modified to develop this update.

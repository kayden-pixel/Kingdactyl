# Kingdactyl

Kingdactyl is a self-hosted Minecraft management panel with a live console, file and configuration editing, plugin management, player tools, schedules, backups, staff permissions, and audit logs.

[Community Discord](https://discord.gg/uwDzfsysVs) · [Installation](docs/INSTALL.md) · [Security](SECURITY.md)

This repository contains the recovered application source, not private server data. Frontend and backend builds are verified on Windows with Node.js 24. Linux installation and live Discord/Minecraft integration still require verification. See [known limits](docs/LIMITATIONS.md) before deploying publicly.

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

Kingdactyl launches the selected JAR as a child process and captures its console. This basic management does not require a Minecraft plugin. Bukkit/Paper plugins require compatible server software; vanilla Minecraft cannot load them. The separately installed `KingDactylDiscord` plugin's Java source was not present in the recovered source ZIP, so its binary is not redistributed and automatic plugin installation is not claimed.

## AI-assisted setup

Send this public repository URL to Codex, ChatGPT, Claude or a compatible assistant and ask: “Read the installation guide, inspect my VPS without changing existing services, and help install Kingdactyl in a separate directory.” Ask it to verify the build, Java compatibility and public HTTPS access before exposing the panel.

Never share passwords, private keys, bot tokens, session secrets, player data or private backups with an AI assistant. Use your own terminal or approved credential mechanism for authentication. Review commands before running them.

## License

Application licensing is pending verification of the original source ownership and notices. No new open-source license grant is made by this snapshot. Dependencies retain their respective licenses. Minecraft server binaries, private settings, databases, worlds and third-party plugin JARs are not included.

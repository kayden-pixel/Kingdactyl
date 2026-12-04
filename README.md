# Kingdactyl

A self-hosted Minecraft server management panel, being prepared for independent installation.

> **Release preparation:** This repository is not yet an installable release. No v1.0.0 release or verified terminal installer is available. Do not run installation commands from unofficial sources.

Kingdactyl is being extracted from an existing deployment while preserving its interface and architecture. The planned distribution includes the panel, its Minecraft integration plugin, configuration examples, and installation documentation.

## Release checklist

- Recover complete backend, frontend, and Minecraft integration plugin source.
- Remove deployment-specific settings and scan source and artifacts for secrets.
- Review dependency and plugin redistribution licenses.
- Build and test the application and integration JAR.
- Test an Ubuntu installation in an isolated environment.
- Publish versioned release archives and SHA-256 checksums.
- Document updates, backups, restoration, HTTPS, and uninstallation.

## Planned installation paths

1. A versioned Linux release installed using a documented terminal command with integrity verification.
2. A source installation with step-by-step build and configuration instructions.

Ubuntu is the intended first documented target. Supported distributions and minimum requirements will be listed after testing; compatibility with every VPS is not claimed.

Users will supply an appropriately licensed Minecraft server JAR and configure its filename, Java runtime, port, and memory allocation. Bukkit/Paper integration plugins require compatible server software; vanilla Minecraft cannot load these plugins. Accepting the Minecraft EULA remains the server owner's responsibility.

## AI-assisted setup

You may share this public repository URL with ChatGPT, Codex, Claude, or another coding assistant and ask it to explain the documentation or help install a verified release on your own VPS.

Do not share passwords, private SSH keys, bot tokens, session secrets, player data, or private backups with an AI assistant. Review commands and grant only the access required. An assistant must check the actual release and environment rather than assume installation is supported.

## Security and private data

Private deployment archives, Minecraft worlds, player data, credentials, and database exports do not belong in this repository. Do not upload production `.env` files or existing server configuration directories.

## License

An open-source license will be added after reviewing the existing source and dependency licenses. Until then, this repository does not grant an open-source license to unpublished application code.

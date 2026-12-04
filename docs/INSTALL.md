# Installation and operation

## 1. Choose a host

Use a Linux VPS where you can run a persistent user process, bind an allocated TCP port, install or supply Node.js and Java, and store persistent files. Ubuntu LTS is the first recommended target. Debian and other glibc Linux systems may work; they have not been installation-tested. Restricted hosting must provide a supported startup hook or process manager. Do not assume systemd, sudo, Docker or unrestricted ports are available.

Hardware minimums have not been measured. Reserve RAM for Linux, the panel and Java separately. The example assigns Java up to 2 GB; reduce or increase it to fit your actual limit and workload. Keep sufficient disk space for worlds and multiple backups. Check `free -h` and `df -h .` before installation.

## 2. Install prerequisites

Obtain Git, Node.js 24 LTS with npm, and Java from your distribution or their official vendors. Verify their published checksums when downloading binaries. Use a normal user. On a restricted VPS use local binaries or ask the provider for supported access; do not bypass restrictions.

```bash
git --version
node --version
npm --version
java -version
```

Java must match the chosen Minecraft release; the previous Paper 26.3 deployment used Java 25. That does not establish compatibility with every JAR or plugin.

## 3. Download and build

```bash
git clone https://github.com/kayden-pixel/Kingdactyl.git
cd Kingdactyl
npm ci --ignore-scripts
npm run build
npm run setup
```

Setup preserves an existing `.env`. On first use it generates a random session secret and owner password and writes `.env` with private Unix permissions. Read the password locally, do not paste it into chat or commit it. The initial username is `owner`. Bootstrap credentials only create a user when the database is empty; changing them later does not reset an existing account.

## 4. Supply Minecraft

Download a licensed server JAR from the official Paper or Minecraft project. Verify its published integrity information. Put it at `minecraft/server.jar`; alternatively set `KINGDACTYL_JAR` to its actual filename. Set `KINGDACTYL_JAVA_BIN` to the Java executable and `KINGDACTYL_JAVA_MEMORY` to a suitable heap such as `-Xms1G -Xmx2G`.

The server directory and working directory must point to the same intended Minecraft installation. Existing worlds can be copied here only while their original server is stopped. Preserve their plugin data and required Java version. Do not run two instances against the same world.

Read the Minecraft EULA at https://www.minecraft.net/eula and accept it yourself if you agree. The installer does not accept it for you. Configure `server.properties` with an allocated Minecraft TCP port and set the matching public host/port in `.env`. Keep online authentication enabled unless you understand and secure the specific proxy arrangement.

## 5. Start and sign in

```bash
npm start
```

Visit `http://127.0.0.1:8080` locally. For a remote VPS, create an SSH tunnel from your PC:

```bash
ssh -L 8080:127.0.0.1:8080 YOUR_USER@YOUR_VPS
```

Then open that local URL and sign in with the generated owner account. Use the panel's server power controls to start Minecraft after checking the console and EULA. Plugins are installed into the configured server's `plugins` directory; use only software compatible with your server and review updates before installing them.

## 6. HTTPS and public access

Use a properly configured Caddy, nginx or provider HTTP reverse proxy for the panel, with a valid certificate and WebSocket forwarding to `127.0.0.1:8080`. Set `KINGDACTYL_PANEL_URL=https://panel.example.com`. Enable `KINGDACTYL_TRUST_PROXY=1` only when a trusted proxy is the only path to the backend. If your provider proxy requires binding an allocated public port, configure that explicitly and firewall it as appropriate. Do not expose HTTP admin traffic on an untrusted network.

Example Caddy configuration on a host you control:

```caddyfile
panel.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Minecraft uses its own TCP connection; an ordinary HTTP proxy is not a Minecraft proxy. Bedrock needs UDP and appropriate compatible server software.

## 7. Persistent process

Use the host's existing supported process manager. With an independently installed PM2:

```bash
pm2 start scripts/start.mjs --name kingdactyl --interpreter node
pm2 save
```

Configure boot recovery through your provider or an administrator-approved startup mechanism. `pm2 save` alone does not create a boot service. Do not overwrite another application's startup scripts. Restarting or stopping the panel also affects its managed Minecraft process; stop Minecraft gracefully and verify saved logs before upgrades.

## 8. Storage, backups and restoration

Panel accounts and schedules live in `data/kingdactyl.db` by default. Keep `.env`, the entire `data` directory, Minecraft worlds, plugins and configuration private. An external database setting does not by itself migrate SQLite records.

Stop Minecraft gracefully before a consistent world backup. For the simplest complete copy, stop the panel too and copy its `.env`, `data`, and `minecraft` directories to secure offline storage. Test your archive and compare SHA-256 hashes after transfer. Restore into a separate location first, install the same software versions and point `.env` at the restored directories. Do not overwrite an active world or reset balances. Keep credential-bearing backups out of GitHub.

## 9. Updates and removal

Back up private state, stop Minecraft and the panel, inspect the new commit, update source, run `npm ci --ignore-scripts`, build, run tests and restart. Preserve `.env`, `data` and `minecraft`. No automatic update schedule or release cadence is promised.

For removal, stop only the Kingdactyl process and remove only its own approved startup entry. Copy backups off-host, then review exact install paths before deleting them. Preserve shared Java/Node installations and other applications.

## Troubleshooting

- JAR missing: check `KINGDACTYL_SERVER_DIR` and `KINGDACTYL_JAR`.
- Java startup errors: verify Java version, memory and plugin compatibility in the console.
- Owner login fails: bootstrap is only for a new database; preserve the existing database and use an authorized account recovery workflow.
- Console disconnects: check proxy WebSocket support and browser errors.
- Port unreachable: confirm the provider allocation, listener and firewall, then test the actual Minecraft protocol.
- No frontend: run `npm run build` and check `web/dist`.

For community help: https://discord.gg/uwDzfsysVs. Remove secrets and private player information from diagnostic reports.

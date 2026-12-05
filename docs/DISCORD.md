# Independent Discord bridge

The original KingDactylDiscord Java source could not be recovered from the available legitimate source archives. `minecraft-plugin/` is a new independent implementation, not a decompilation or copy of DiscordSRV. No ModAI service or private bot credentials are required.

## Configure your own bot

1. Create a bot in the [Discord Developer Portal](https://discord.com/developers/applications). Keep its token private.
2. Enable Message Content intent. The Node bot requests Guilds, GuildMessages and MessageContent. Privileged-intent access is subject to Discord's eligibility/approval rules.
3. Invite it with View Channel and Send Messages in the chosen channel. For optional timeouts, grant Moderate Members and ensure role hierarchy permits the operation. Do not grant Administrator. DMs must be deliverable for account-link codes.
4. In Settings → Discord integration, enter bot token, guild ID, chat channel ID and a random bridge token of at least 32 characters. Save and check Discord/plugin connection status. Blank token fields retain stored values. Disconnect stops the bot and removes stored configuration credentials.
5. Configure the same bridge token and panel URL in the plugin's private config. This is a separate secret from the Discord bot token. Do not commit either.

The setup route requires `settings:manage`; status requires `settings:view`. Tokens are encrypted with AES-256-GCM in panel SQLite and never returned to the browser. Environment variables are an optional initial configuration; an encrypted saved configuration takes precedence. Protect the panel session secret and backups. Removing the saved configuration also suppresses inherited environment credentials until the owner explicitly reconfigures it.

Official references: [Gateway intents](https://docs.discord.com/developers/events/gateway#gateway-intents), [permissions](https://docs.discord.com/developers/topics/permissions), [Developer Policy](https://support-dev.discord.com/hc/en-us/articles/8563934450327-Discord-Developer-Policy).

## Build and install the Minecraft plugin

Requires Java 25 and Gradle 9.4.1. The current compile target is Paper API `26.3.build.205-stable`; other Minecraft versions are not runtime-verified. Vanilla cannot load this Bukkit/Paper plugin.

```bash
gradle -p minecraft-plugin build --no-daemon
```

The local output is `minecraft-plugin/build/libs/KingdactylBridge-0.1.0.jar`. Source compilation and real loopback HTTP transport checks passed locally; incoming response bodies are capped while receiving them. No release artifact is published while live Paper/Discord and clean-install verification remain outstanding. After those gates, copy an approved JAR into your test server's plugins folder, start that test server, configure `plugins/KingdactylBridge/config.yml`, and restart it in an approved maintenance window. Do not replace an existing production integration blindly.

Supported source features: bidirectional chat, player join/leave and server start/stop events, connection status, retry/reconnect, duplicate/loop protection and linking. Console streaming, multiple independently mapped channels and AI moderation are not implemented. The new source has not been tested against a live Discord bot or running Paper server.

## Protocol 1

- Plugin → Node: `POST /api/bridge/events`, JSON containing `protocol:1`, unique `id`, `type` (`chat`, `join`, `leave`, `startup`, `shutdown`, `link`), optional `player`/`text` or `uuid`/`code` for linking.
- Plugin polls `GET /api/bridge/messages` every two seconds, receiving `{protocol:1,messages:[{id,text}]}`. Both directions require `Authorization: Bearer <bridge-token>`.
- Non-loopback plugin URLs require HTTPS. Authentication/protocol failures are rejected. Queue sizes, text lengths, IDs and rate limits are bounded. Offline Discord returns retryable failure. Minecraft broadcasts are scheduled on the Bukkit main thread. No console command endpoint exists in this bridge.
- Plugin holds up to 200 outgoing events in memory; Node retains 100 chat messages and bounded duplicate IDs. Queues are not durable and can lose messages across restart or overflow. Shutdown notification is best effort, not guaranteed delivery.
- Use `!kdlink` in the configured Discord channel to receive a private five-minute code. Run `/kdlink CODE` in Minecraft. `/kdbridge` is an operator connection-status command. Link codes are one use, bounded and never grant panel or AI permissions.

## Local moderation

Opt-in local rules cover blocked words, repeated messages, bursts, mass mentions, invite links and excessive links. Comma-separated exempt role IDs are supported. Default action is a rule warning and audit entry; optional 60-second timeouts require explicit administrator configuration and Discord permission/hierarchy checks. No permanent bans are automatic. Human moderators review warnings/timeouts and handle appeals through their community's documented channel.

No Discord messages are sent to an AI provider or used for training by this integration. AI-assisted classification, configurable thresholds and a dedicated review queue remain unavailable. Local moderation continues with no AI credentials or with the AI engine offline. Bot/webhook messages and other guilds/channels are ignored, and outbound mentions are disabled to prevent loops and mass pings.

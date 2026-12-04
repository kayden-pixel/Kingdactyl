# Discord integration

Community: https://discord.gg/uwDzfsysVs

The private deployment used a separately installed `KingDactylDiscord-1.0.0.jar`. Its Java source and verified redistribution license were not in the recovered archive. This public snapshot therefore does not bundle it or advertise working Discord chat, account linking or console streaming.

Do not reuse the original deployment's bot token, channel IDs or ModAI service. Once a source-reviewed integration is available, each installation must create its own Discord bot, store its token in private configuration, invite it with only the required permissions, and select its own server/channels. Never give a bot Administrator merely for convenience. Exact intents, permission requirements and configuration keys must be documented from that implementation rather than guessed.

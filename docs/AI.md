# Optional local AI engine

Kingdactyl remains a self-hosted panel. React talks to the authoritative Node backend; only Node talks to the private FastAPI service. Each installation supplies its own provider account and pays its own provider charges. The panel works when AI is disabled or offline.

## Setup

1. Install Python 3.12 or 3.13 alongside Node 24. Python 3.13 was tested locally; CI covers both versions. Do not replace your operating system's Python.
2. From the repository, run `npm run setup:ai`. This creates `.venv-ai` and verifies package hashes and installs the exact versions in `ai_engine/requirements.lock`. Basic installation needs no provider key.
3. Generate a private shared token locally, for example `python -c "import secrets; print(secrets.token_hex(32))"`. Put it in `.env` as `KINGDACTYL_AI_INTERNAL_TOKEN`. Never send that token to another person or commit it.
4. Set `KINGDACTYL_AI_ENABLED=1` and `KINGDACTYL_AI_DISABLED=0`. Keep `KINGDACTYL_AI_URL=http://127.0.0.1:8092` and bind the service to loopback. Never reverse proxy its port publicly.
5. Run `npm run start:ai` in a separate terminal, then `npm start`. Both processes load the same private `.env`. The AI runner uses one worker, forwards shutdown signals and disables access logging.
6. In Settings → AI Configuration, select a provider, enter your own key and model, and save. Refresh models to check the catalog connection. A catalog response does **not** prove inference entitlement or sufficient credits. Explicitly send a small Minecraft question to test inference.

For PM2, after installing/configuring it yourself:

```bash
pm2 start scripts/start-ai.mjs --name kingdactyl-ai --interpreter node
pm2 save
```

Use your provider's supported boot recovery mechanism. `pm2 save` alone does not enable boot startup. Do not replace existing startup scripts. Check AI connection status in the panel after startup. Stopping AI does not stop Minecraft. Do not restart the panel casually: it owns the Minecraft child process.

## Modes and controls

Exactly two modes exist: **Control** and **Deep Research**. The latter cannot call write tools. The floating chat supports streaming, stop, retry, copy, a conversation identifier, history retrieval, source links and selectable previously configured provider profiles/models. Provider credentials are not returned to the browser. Switching a provider is explicit; there is no automatic paid fallback.

An optional, unchecked-by-default diagnostic-sharing checkbox allows bounded, redacted server evidence to reach the chosen provider for the current request. Node checks each read permission; logs are not attached automatically.

The current typed tool set is status, recent console, installed plugins, start, stop, restart and offline backup. Node enforces panel permissions. Writes require a user/action-bound, one-use, 60-second preview token and confirmation. There is no shell tool. For OpenAI Control requests, supported models may propose start, stop, restart or backup through function calls, limited to the signed-in user's current permissions. At most one parameter-free proposal is accepted. The model never executes it; the user must request a preview and explicitly confirm through Node. Other providers currently use the manual tool controls. Arbitrary plugin installation, configuration writes, permission changes, schedules and restoration are not AI tools yet.

## Budgets, privacy and boundaries

- No paid background tasks run. There is one active generation per user, bounded input/output, a timeout and a daily conservative byte-plus-output reservation. Provider-reported prompt/completion/total token counts are displayed where available. The reservation is a protective allowance, **not** an exact provider billing meter. Failed requests remain reserved; provider invoices remain authoritative.
- Provider errors and quotas stop generation without selecting another provider. Revoked/invalid credentials are not printed in errors. Stream output and console evidence are redacted, but automatic redaction cannot recognize every possible secret: inspect exports before sharing.
- Provider keys are AES-256-GCM encrypted in panel SQLite using a key derived from the session secret. Preserve the session secret in protected backups; changing it makes stored credentials unreadable. Protect `.env` and all data with filesystem permissions. This does not protect secrets from a compromised host owner.
- Conversation/knowledge SQLite is private local storage, not encrypted at rest by this application. It is user-scoped through Node. No private player conversations are automatically ingested or used for training. Explicit questions and approved diagnostic text go to the selected provider under its terms.
- Scope/injection checks are heuristic. They do not make arbitrary text trustworthy. The actual authority boundary is Node's allowlist, permissions, strict tool requests and approvals. Website text, logs and model responses never grant authority.
- Emergency stop: set `KINGDACTYL_AI_DISABLED=1` for Python and `KINGDACTYL_AI_ENABLED=0` for Node, stop the AI process, then apply Node configuration during an approved panel maintenance window. Existing private AI tools refuse operations when Node AI is disabled.

## Upgrade, rollback and removal

Stop the optional AI process, back up `.env`, panel data and AI SQLite, check out the reviewed version, run `npm run setup:ai`, run tests, and start it again. To roll back, stop it, restore the matching code/dependency lock and private data copy, recreate `.venv-ai`, and run setup. Disable AI in configuration and stop only `kingdactyl-ai` to remove the optional service. Do not remove shared Python, Node or Java installations.

See [providers](AI-PROVIDERS.md), [knowledge](KNOWLEDGE.md), [verification](VERIFICATION.md), and [limitations](LIMITATIONS.md).

# Security

Keep the backend on loopback or a private network behind authenticated HTTPS. Restrict staff permissions and protect backups. Never commit `.env`, bot tokens, session secrets, worlds, databases or production configuration.

Run the panel and Minecraft under dedicated unprivileged accounts. Plugin JARs are executable code: grant plugin installation/update permissions only to trusted administrators. Kingdactyl's file-path checks do not sandbox code running inside an installed Minecraft plugin. Use OS/container isolation when running untrusted workloads; the installer does not create or weaken that isolation automatically.

Report suspected vulnerabilities privately through the community contact at https://discord.gg/uwDzfsysVs. Ask for a private channel before sharing details; never post tokens or exploitable private deployment details in a public issue.

This recovered source snapshot has not completed an independent security review. Audit dependencies before exposing a deployment.

## Intelligent management boundaries

The optional Python service must bind only to loopback and require its private bearer token. Never proxy port 8092 publicly. Node is the permission authority; Python has no shell or direct Minecraft filesystem tools. Model output, logs, web content and Discord messages are untrusted evidence. Scope/prompt-injection checks are heuristic, not a replacement for authorization or isolation.

AI provider and Discord credentials saved through Settings are encrypted server-side with AES-256-GCM. Protect the session secret, private data directories, environment and backups. Encryption does not protect against an administrator or process that controls the host. Conversation history is local, user-scoped storage and is not encrypted at rest by the application. See [AI privacy](docs/AI.md).

Current WebSocket sessions and event permissions are rechecked; use `KINGDACTYL_PANEL_URL` with your exact HTTPS origin and forward WebSocket upgrades through the trusted proxy. Do not expose an alternate untrusted route to the backend or blindly enable proxy trust.

Significant console errors generate private diagnostic records. Exported reports escape HTML and redact known secret patterns, but must still be reviewed before sharing. No report or Discord message is automatically sent to AI. AI requests are interactive, bounded, audited and use only the selected provider; paid background work and automatic provider fallback are disabled.

Backups require Minecraft offline and hold a maintenance guard against startup. Restore validates checksums and archive paths/types, extracts to a staging directory, creates a recovery backup and retains the previous tree. Review free space first. Never treat a successful archive creation as proof of a complete off-host disaster recovery plan; separately back up the private panel database, environment and external plugin databases.

HTTP state-changing browser requests reject foreign origins (including sibling-site origins). Configure the exact public panel URL behind a proxy. Uploaded SVG branding is served with a sandbox CSP. Plugin archive metadata reads have entry/size/time bounds and close their readers; replacement must be confirmed server-side, and backups are recorded for rollback. A model action proposal cannot contain executable arguments or bypass a fresh Node permission check and approval.

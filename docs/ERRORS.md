# Console errors and diagnostic reports

Console → Errors shows a per-user unread count. Show Errors controls rendered console lines; original console history is retained. Detection covers common warnings, Java exceptions, missing plugins and startup failures. Normalized fingerprints group repeated entries. Stack continuations and recent context are bounded. This is pattern detection, not a guarantee of identifying every crash or attributing every plugin/version.

Stored records contain title, severity, first/last timestamps, likely plugin name, occurrence count, resolution state, trace and context. Configure retention with `KINGDACTYL_ERROR_LIMIT` (10–5000, default 500) and `KINGDACTYL_ERROR_RETENTION_DAYS` (1–365, default 30). Persisted console logs rotate at 16 MB with three older segments; individual lines and partial-line buffers are capped at 32 KB. Minecraft's own log rotation remains separately configured by Minecraft.

Open a record for HTML, TXT or JSON reports, copying diagnostics, marking it resolved, or explicitly asking AI to analyze it. Reports work with AI disabled. HTML is generated on demand from stored diagnostic data, escapes dynamic values, uses a restrictive sandbox CSP, and includes no executable plugin content. Reports are never uploaded automatically.

Java/Minecraft/plugin versions are snapshotted when recognizable startup lines have been observed by this panel process. Unknown or historical values remain unrecorded rather than inferred. Suggested causes/steps are general guidance, not verified repairs. Documentation links currently point to Paper's general documentation; plugin-specific link discovery is unfinished. AI analysis only runs after the user sends the prepared question.

Known credential patterns and IP addresses are redacted. Inspect reports before sharing: unusual secrets, IPv6 addresses, player identifiers or sensitive context may still need manual removal. Raw original logs may contain private data and are never public artifacts. Modifying a third-party Java plugin's source requires access, permission and a separate build; a diagnostic report does not repair that plugin.

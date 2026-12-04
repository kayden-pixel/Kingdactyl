# Local knowledge and research

This is retrieval, not external model training. A private SQLite database stores per-user conversation history, explicit verified facts, version/source metadata and retrieval times. Only a user-confirmed knowledge submission becomes a saved fact. Model suggestions and public search results are not automatically saved as successful resolutions.

Settings → AI Configuration supports private data export and clearing. Disable the optional AI service to disable retrieval. The UI supports inspection and per-user disabling/re-enabling of knowledge retrieval while preserving saved facts. An individual-fact editor is not implemented. History is capped at 200 messages per user; verified knowledge is capped at 100 facts per user. Conservative usage reservations are stored locally and do not estimate monetary cost.

Deep Research retrieves matching local facts plus public Modrinth search results. The research module also provides a GitHub public issue-search adapter, but it is not automatically orchestrated through chat yet. Each result includes its URL, retrieval time, source and unverified confidence. Local knowledge can contain explicit version information; public compatibility must still be checked against the linked source.

Only fixed official API destinations are used. Queries are encoded, redirects disabled, responses limited to 1 MB, three results returned, and a bounded 128-entry cache expires after ten minutes. No arbitrary URL fetching, downloaded code execution, private Discord scraping or self-bots are supported. A search failure does not turn a model guess into evidence.

References: [Modrinth API](https://docs.modrinth.com/api/), [GitHub REST](https://docs.github.com/en/rest), [CurseForge API](https://docs.curseforge.com/rest-api/). CurseForge, official documentation ingestion and GitHub README/release/source retrieval remain unfinished; CurseForge requires authorized API access. The current implementation must not be described as comprehensive Minecraft research.

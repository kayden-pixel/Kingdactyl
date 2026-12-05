# Licensing and provenance

Copyright (c) 2026 Kingdactyl contributors. Kingdactyl application code and the newly implemented KingdactylBridge source are licensed under **GPL-3.0-only**; see [LICENSE](LICENSE). The project owner explicitly confirmed ownership/permission and this license choice on 2026-12-04. Existing third-party copyright and license notices must be retained. This grant does not relicense third-party dependencies or Minecraft software.

The application was recovered from the owner's legitimate source snapshots. The original custom Discord plugin's source was absent. The new `minecraft-plugin/` implementation was written independently; no original compiled plugin or DiscordSRV code is included. No Minecraft server JAR, private backups, worlds, player databases or bot credentials are distributed.

The npm lock records integrity hashes and dependency licenses. [The dependency inventory](docs/dependency-licenses.json) records resolved npm, Python and Java dependency versions/licenses for this checkpoint. It is an inventory rather than an assertion that future dependency changes will remain compatible. Preserve each dependency's own notices when packaging it, and review any `not recorded` entry before redistribution.

Key dependency families include React/React Router/Vite/Express/Socket.IO/Discord.js (their recorded permissive licenses), FastAPI/Pydantic/httpx/uvicorn (their recorded licenses), and Python's independently licensed runtime. Some build dependencies use MPL-2.0; their source and notices remain governed by that license. Installed npm/Python dependencies come from their package registries and are not vendored into this repository.

The new bridge compiles against Paper API `26.3.build.205-stable` (Paper's upstream GPL licensing/notices) and Gson `2.14.0` (Apache-2.0). Both are `compileOnly`: the bridge JAR contains the project's classes and resources, not Paper, Gson or a Minecraft server. Gradle and the JDK remain separately licensed build tools. If dependencies or runtime binaries are bundled in a future release, that release needs its own complete notices and corresponding-source review.

This source checkpoint does not publish a new binary release. Live Minecraft/Discord integration and clean-install verification remain release gates.

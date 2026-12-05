# Verification record — 2026-12-05

This describes the intelligent-management feature branch. It is not a v1.0.0 release certification. No production VPS, player data, ModAI or production database was used or modified.

## Local checks

- Windows, Node 24: frontend/backend build and TypeScript checks pass.
- Backend suite: 134 passing tests and one existing skipped test (135 total).
- Python 3.13 virtual environment: 22 mocked tests pass; Ruff check/format checks pass. FastAPI TestClient emits a deprecation warning about its httpx adapter, not a test failure.
- Java 25/Gradle 9.4.1: the independent Paper 26.3 bridge compiles. The Java build also runs real loopback HTTP transport checks for authentication responses and declared/chunked response-size limits. There is no running-Paper or real-bot test in this local result.
- npm audit: zero known findings at this checkpoint. pip-audit initially found two advisories in opentelemetry-api 1.45.0; it was upgraded to 1.45.2, tests passed and repeat audit found no known findings. Audit results are time-sensitive and are not a complete security assessment.
- Browser, isolated loopback panel: signed in, navigated Settings/Console/Errors, confirmed live console socket connection, Show Errors control, Discord offline status, collapsible encrypted-configuration forms, exactly Control/Deep Research, provider/model controls, explicit diagnostic-sharing checkbox and disabled Send while AI is offline. This did not use production settings or paid credentials.
- Backup tests: complete-tree restoration, preserved previous tree, corrupt-checksum refusal, malicious symbolic-link archive refusal and startup exclusion during offline maintenance. Migration tests open the generated independent SQLite snapshot and verify integrity/preserved rows.

## Automated CI

The workflow covers Node build/test/typecheck/audit, Python 3.12 and 3.13 tests/lint, Java bridge compilation and a clean Ubuntu source installation with optional AI dependencies plus private-panel HTTP health/auth smoke checks. Workflow configuration alone is not evidence of a passing run; consult the pull request's actual checks.

## Unverified or unfinished

- No VM was manually provisioned or tested locally. No hardware minimum, universal VPS compatibility, production HTTPS/proxy test, real Minecraft boot, external connectivity or real Discord delivery is claimed.
- Provider protocol behavior is mocked. No account eligibility, paid inference, real model entitlement, billing accuracy or provider-specific optional model parameters have been verified with credentials.
- ChatGPT/Codex client registration and a restricted app-server environment are absent. Anthropic/Antigravity adapters are absent; disabled integrations are documented rather than simulated.
- The tool set is intentionally limited. OpenAI Control can propose four parameter-free actions within Node-provided permissions; previews and actual execution remain user-invoked and authorized again by Node. Model-directed multi-step tool orchestration, AI config/plugin/permissions/schedule/restore actions and destructive two-stage approval workflows remain unfinished. Manual existing panel functionality remains the appropriate management path.
- Research automatically uses local facts and Modrinth search. Comprehensive documentation ingestion, CurseForge and GitHub issue/release/source adapters are unfinished. Source confidence is not a promise of correctness.
- Discord chat/link/reconnect code is compiled and the Node protocol is mocked. Real Gateway intents, role hierarchy, shutdown ordering and in-game behavior still need an isolated test with the installation owner's bot. Queues are bounded in-memory buffers, not durable delivery.
- AI Discord moderation, moderator review UI and restricted console streaming are unavailable. Local rules do not depend on AI.
- Diagnostic plugin attribution/version extraction is best effort. Unknown values remain unrecorded; HTML analysis is guidance until explicitly analyzed. Redaction does not guarantee removal of every secret/private identifier.
- Installation does not silently install OS packages, open firewalls, obtain TLS certificates or overwrite process-manager startup scripts. No release-downloading bootstrapper or new binary release is published.

## Suggested verification sequence

Review/merge the security and offline diagnostics changes first after CI passes. Then test an isolated Paper instance with the bridge and a separate Discord bot. Verify one provider through a small authorized request. Test optional AI lifecycle and approved tool previews before expanding tools. Complete provider eligibility/isolation and research/moderation gaps before describing the overall requested platform as finished.

A local heuristic credential scan covered 185 source/index and reachable-history blobs and found no high-confidence private keys, GitHub/AWS/provider tokens or JWTs. This is not an independent secret audit. Generated distributions are not published by this branch.

## Follow-up verification

- The first full Ubuntu CI run passed all five jobs: Node build/test/typecheck/audit, clean source installation with optional AI dependencies and HTTP authentication smoke checks, Python 3.12, Python 3.13 and Java bridge build. [Run 47430015333](https://github.com/kayden-pixel/Kingdactyl/actions/runs/47430015333) covered commit `2bae582`. Later commits require their own CI result.
- Added regression coverage for confirmed plugin replacement/rollback, oversized ZIP metadata, occupied plugin enable targets and a plugins-directory junction pointing outside the Minecraft root. Replacements now create the rollback record promised by the UI; updates preserve disabled state and avoid filename-prefix deletion of unrelated plugins.
- Added same-origin protection for HTTP mutations, SVG response sandboxing, bounded Java HTTP response subscribers and request-owned AI cancellation cleanup.
- A disposable browser test on 2026-12-05 exercised the actual Node → private Python → browser stream with a test-only mocked provider: first chunk, completion, usage display, cancellation after the first chunk and successful retry. No external provider was called. Both test processes were stopped afterward; the fixture is ignored and is not product code.
- Provider usage counters are shown when supplied. OpenAI function-call proposals are bounded to one allowlisted parameter-free action; shell names and extra arguments are rejected in tests. No proposal executes by itself.

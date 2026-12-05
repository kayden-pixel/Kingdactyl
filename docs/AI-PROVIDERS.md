# Provider integration status

Seven OpenAI-compatible HTTP adapters are implemented with mocked discovery, stream and failure tests: OpenAI API, Gemini, Ollama, xAI Grok, MiniMax, OpenRouter and an owner-configured custom HTTPS endpoint. **No real credentials, paid inference or subscription entitlements were tested.** Treat external-provider deployment as an opt-in integration that requires your own connection and small inference check.

Official references and configured destinations:

- [OpenAI Chat API](https://developers.openai.com/api/reference/resources/chat): `https://api.openai.com/v1`.
- [Gemini OpenAI compatibility](https://aistudio.google.com/docs/openai): `https://generativelanguage.googleapis.com/v1beta/openai`.
- [Ollama API](https://docs.ollama.com/api/introduction): local `http://127.0.0.1:11434/v1`. Install and load your model separately. No hosted API key is required for this local adapter.
- [xAI API](https://api.x.ai/docs/): `https://api.x.ai/v1`.
- [MiniMax compatibility](https://platform.minimax.io/docs/api-reference/text-openai-api): `https://api.minimax.io/v1`. If model discovery returns 404, the adapter reports that discovery is unsupported; enter the model identifier manually. It does not invent a catalog.
- [OpenRouter API](https://openrouter.ai/docs/api_reference/overview): `https://openrouter.ai/api/v1`.
- Custom: set `KINGDACTYL_AI_CUSTOM_BASE` on the server to a trusted HTTPS OpenAI-compatible base. The browser/model cannot choose URLs. Redirects and environment proxy inheritance are disabled. This explicit owner trust destination can reach the network available to the AI service; use OS-level egress restrictions where stronger isolation is required.

Models come from the selected provider's catalog where available. An owner can enter a model identifier; the provider must authorize the actual request. There are no hardcoded guaranteed model lists. A provider may reject an unsupported `max_tokens`, model or compatibility option; such errors stop the request and need an adapter update. Provider-reported token counts are displayed when present; otherwise the UI reports the conservative reservation. OpenAI Control supports one allowlisted function-call action proposal with user approval; other adapters do not yet support model-generated action proposals. Models that reject function calling fail cleanly; no paid fallback is selected.

## Unavailable integrations

- **Sign in with ChatGPT / Codex** is disabled. [Official SIWC](https://developers.openai.com/siwc) and [registration](https://developers.openai.com/siwc/request-client-id) require eligibility and a registered client. Kingdactyl has no verified client registration. The [official app-server protocol](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) is not integrated: a restricted execution environment and token lifecycle still need implementation and testing. No private application credentials, cookies or unofficial OAuth endpoints are used. Use an OpenAI API key instead.
- **Anthropic** is disabled: a native adapter, eligibility checks and tests have not been implemented.
- **Google Antigravity** has [official SDK documentation](https://antigravity.google/docs/install/). Kingdactyl has not implemented/tested its SDK, authorization or isolation. Its existence is not treated as permission to reuse another application's credentials.

Disconnect removes this user's saved provider credentials; it does not cancel an account or subscription at the provider. Check provider eligibility and account terms yourself. Never share one account's access with unrelated installations/users.

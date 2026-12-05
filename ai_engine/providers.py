import json
import os
from urllib.parse import urlsplit

import httpx

BASES = {
    "openai": "https://api.openai.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    "ollama": "http://127.0.0.1:11434/v1",
    "grok": "https://api.x.ai/v1",
    "minimax": "https://api.minimax.io/v1",
    "openrouter": "https://openrouter.ai/api/v1",
}
ACTIONS = {"start", "stop", "restart", "backup"}


class ProviderError(Exception):
    def __init__(self, code: str):
        self.code = code


def base_url(provider: str) -> str:
    if provider == "custom":
        base = os.environ.get("KINGDACTYL_AI_CUSTOM_BASE", "")
        u = urlsplit(base)
        # Deployment owner chooses the trust destination, never a browser or model.
        if u.scheme != "https" or not u.hostname or u.username or u.password or u.query or u.fragment:
            raise ProviderError("custom_endpoint_not_configured")
        return base.rstrip("/")
    if provider not in BASES:
        raise ProviderError("provider_not_implemented")
    return BASES[provider]


def headers(provider: str, key: str) -> dict[str, str]:
    if provider != "ollama" and not key:
        raise ProviderError("missing_credentials")
    return {"Authorization": f"Bearer {key}"} if key else {}


def check_status(status: int) -> None:
    if status >= 400:
        raise ProviderError(
            "invalid_credentials" if status in (401, 403) else "quota_exhausted" if status == 429 else "provider_error"
        )


async def discover(provider: str, key: str, timeout: int = 30, transport=None) -> list[str]:
    async with httpx.AsyncClient(
        timeout=timeout, follow_redirects=False, trust_env=False, transport=transport
    ) as client:
        async with client.stream("GET", base_url(provider) + "/models", headers=headers(provider, key)) as response:
            if provider == "minimax" and response.status_code == 404:
                raise ProviderError("model_discovery_unsupported_enter_model_manually")
            check_status(response.status_code)
            content = bytearray()
            async for chunk in response.aiter_bytes():
                content.extend(chunk)
                if len(content) > 1_000_000:
                    raise ProviderError("response_limit")
        data = json.loads(content)
        return [
            str(item["id"])[:200]
            for item in data.get("data", [])[:1000]
            if isinstance(item, dict) and isinstance(item.get("id"), str)
        ]


async def stream(
    provider: str,
    key: str,
    model: str,
    messages: list[dict],
    budget: int,
    timeout: int,
    transport=None,
    on_usage=None,
    on_proposal=None,
    action_names=None,
):
    allowed_actions = ACTIONS if action_names is None else set(action_names)
    if not allowed_actions <= ACTIONS:
        raise ProviderError("tool_not_allowlisted")
    actions_enabled = on_proposal is not None and provider == "openai" and bool(allowed_actions)
    tool = None
    async with httpx.AsyncClient(
        timeout=timeout, follow_redirects=False, trust_env=False, transport=transport
    ) as client:
        async with client.stream(
            "POST",
            base_url(provider) + "/chat/completions",
            headers=headers(provider, key),
            json={
                "model": model,
                "messages": messages,
                "stream": True,
                "max_tokens": budget,
                **({"stream_options": {"include_usage": True}} if provider == "openai" else {}),
                **(
                    {
                        "tools": [
                            {
                                "type": "function",
                                "function": {
                                    "name": action,
                                    "description": f"Propose Minecraft {action}; no action runs until the panel user reviews and confirms.",
                                    "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
                                },
                            }
                            for action in sorted(allowed_actions)
                        ],
                        "tool_choice": "auto",
                    }
                    if actions_enabled
                    else {}
                ),
            },
        ) as response:
            check_status(response.status_code)
            size = 0
            async for line in response.aiter_lines():
                size += len(line)
                if size > 200_000:
                    raise ProviderError("response_limit")
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    value = json.loads(data)
                    if value.get("error"):
                        raise ProviderError("provider_error")
                    if on_usage and isinstance(value.get("usage"), dict):
                        usage = {
                            k: v
                            for k, v in value["usage"].items()
                            if k in {"prompt_tokens", "completion_tokens", "total_tokens"}
                            and type(v) is int
                            and 0 <= v <= 1_000_000_000
                        }
                        if usage:
                            on_usage(usage)
                    for choice in value.get("choices", []):
                        for call in choice.get("delta", {}).get("tool_calls", []):
                            if not actions_enabled or call.get("index") != 0:
                                raise ProviderError("tool_proposals_not_supported_or_limit_reached")
                            if tool is None:
                                tool = {"name": "", "arguments": ""}
                            function = call.get("function", {})
                            for field in ("name", "arguments"):
                                part = function.get(field, "")
                                if not isinstance(part, str):
                                    raise ProviderError("invalid_tool_proposal")
                                tool[field] += part
                                if len(tool[field]) > 4096:
                                    raise ProviderError("tool_proposal_limit")
                        content = choice.get("delta", {}).get("content")
                        if isinstance(content, str):
                            yield content
                except json.JSONDecodeError:
                    raise ProviderError("invalid_stream") from None
            if tool is not None:
                try:
                    arguments = json.loads(tool["arguments"])
                except json.JSONDecodeError:
                    raise ProviderError("invalid_tool_proposal") from None
                if tool["name"] not in allowed_actions or arguments != {}:
                    raise ProviderError("tool_not_allowlisted")
                on_proposal({"action": tool["name"], "executed": False})

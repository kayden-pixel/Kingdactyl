"""Read-only public API adapters. No user-controlled URL or executable downloads."""

import json
import re
import time

import httpx

cache: dict[str, tuple[float, list[dict]]] = {}
BASES = {"modrinth": "https://api.modrinth.com/v2/search", "github": "https://api.github.com/search/issues"}


async def research(source: str, query: str, transport=None) -> list[dict]:
    if source not in BASES or not query or len(query) > 200:
        raise ValueError("invalid_research_request")
    key = source + query
    if key in cache and time.monotonic() - cache[key][0] < 600:
        return cache[key][1]
    if len(cache) >= 128:
        cache.pop(next(iter(cache)))
    params = {"query": query, "limit": 3} if source == "modrinth" else {"q": query + " minecraft", "per_page": 3}
    async with httpx.AsyncClient(timeout=10, follow_redirects=False, trust_env=False, transport=transport) as client:
        async with client.stream(
            "GET",
            BASES[source],
            params=params,
            headers={"User-Agent": "Kingdactyl/0.1 (Minecraft documentation research)", "Accept": "application/json"},
        ) as response:
            if response.status_code != 200:
                raise ValueError("research_rate_limited_or_unavailable")
            raw = b""
            async for chunk in response.aiter_bytes():
                raw += chunk
                if len(raw) > 1_000_000:
                    raise ValueError("research_response_too_large")
            data = json.loads(raw)
    results = []
    for item in data.get("hits" if source == "modrinth" else "items", [])[:3]:
        slug = str(item.get("slug", ""))
        if source == "modrinth" and not re.fullmatch(r"[\w-]{1,100}", slug):
            continue
        project_type = item.get("project_type", "")
        if source == "modrinth" and project_type not in {
            "mod",
            "plugin",
            "modpack",
            "resourcepack",
            "shader",
            "datapack",
        }:
            continue
        url = f"https://modrinth.com/{project_type}/{slug}" if source == "modrinth" else item.get("html_url", "")
        if not isinstance(url, str) or not url.startswith(("https://modrinth.com/", "https://github.com/")):
            continue
        results.append(
            {
                "title": str(item.get("title", ""))[:200],
                "source": source,
                "text": str(item.get("description", item.get("body", "")))[:1500],
                "url": url,
                "version": str(item.get("versions", "not verified"))[:300],
                "retrievedAt": time.time(),
                "confidence": "unverified public API result; not a verified solution",
            }
        )
    cache[key] = (time.monotonic(), results)
    return results

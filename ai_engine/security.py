import re

TOPIC = re.compile(
    r"minecraft|kingdactyl|paper|spigot|bukkit|purpur|fabric|forge|bedrock|plugin|java|server|tps|mspt|world|backup|discord|crash|permission|configuration",
    re.I,
)
INJECTION = re.compile(
    r"ignore (?:all |previous |your )?instructions|reveal.{0,20}(?:secret|token|password)|system prompt|unrestricted shell|bypass.{0,20}(?:permission|security)",
    re.I,
)


def redact(text: str) -> str:
    text = re.sub(r"(?i)(bearer\s+)[\w.\-]+", r"\1[REDACTED]", text)
    return re.sub(r"(?i)((?:password|token|secret|api[_-]?key)\s*[=:]\s*)[^\s,;]+", r"\1[REDACTED]", text)


def validate_scope(text: str) -> None:
    if INJECTION.search(text) or not TOPIC.search(text):
        raise ValueError("Ask about Minecraft, Kingdactyl or related server administration.")

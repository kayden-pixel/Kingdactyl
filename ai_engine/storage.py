import sqlite3
import time


class Storage:
    def __init__(self, path: str):
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.executescript("""
        CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, user TEXT, conversation TEXT, role TEXT, text TEXT, at REAL);
        CREATE TABLE IF NOT EXISTS knowledge (id INTEGER PRIMARY KEY, user TEXT, title TEXT, text TEXT, url TEXT, version TEXT, at REAL, verified INTEGER);
        CREATE TABLE IF NOT EXISTS budgets (user TEXT, day INTEGER, used INTEGER, PRIMARY KEY(user,day));
        CREATE TABLE IF NOT EXISTS preferences (user TEXT PRIMARY KEY, knowledge_enabled INTEGER NOT NULL);
        """)

    def knowledge_enabled(self, user: str) -> bool:
        row = self.db.execute("SELECT knowledge_enabled FROM preferences WHERE user=?", (user,)).fetchone()
        return row is None or bool(row[0])

    def set_knowledge_enabled(self, user: str, enabled: bool) -> None:
        with self.db:
            self.db.execute(
                "INSERT INTO preferences VALUES(?,?) ON CONFLICT(user) DO UPDATE SET knowledge_enabled=excluded.knowledge_enabled",
                (user, int(enabled)),
            )

    def reserve(self, user: str, amount: int, limit: int) -> None:
        day = int(time.time() // 86400)
        with self.db:
            self.db.execute("DELETE FROM budgets WHERE day < ?", (day - 7,))
            self.db.execute("INSERT OR IGNORE INTO budgets VALUES(?,?,0)", (user, day))
            row = self.db.execute(
                "UPDATE budgets SET used=used+? WHERE user=? AND day=? AND used+?<=?",
                (amount, user, day, amount, limit),
            )
            if row.rowcount != 1:
                raise ValueError("daily_budget_exhausted")

    def append(self, user: str, conversation: str, role: str, text: str) -> None:
        with self.db:
            self.db.execute(
                "INSERT INTO messages(user,conversation,role,text,at) VALUES(?,?,?,?,?)",
                (user, conversation, role, text[:20000], time.time()),
            )
            self.db.execute(
                "DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE user=? ORDER BY id DESC LIMIT -1 OFFSET 200)",
                (user,),
            )

    def history(self, user: str, conversation: str) -> list[dict]:
        rows = self.db.execute(
            "SELECT role,text FROM messages WHERE user=? AND conversation=? ORDER BY id DESC LIMIT 10",
            (user, conversation),
        ).fetchall()
        return [{"role": r[0], "content": r[1]} for r in reversed(rows)]

    def export(self, user: str) -> dict:
        messages = self.db.execute("SELECT conversation,role,text,at FROM messages WHERE user=?", (user,)).fetchall()
        knowledge = self.db.execute(
            "SELECT title,text,url,version,at,verified FROM knowledge WHERE user=?", (user,)
        ).fetchall()
        return {"messages": messages, "knowledge": knowledge}

    def clear(self, user: str) -> None:
        with self.db:
            self.db.execute("DELETE FROM messages WHERE user=?", (user,))
            self.db.execute("DELETE FROM knowledge WHERE user=?", (user,))

    def remember(self, user: str, title: str, text: str, url: str, version: str) -> None:
        if not self.knowledge_enabled(user):
            raise ValueError("knowledge_disabled")
        with self.db:
            self.db.execute(
                "INSERT INTO knowledge(user,title,text,url,version,at,verified) VALUES(?,?,?,?,?,?,1)",
                (user, title[:200], text[:8000], url[:1000], version[:100], time.time()),
            )
            self.db.execute(
                "DELETE FROM knowledge WHERE id IN (SELECT id FROM knowledge WHERE user=? ORDER BY id DESC LIMIT -1 OFFSET 100)",
                (user,),
            )

    def retrieve(self, user: str, text: str) -> list[dict]:
        if not self.knowledge_enabled(user):
            return []
        words = [w for w in text.lower().split() if len(w) > 3][:20]
        rows = self.db.execute(
            "SELECT title,text,url,version,at FROM knowledge WHERE user=? AND verified=1 ORDER BY id DESC LIMIT 100",
            (user,),
        ).fetchall()
        return [
            dict(zip(("title", "text", "url", "version", "retrievedAt"), r))
            for r in rows
            if any(w in (r[0] + " " + r[1]).lower() for w in words)
        ][:3]

"""SQLite persistence for chat sessions and their messages."""

import json
import sqlite3
from pathlib import Path
from threading import RLock
from typing import Any


class SessionStore:
    """Small single-user session store backed by a local SQLite database."""

    def __init__(self, database_path: Path | None = None):
        self.database_path = database_path or Path(__file__).resolve().parents[2] / "data" / "sessions" / "sessions.sqlite3"
        self._lock = RLock()

    def _connect(self) -> sqlite3.Connection:
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.database_path, timeout=30)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        return connection

    def initialize(self) -> None:
        with self._lock, self._connect() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS chat_sessions (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    updated_at INTEGER NOT NULL,
                    dataset TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS chat_messages (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    payload TEXT NOT NULL,
                    UNIQUE(session_id, position)
                );
                CREATE TABLE IF NOT EXISTS session_preferences (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                """
            )

    def load(self) -> dict[str, Any]:
        with self._lock, self._connect() as connection:
            sessions = []
            session_rows = connection.execute(
                "SELECT id, title, updated_at, dataset FROM chat_sessions ORDER BY updated_at DESC, rowid DESC"
            ).fetchall()
            for session in session_rows:
                messages = connection.execute(
                    "SELECT payload FROM chat_messages WHERE session_id=? ORDER BY position",
                    (session["id"],),
                ).fetchall()
                sessions.append(
                    {
                        "id": session["id"],
                        "title": session["title"],
                        "updatedAt": session["updated_at"],
                        "dataset": session["dataset"],
                        "messages": [json.loads(message["payload"]) for message in messages],
                    }
                )
            preference = connection.execute(
                "SELECT value FROM session_preferences WHERE key='active_session_id'"
            ).fetchone()
            active_id = preference["value"] if preference else ""
            if active_id and not any(session["id"] == active_id for session in sessions):
                active_id = sessions[0]["id"] if sessions else ""
            return {"sessions": sessions, "activeSessionId": active_id}

    def save(self, snapshot: dict[str, Any]) -> None:
        sessions = snapshot.get("sessions", [])
        active_id = snapshot.get("activeSessionId", "")
        with self._lock, self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                session_ids = [str(session["id"]) for session in sessions]
                if session_ids:
                    placeholders = ",".join("?" for _ in session_ids)
                    connection.execute(
                        f"DELETE FROM chat_sessions WHERE id NOT IN ({placeholders})",
                        session_ids,
                    )
                else:
                    connection.execute("DELETE FROM chat_sessions")

                for session in sessions:
                    session_id = str(session["id"])
                    connection.execute(
                        """INSERT INTO chat_sessions(id, title, updated_at, dataset)
                           VALUES (?, ?, ?, ?)
                           ON CONFLICT(id) DO UPDATE SET
                             title=excluded.title,
                             updated_at=excluded.updated_at,
                             dataset=excluded.dataset""",
                        (
                            session_id,
                            str(session.get("title") or "新会话"),
                            int(session.get("updatedAt") or 0),
                            str(session.get("dataset") or ""),
                        ),
                    )
                    connection.execute("DELETE FROM chat_messages WHERE session_id=?", (session_id,))
                    for position, message in enumerate(session.get("messages", [])):
                        message_id = str(message.get("id") or f"{session_id}:{position}")
                        connection.execute(
                            """INSERT INTO chat_messages
                               (id, session_id, position, role, content, created_at, payload)
                               VALUES (?, ?, ?, ?, ?, ?, ?)""",
                            (
                                message_id,
                                session_id,
                                position,
                                str(message.get("role") or "assistant"),
                                str(message.get("content") or ""),
                                int(message.get("createdAt") or 0),
                                json.dumps(message, ensure_ascii=False, separators=(",", ":")),
                            ),
                        )

                if active_id and active_id in {str(session["id"]) for session in sessions}:
                    connection.execute(
                        """INSERT INTO session_preferences(key, value) VALUES ('active_session_id', ?)
                           ON CONFLICT(key) DO UPDATE SET value=excluded.value""",
                        (str(active_id),),
                    )
                else:
                    connection.execute("DELETE FROM session_preferences WHERE key='active_session_id'")
                connection.commit()
            except Exception:
                connection.rollback()
                raise


session_store = SessionStore()

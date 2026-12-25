"""Database layer: PostgreSQL when DATABASE_URL is set, otherwise a local SQLite file.

All SQL in the app uses '?' placeholders; they are translated for PostgreSQL.
Money is stored as integer paise so totals never drift.
"""
import os
import sqlite3
from contextlib import contextmanager

DATABASE_URL = (os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or "").strip()
IS_PG = DATABASE_URL.startswith(("postgres://", "postgresql://"))
SQLITE_PATH = os.environ.get("FINVAULT_DB", "finvault.db")

if IS_PG:
    import psycopg2
    import psycopg2.extras

SCHEMA = [
    """CREATE TABLE IF NOT EXISTS fv_users (
        id {pk}, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL,
        opening_balance BIGINT NOT NULL DEFAULT 0, opening_savings BIGINT NOT NULL DEFAULT 0,
        default_target BIGINT NOT NULL DEFAULT 0, created_at TEXT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS fv_sessions (
        token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES fv_users(id) ON DELETE CASCADE,
        expires_at BIGINT NOT NULL)""",
    """CREATE TABLE IF NOT EXISTS fv_goals (
        id {pk}, user_id INTEGER NOT NULL REFERENCES fv_users(id) ON DELETE CASCADE,
        name TEXT NOT NULL, target BIGINT NOT NULL, starting BIGINT NOT NULL DEFAULT 0,
        target_date TEXT, archived INTEGER NOT NULL DEFAULT 0)""",
    """CREATE TABLE IF NOT EXISTS fv_transactions (
        id {pk}, user_id INTEGER NOT NULL REFERENCES fv_users(id) ON DELETE CASCADE,
        type TEXT NOT NULL, amount BIGINT NOT NULL, category TEXT NOT NULL, date TEXT NOT NULL,
        description TEXT NOT NULL, method TEXT NOT NULL DEFAULT '',
        goal_id INTEGER REFERENCES fv_goals(id) ON DELETE SET NULL,
        client_key TEXT, created_at TEXT NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS fv_tx_user_date ON fv_transactions (user_id, date)",
    "CREATE UNIQUE INDEX IF NOT EXISTS fv_tx_client_key ON fv_transactions (user_id, client_key)",
    """CREATE TABLE IF NOT EXISTS fv_categories (
        id {pk}, user_id INTEGER NOT NULL REFERENCES fv_users(id) ON DELETE CASCADE,
        type TEXT NOT NULL, name TEXT NOT NULL, UNIQUE (user_id, type, name))""",
    """CREATE TABLE IF NOT EXISTS fv_budgets (
        user_id INTEGER NOT NULL REFERENCES fv_users(id) ON DELETE CASCADE,
        category TEXT NOT NULL, amount BIGINT NOT NULL, PRIMARY KEY (user_id, category))""",
    """CREATE TABLE IF NOT EXISTS fv_targets (
        user_id INTEGER NOT NULL REFERENCES fv_users(id) ON DELETE CASCADE,
        month TEXT NOT NULL, amount BIGINT NOT NULL, PRIMARY KEY (user_id, month))""",
    "CREATE TABLE IF NOT EXISTS fv_login_failures (email TEXT NOT NULL, at BIGINT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS fv_login_failures_email ON fv_login_failures (email, at)",
]


class Conn:
    def __init__(self, raw):
        self.raw = raw

    def execute(self, sql, params=()):
        if IS_PG:
            cur = self.raw.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            cur.execute(sql.replace("?", "%s"), params)
            return cur
        return self.raw.execute(sql, params)

    def all(self, sql, params=()):
        return [dict(r) for r in self.execute(sql, params).fetchall()]

    def one(self, sql, params=()):
        rows = self.all(sql, params)
        return rows[0] if rows else None

    def lock_user(self, user_id):
        """Serialise balance-checked writes for one user."""
        if IS_PG:
            self.execute("SELECT id FROM fv_users WHERE id = ? FOR UPDATE", (user_id,))
        else:
            self.execute("UPDATE fv_users SET id = id WHERE id = ?", (user_id,))


@contextmanager
def connect():
    """One transaction: commits on success, rolls back on any error."""
    if IS_PG:
        raw = psycopg2.connect(DATABASE_URL)
    else:
        raw = sqlite3.connect(SQLITE_PATH, timeout=15)
        raw.row_factory = sqlite3.Row
        raw.execute("PRAGMA foreign_keys = ON")
    try:
        yield Conn(raw)
        raw.commit()
    except Exception:
        raw.rollback()
        raise
    finally:
        raw.close()


def init_db():
    pk = "SERIAL PRIMARY KEY" if IS_PG else "INTEGER PRIMARY KEY AUTOINCREMENT"
    with connect() as c:
        if IS_PG:  # several server instances can start at once; create tables one at a time
            c.execute("SELECT pg_advisory_xact_lock(815043)")
        for stmt in SCHEMA:
            c.execute(stmt.replace("{pk}", pk))

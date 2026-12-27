"""本地单线变更记录。每个操作独占连接，所有数据只落在 data/。"""

import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from typing import Literal

DATA_DIR = Path(__file__).resolve().parents[2] / "data"
MAX_VERSION = 2**53 - 1
Operation = Literal["put", "delete"]


@dataclass(frozen=True)
class Change:
    version: int
    key: str
    operation: Operation
    timestamp: str


@dataclass(frozen=True)
class Entry(Change):
    value: str


@dataclass(frozen=True)
class Snapshot:
    version: int
    items: list[Entry]
    changes: list[Change]


class MissingKey(Exception):
    pass


class MissingVersion(Exception):
    pass


class StaleVersion(Exception):
    pass


class StorageError(Exception):
    pass


def _latest(db: sqlite3.Connection, key: str) -> Entry:
    row = db.execute(
        "SELECT * FROM changes WHERE key = ? ORDER BY version DESC LIMIT 1", (key,)
    ).fetchone()
    if row is None or row["operation"] == "delete":
        raise MissingKey
    return Entry(**row)


def _append(
    db: sqlite3.Connection, key: str, value: str, operation: Operation
) -> Entry:
    timestamp = datetime.now(UTC).isoformat()
    cursor = db.execute(
        "INSERT INTO changes(key, operation, timestamp, value) VALUES (?, ?, ?, ?)",
        (key, operation, timestamp, value),
    )
    version = cursor.lastrowid
    if version is None or version > MAX_VERSION:
        raise StorageError
    return Entry(version, key, operation, timestamp, value)


_init_lock = Lock()


def _database() -> Path:
    # 首次连接会短暂创建零字节文件，单进程内串行完成初始化。
    path = DATA_DIR / "store.sqlite3"
    with _init_lock:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        try:
            size = path.stat().st_size
        except FileNotFoundError:
            with closing(sqlite3.connect(path)) as db:
                db.execute("PRAGMA synchronous = FULL")
                db.executescript("""
                    BEGIN IMMEDIATE;
                    CREATE TABLE changes (
                        version INTEGER PRIMARY KEY AUTOINCREMENT,
                        key TEXT NOT NULL,
                        operation TEXT NOT NULL CHECK (operation IN ('put', 'delete')),
                        timestamp TEXT NOT NULL,
                        value TEXT NOT NULL
                    );
                    CREATE INDEX by_key ON changes(key, version);
                    COMMIT;
                """)
        else:
            if size == 0:
                raise StorageError
    return path


class Store:
    @contextmanager
    def _transaction(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        try:
            # 已有库不执行建表语句。只允许打开已有文件，避免检查后文件消失又被重建。
            uri = _database().as_uri() + "?mode=rw"
            with closing(sqlite3.connect(uri, uri=True)) as db:
                db.row_factory = sqlite3.Row
                db.execute("PRAGMA synchronous = FULL")
                with db:
                    db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                    yield db
        except (sqlite3.Error, OSError) as exc:
            raise StorageError from exc

    def put(self, key: str, value: str) -> Entry:
        with self._transaction(write=True) as db:
            return _append(db, key, value, "put")

    def get(self, key: str) -> Entry:
        with self._transaction() as db:
            return _latest(db, key)

    def delete(self, key: str) -> Entry:
        with self._transaction(write=True) as db:
            return _append(db, key, _latest(db, key).value, "delete")

    def history(self, key: str) -> list[Entry]:
        with self._transaction() as db:
            rows = db.execute(
                "SELECT * FROM changes WHERE key = ? ORDER BY version", (key,)
            )
            return [Entry(**row) for row in rows]

    def snapshot(self) -> Snapshot:
        with self._transaction() as db:
            items = db.execute("""
                SELECT * FROM changes WHERE operation = 'put' AND version IN
                    (SELECT MAX(version) FROM changes GROUP BY key)
                ORDER BY version DESC
            """)
            live = [Entry(**row) for row in items]
            rows = db.execute(
                "SELECT version, key, operation, timestamp FROM changes ORDER BY version DESC"
            )
            changes = [Change(**row) for row in rows]
            return Snapshot(changes[0].version if changes else 0, live, changes)

    def rollback(self, version: int, expected_version: int | None) -> None:
        with self._transaction(write=True) as db:
            head = db.execute(
                "SELECT COALESCE(MAX(version), 0) FROM changes"
            ).fetchone()[0]
            if expected_version is not None and head != expected_version:
                raise StaleVersion
            if (
                version != 0
                and not db.execute(
                    "SELECT 1 FROM changes WHERE version = ?", (version,)
                ).fetchone()
            ):
                raise MissingVersion
            # 保留 sqlite_sequence，废弃版本号永不指向另一条变更。
            db.execute("DELETE FROM changes WHERE version > ?", (version,))

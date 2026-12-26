"""SQLite ownership for caption metadata. Video masters stay in data/drafts/<id>/."""

import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from flask import abort

DB: Path | None = None


@contextmanager
def connection(write=False):
    db = sqlite3.connect(DB.resolve().as_uri() + "?mode=rw", uri=True)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    try:
        with db:
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db
    finally:
        db.close()


def episode_exists(key):
    with connection() as db:
        return (
            db.execute("SELECT 1 FROM episodes WHERE id=?", (key,)).fetchone()
            is not None
        )


def exists(key):
    with connection() as db:
        return (
            db.execute("SELECT 1 FROM drafts WHERE id=?", (key,)).fetchone() is not None
        )


def recent():
    with connection() as db:
        return [
            dict(r)
            for r in db.execute("""
          SELECT d.id,d.name,d.updated,d.duration,
          (SELECT COUNT(*) FROM cues WHERE draft=d.id AND original=0) AS count
          FROM drafts d ORDER BY updated DESC""")
        ]


def load(key):
    with connection() as db:
        row = db.execute("SELECT * FROM drafts WHERE id=?", (key,)).fetchone()
        if row is None:
            abort(404)
        doc = dict(row)
        doc["style"] = json.loads(doc["style"])
        doc.update(cues=[], original=[])
        for c in db.execute(
            "SELECT * FROM cues WHERE draft=? ORDER BY position", (key,)
        ):
            doc["original" if c["original"] else "cues"].append(
                {
                    "text": c["text"],
                    "start": c["start"],
                    "end": c["end"],
                    "keys": json.loads(c["keywords"]),
                }
            )
        return doc


def store(doc):
    key = doc["id"]
    with connection(True) as db:
        if doc["rev"] == 1:
            db.execute(
                "INSERT INTO drafts VALUES(?,?,?,?,?,?)",
                (
                    key,
                    doc["name"],
                    doc["rev"],
                    doc["updated"],
                    doc["duration"],
                    json.dumps(doc["style"]),
                ),
            )
        else:
            update = db.execute(
                "UPDATE drafts SET style=?,updated=?,rev=? WHERE id=? AND rev=?",
                (
                    json.dumps(doc["style"]),
                    doc["updated"],
                    doc["rev"],
                    key,
                    doc["rev"] - 1,
                ),
            )
            if not update.rowcount:
                abort(409)
            db.execute("DELETE FROM cues WHERE draft=? AND original=0", (key,))
        for orig, kind in enumerate(("cues", "original")):
            if orig and doc["rev"] > 1:
                continue
            db.executemany(
                "INSERT INTO cues VALUES(?,?,?,?,?,?,?)",
                (
                    (
                        key,
                        i,
                        orig,
                        c["start"],
                        c["end"],
                        c["text"],
                        json.dumps(c["keys"]),
                    )
                    for i, c in enumerate(doc[kind])
                ),
            )

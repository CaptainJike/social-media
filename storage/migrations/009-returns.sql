-- A linked Concat file has exactly one destination within this account.
CREATE TABLE concat_routes (
 kind TEXT NOT NULL DEFAULT 'concat' CHECK(kind='concat'),
 path TEXT PRIMARY KEY,
 episode TEXT NOT NULL REFERENCES episodes(id),
 FOREIGN KEY (kind,path) REFERENCES connections(kind,path) ON DELETE CASCADE
) STRICT;
-- File bytes are immutable, shared by digest only inside one account.
CREATE TABLE return_versions (
 id TEXT PRIMARY KEY, episode TEXT NOT NULL REFERENCES episodes(id),
 number INTEGER NOT NULL, title TEXT NOT NULL, updated REAL NOT NULL,
 kind TEXT NOT NULL, project TEXT, output TEXT, revision INTEGER,
 video TEXT NOT NULL, subtitles TEXT NOT NULL, cover TEXT NOT NULL,
 info TEXT NOT NULL CHECK(json_valid(info)),
 UNIQUE(episode,number), UNIQUE(episode,video,subtitles,cover)
) STRICT;
-- Path fingerprints are checkpoints, never trusted file paths.
CREATE TABLE return_receipts (
 source TEXT PRIMARY KEY, stamp TEXT NOT NULL,
 version TEXT NOT NULL REFERENCES return_versions(id), kind TEXT NOT NULL, output TEXT
) STRICT;

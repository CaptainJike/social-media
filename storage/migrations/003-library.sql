CREATE TABLE assets(id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, type TEXT NOT NULL, path TEXT NOT NULL UNIQUE, digest TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
CREATE TABLE connections(kind TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(kind,path)) STRICT;
CREATE UNIQUE INDEX one_library ON connections(kind) WHERE kind='opentv';

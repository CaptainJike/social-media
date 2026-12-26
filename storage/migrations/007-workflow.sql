-- Keep existing account data and version manifests intact.
CREATE TABLE preferences (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 settings TEXT NOT NULL CHECK(json_valid(settings)),
 revision INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO preferences(singleton,settings) VALUES (1,'{}');
CREATE TABLE version_owners (
 version TEXT PRIMARY KEY, episode TEXT NOT NULL REFERENCES episodes(id)
) STRICT;
ALTER TABLE metrics ADD COLUMN platform TEXT;
ALTER TABLE metrics ADD COLUMN startTotal INTEGER;
ALTER TABLE metrics ADD COLUMN endTotal INTEGER;
ALTER TABLE metrics ADD COLUMN startAt TEXT;
ALTER TABLE metrics ADD COLUMN endAt TEXT;

CREATE TABLE profile (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), platform TEXT NOT NULL, audience TEXT NOT NULL, style TEXT NOT NULL, revision INTEGER NOT NULL
) STRICT;
INSERT INTO profile VALUES(1,'','','',0);

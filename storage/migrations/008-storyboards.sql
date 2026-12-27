-- Shot order is also the script order. A source is a media ID, never a filesystem path.
CREATE TABLE storyboards (
 episode TEXT PRIMARY KEY REFERENCES episodes(id),
 revision INTEGER NOT NULL, ratio TEXT NOT NULL, script TEXT NOT NULL
) STRICT;
CREATE TABLE storyboard_shots (
 episode TEXT NOT NULL REFERENCES storyboards(episode), position INTEGER NOT NULL,
 line TEXT NOT NULL, visual TEXT NOT NULL, asset TEXT NOT NULL,
 offsetFrames INTEGER NOT NULL CHECK(offsetFrames>=0), frames INTEGER NOT NULL CHECK(frames>=6),
 PRIMARY KEY(episode,position)
) STRICT;
CREATE TABLE edit_outputs (
 id TEXT PRIMARY KEY, episode TEXT NOT NULL REFERENCES storyboards(episode),
 revision INTEGER NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL,
 version TEXT NOT NULL, created INTEGER NOT NULL
) STRICT;

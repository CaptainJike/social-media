-- Legacy envelopes are immutable evidence. They cannot be dispatched or billed.
CREATE TABLE origin_profile(singleton INTEGER PRIMARY KEY CHECK(singleton=1),preset TEXT,preferences TEXT CHECK(json_valid(preferences)),source_version INTEGER,source_digest TEXT) STRICT;
CREATE TABLE prior_amounts(source TEXT,id TEXT,amount INTEGER,currency TEXT,unit TEXT NOT NULL,state TEXT NOT NULL,external_id TEXT,PRIMARY KEY(source,id)) STRICT;
CREATE TABLE prior_media(id TEXT PRIMARY KEY REFERENCES assets,reason TEXT NOT NULL) STRICT;

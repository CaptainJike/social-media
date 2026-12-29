CREATE TABLE space_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),id TEXT UNIQUE NOT NULL) STRICT;
CREATE TABLE audit_events(seq INTEGER PRIMARY KEY,actor TEXT NOT NULL,operation TEXT NOT NULL,target TEXT NOT NULL,request TEXT NOT NULL,at INTEGER NOT NULL) STRICT;
CREATE TABLE change_log(seq INTEGER PRIMARY KEY REFERENCES audit_events,kind TEXT NOT NULL,delta TEXT NOT NULL CHECK(json_valid(delta))) STRICT;
CREATE TABLE requests(actor TEXT,operation TEXT,target TEXT,request_key TEXT,body_digest TEXT NOT NULL,result TEXT NOT NULL CHECK(json_valid(result)), PRIMARY KEY(actor,operation,target,request_key)) STRICT;
CREATE TABLE files(asset TEXT PRIMARY KEY REFERENCES assets,digest TEXT NOT NULL,original TEXT NOT NULL,preview TEXT NOT NULL,media_type TEXT NOT NULL,allowed INTEGER NOT NULL CHECK(allowed IN(0,1))) STRICT;
CREATE TABLE owners(episode TEXT PRIMARY KEY REFERENCES episodes,actor TEXT NOT NULL) STRICT;

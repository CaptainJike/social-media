-- Historical approvals and observations stay unbound until explicitly identified.
CREATE TABLE publications (
  id TEXT PRIMARY KEY, episode TEXT NOT NULL REFERENCES episodes(id),
  version TEXT NOT NULL, approval TEXT NOT NULL REFERENCES reviews(id),
  platform TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('计划中','待核对','已发布','仅归档','取消')),
  copy TEXT NOT NULL, cover TEXT NOT NULL, planned INTEGER, published INTEGER,
  url TEXT, updated INTEGER NOT NULL,
  CHECK((phase='已发布')=(published IS NOT NULL AND url IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX one_receipt ON publications(url) WHERE url IS NOT NULL;
CREATE TABLE watches (
  id TEXT PRIMARY KEY, publication TEXT NOT NULL REFERENCES publications(id),
  window TEXT NOT NULL, due INTEGER NOT NULL, deferred INTEGER,
  skipped INTEGER NOT NULL DEFAULT 0 CHECK(skipped IN (0,1)),
  metric TEXT UNIQUE REFERENCES metrics(id), captured INTEGER,
  UNIQUE(publication,window)
) STRICT;
CREATE TABLE briefs (
  episode TEXT PRIMARY KEY REFERENCES episodes(id),
  body TEXT NOT NULL
) STRICT;

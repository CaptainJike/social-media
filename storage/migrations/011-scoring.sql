-- V2 topic score snapshots, scoped per account via studio.sqlite.
-- Linked to topics(id) so post-publish metrics can calibrate scoring weights per account.
CREATE TABLE topic_scores (
  id TEXT PRIMARY KEY,
  topic TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  created TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT 'v2' CHECK(version IN ('v2')),
  demand REAL NOT NULL CHECK(demand BETWEEN 0 AND 100),
  fit REAL NOT NULL CHECK(fit BETWEEN 0 AND 100),
  emotion REAL NOT NULL CHECK(emotion BETWEEN 0 AND 100),
  value REAL NOT NULL CHECK(value BETWEEN 0 AND 100),
  differentiation REAL NOT NULL CHECK(differentiation BETWEEN 0 AND 100),
  growth REAL NOT NULL CHECK(growth BETWEEN 0 AND 100),
  timeliness REAL NOT NULL CHECK(timeliness BETWEEN 0 AND 100),
  interaction REAL NOT NULL CHECK(interaction BETWEEN 0 AND 100),
  total REAL NOT NULL CHECK(total BETWEEN 0 AND 100),
  grade TEXT NOT NULL CHECK(grade IN ('S','A','B','C','D')),
  evidence_grade TEXT CHECK(evidence_grade IN ('A','B','C') OR evidence_grade IS NULL),
  needs_quota INTEGER CHECK(needs_quota IN (0,1) OR needs_quota IS NULL),
  eligible INTEGER NOT NULL CHECK(eligible IN (0,1)),
  flags TEXT NOT NULL CHECK(json_valid(flags)),
  note TEXT
) STRICT;
CREATE INDEX topic_scores_topic_created ON topic_scores(topic, created DESC);

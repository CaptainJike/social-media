-- Latest saved revision selects the active profile for each task. Credentials stay in memory.
CREATE TABLE IF NOT EXISTS model_profiles (
  purpose TEXT NOT NULL CHECK(purpose IN ('agent','knowledge')),
  provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL,
  protocol TEXT NOT NULL, base_url TEXT NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY(purpose, provider), UNIQUE(purpose, revision)
) STRICT;
INSERT OR IGNORE INTO model_profiles(purpose,provider,model,effort,protocol,base_url,revision)
  SELECT 'knowledge',provider,model,effort,CASE provider WHEN 'local' THEN 'local' ELSE 'responses' END,'',revision
  FROM analysis_preferences;

-- Preserve the inputs to each assessment. Unknown historical evidence stays unknown.
ALTER TABLE topic_scores ADD COLUMN source_url TEXT;
ALTER TABLE topic_scores ADD COLUMN collected TEXT;
ALTER TABLE topic_scores ADD COLUMN format TEXT;
ALTER TABLE topic_scores ADD COLUMN material_ready INTEGER NOT NULL DEFAULT 0 CHECK(material_ready IN (0,1));
ALTER TABLE topic_scores ADD COLUMN quota_approved INTEGER NOT NULL DEFAULT 0 CHECK(quota_approved IN (0,1));
ALTER TABLE topic_scores ADD COLUMN banned INTEGER NOT NULL DEFAULT 0 CHECK(banned IN (0,1));
UPDATE topic_scores SET format='A' WHERE EXISTS (
  SELECT 1 FROM json_each(topic_scores.flags) WHERE value='素材待核实'
);

-- Keep the exact research row even if the editable production asset changes.
ALTER TABLE topics ADD COLUMN researchAsset TEXT REFERENCES assets(id);
ALTER TABLE topics ADD COLUMN researchPosition INTEGER;

-- Only the snapshot available when production started may be used for calibration.
ALTER TABLE episodes ADD COLUMN scoreId TEXT REFERENCES topic_scores(id);
UPDATE episodes SET scoreId=(
  SELECT id FROM topic_scores
  WHERE topic=episodes.topic AND julianday(created) <= julianday(episodes.created)
  ORDER BY julianday(created) DESC, rowid DESC LIMIT 1
) WHERE topic IS NOT NULL;

-- Preserve all in-flight mutations while extending the operation constraint.
CREATE TABLE orna_paddle_live_mutations_v2 (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL UNIQUE,
  operation TEXT NOT NULL CHECK(operation IN ('cancel','change','resume')),
  target_plan TEXT CHECK(target_plan IN ('plus','pro')),
  source_version INTEGER,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO orna_paddle_live_mutations_v2(user_id,attempt_id,operation,target_plan,source_version,created_at)
SELECT user_id,attempt_id,operation,target_plan,source_version,created_at FROM orna_paddle_live_mutations;
DROP TABLE orna_paddle_live_mutations;
ALTER TABLE orna_paddle_live_mutations_v2 RENAME TO orna_paddle_live_mutations;

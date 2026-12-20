-- Day 5 (SPEC §10 stages 4-5, findings API, decisions). Additive only; 0001 and 0002 are never edited.
--
-- clusters.finding_key   stable identity of a friction cluster across synthesis runs:
--                        'zone:<zone_id>' or 'hotspot:<x>,<y>' (centroid where it first appeared;
--                        later runs reuse the key within DBSCAN_EPS_PX). Decisions hang off this.
--
-- findings               one row per written-up cluster per synthesis run (job_id). A run's rows
--                        become visible when the run finishes; the same batch deletes the
--                        previous run's rows. Cluster stats are copied onto the row because the
--                        next run replaces the clusters table before its write-ups are done.
--   finding_key          copied from the cluster
--   rank                 0-based impact order within the run
--   model                the model last called for this finding (also when the template was used)
--   prompt_version       the prompt sent, e.g. 'writeup.v1'
--   used_template        1 when validation failed twice (or the fallback model was gone) and the
--                        stats template text was stored instead of the model's
--   llm_calls            LLM calls made for this finding (0-2)
--   dropped_citations    JSON ids the model cited that are not in the cluster's evidence
--   rejected_reasons     JSON validation failures that led to a retry or the template
--
-- finding_decisions      the designer's decision per (playtest, finding_key), so it survives
--                        re-runs. 'accepted' | 'rejected' | 'by_design' (the unused 0001
--                        `decisions` table keyed by finding_id is left in place).
--   finding_id           the finding shown when the decision was made
--   testers_affected     its testers_affected then; GET marks the decision stale when the
--                        current finding's count differs

ALTER TABLE clusters ADD COLUMN finding_key TEXT;
ALTER TABLE clusters ADD COLUMN rank INTEGER;          -- 0-based impact order within the run

ALTER TABLE findings ADD COLUMN job_id TEXT;
ALTER TABLE findings ADD COLUMN finding_key TEXT;
ALTER TABLE findings ADD COLUMN rank INTEGER;
ALTER TABLE findings ADD COLUMN prompt_version TEXT;
ALTER TABLE findings ADD COLUMN used_template INTEGER NOT NULL DEFAULT 0;
ALTER TABLE findings ADD COLUMN llm_calls INTEGER NOT NULL DEFAULT 0;
ALTER TABLE findings ADD COLUMN neurons REAL NOT NULL DEFAULT 0;
ALTER TABLE findings ADD COLUMN dropped_citations TEXT;
ALTER TABLE findings ADD COLUMN rejected_reasons TEXT;
ALTER TABLE findings ADD COLUMN kind TEXT;
ALTER TABLE findings ADD COLUMN zone_id TEXT;
ALTER TABLE findings ADD COLUMN scene_node TEXT;
ALTER TABLE findings ADD COLUMN cx REAL;
ALTER TABLE findings ADD COLUMN cy REAL;
ALTER TABLE findings ADD COLUMN testers_affected INTEGER;
ALTER TABLE findings ADD COLUMN sessions_total INTEGER;
ALTER TABLE findings ADD COLUMN seconds_lost REAL;
ALTER TABLE findings ADD COLUMN impact REAL;
ALTER TABLE findings ADD COLUMN signals TEXT;
CREATE INDEX findings_playtest_job ON findings(playtest_id, job_id);
CREATE UNIQUE INDEX findings_job_cluster ON findings(job_id, cluster_id);

CREATE TABLE finding_decisions (
  playtest_id TEXT NOT NULL,
  finding_key TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'rejected', 'by_design')),
  note TEXT,
  decided_at INTEGER NOT NULL,         -- Unix ms
  finding_id TEXT,
  testers_affected INTEGER,
  PRIMARY KEY (playtest_id, finding_key)
);

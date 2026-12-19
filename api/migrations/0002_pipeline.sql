-- Day 4 pipeline (SPEC §10 stages 1-3). Additive only; 0001 is never edited.
--   utterances.chunk / model      which audio chunk and transcription model produced the line
--   utterances.friction_event_id  stage 2: nearest friction event within ±ALIGN_WINDOW_S (NULL if none)
--   utterances.zone_id            stage 2: zone the player was in at t_start (NULL if unzoned)
--   clusters.impact / signals     testers_affected × seconds_lost, and per-kind signal counts (JSON)
--   jobs.cursor                   per-session job: index of the next audio chunk to transcribe,
--                                 so a job split across invocations (or paused for budget) resumes
--   jobs_synthesis_active         at most one unfinished synthesis job per playtest

ALTER TABLE utterances ADD COLUMN chunk INTEGER;
ALTER TABLE utterances ADD COLUMN model TEXT;
ALTER TABLE utterances ADD COLUMN friction_event_id TEXT;
ALTER TABLE utterances ADD COLUMN zone_id TEXT;
CREATE INDEX utt_audio_key ON utterances(audio_key);

ALTER TABLE clusters ADD COLUMN impact REAL;
ALTER TABLE clusters ADD COLUMN signals TEXT;
ALTER TABLE clusters ADD COLUMN created_at INTEGER;

ALTER TABLE jobs ADD COLUMN cursor INTEGER DEFAULT 0;
CREATE UNIQUE INDEX jobs_synthesis_active ON jobs(ref_id)
  WHERE kind = 'synthesis' AND status IN ('pending', 'running', 'waiting_budget');

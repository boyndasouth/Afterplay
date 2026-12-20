/**
 * The pipeline strip (SPEC §11): one cell per stage, from session job and synthesis job status.
 * A budget pause is a normal state, not an error (SPEC §13 rule 5). Pure.
 */
import type { DashboardSession, FindingsResponse } from '@afterplay/shared';
import { plural } from './format.ts';

export type StageState = 'done' | 'running' | 'pending' | 'waiting' | 'failed' | 'idle';
export type Stage = { key: string; label: string; state: StageState; detail: string };

const SESSION_STAGES = ['transcribe', 'align'] as const;

/**
 * "Waiting for tomorrow's AI budget (resets 6 PM Central)". The allowance resets at 00:00 UTC; the
 * Central hour is computed, so it reads 7 PM during daylight saving time.
 */
export function budgetMessage(nextRunAt: number | null, now: number = Date.now()): string {
  const d = new Date(now);
  const reset = nextRunAt ?? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  const hour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric' }).format(reset);
  return `Waiting for tomorrow's AI budget (resets ${hour.replace(/\s+/g, ' ')} Central)`;
}

function jobState(status: string): StageState {
  switch (status) {
    case 'pending':
      return 'pending';
    case 'running':
      return 'running';
    case 'waiting_budget':
      return 'waiting';
    case 'failed':
      return 'failed';
    default:
      return 'done';
  }
}

function sessionStage(key: (typeof SESSION_STAGES)[number], label: string, sessions: DashboardSession[], now: number): Stage {
  const idx = SESSION_STAGES.indexOf(key);
  const jobs = sessions.map((s) => s.job);
  const past = jobs.filter((j) => j && (j.status === 'done' || j.stage === 'done' || SESSION_STAGES.indexOf(j.stage as never) > idx)).length;
  const here = jobs.filter((j) => j && j.stage === key && j.status !== 'done');
  const total = sessions.length;
  const failed = here.filter((j) => j?.status === 'failed').length;
  const waiting = here.find((j) => j?.status === 'waiting_budget');
  if (total === 0) return { key, label, state: 'idle', detail: 'No sessions yet' };
  if (waiting) return { key, label, state: 'waiting', detail: budgetMessage(waiting.nextRunAt, now) };
  if (failed > 0) return { key, label, state: 'failed', detail: `${failed} ${plural(failed, 'session', 'sessions')} failed` };
  if (here.length > 0) {
    const running = here.some((j) => j?.status === 'running');
    return { key, label, state: running ? 'running' : 'pending', detail: `${past} of ${total} done` };
  }
  if (past === total) return { key, label, state: 'done', detail: `${total} of ${total} done` };
  return { key, label, state: 'idle', detail: `${past} of ${total} done` };
}

export function pipelineStrip(
  sessions: DashboardSession[],
  findings: FindingsResponse,
  now: number = Date.now(),
): { stages: Stage[]; note: string | null } {
  const live = sessions.filter((s) => s.status === 'live').length;
  const play: Stage =
    sessions.length === 0
      ? { key: 'play', label: 'Play', state: 'idle', detail: 'No sessions yet' }
      : live > 0
        ? { key: 'play', label: 'Play', state: 'running', detail: `${live} playing, ${sessions.length - live} ended` }
        : { key: 'play', label: 'Play', state: 'done', detail: `${sessions.length} ${plural(sessions.length, 'session', 'sessions')} ended` };

  const syn = findings.synthesis;
  let cluster: Stage = { key: 'cluster', label: 'Cluster', state: 'idle', detail: 'Not run yet' };
  let writeup: Stage = { key: 'writeup', label: 'Write-up + validate', state: 'idle', detail: 'Not run yet' };
  if (syn) {
    const state = jobState(syn.status);
    const detail =
      state === 'waiting' ? budgetMessage(syn.nextRunAt, now) : state === 'failed' ? 'Failed; see the job row' : state === 'pending' ? 'Queued' : 'Running';
    if (syn.stage === 'cluster') {
      cluster = { ...cluster, state, detail };
      writeup = { ...writeup, state: 'idle', detail: 'After clustering' };
    } else if (syn.stage === 'writeup' && state !== 'done') {
      cluster = { ...cluster, state: 'done', detail: 'Done' };
      writeup = { ...writeup, state, detail };
    } else {
      const n = findings.findings.length;
      cluster = { ...cluster, state: 'done', detail: 'Done' };
      writeup = { ...writeup, state: 'done', detail: `${n} ${plural(n, 'finding', 'findings')}` };
    }
  }

  const processed = sessions.filter((s) => s.status === 'processed').length;
  const covered = findings.findings[0]?.cluster.sessionsTotal ?? null;
  const missing = covered === null ? 0 : processed - covered;
  const note =
    missing > 0 && syn?.status === 'done'
      ? `${missing} processed ${plural(missing, 'session is', 'sessions are')} not in these findings yet.`
      : null;

  return {
    stages: [play, sessionStage('transcribe', 'Transcribe', sessions, now), sessionStage('align', 'Align', sessions, now), cluster, writeup],
    note,
  };
}

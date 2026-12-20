/**
 * Day 5: stage 4 (write-up), stage 5 (validation), stable finding keys, the synthesis job's
 * write-up cursor and swap, and the findings / decision API. All on the fake AI binding, through
 * the real Workers AI provider code; the real 70B reply is replayed from a fixture.
 */
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DecisionResponse, FindingDraft, FindingsResponse, SynthesizeResponse } from '@afterplay/shared';
import { BudgetExceededError, ModelUnavailableError, nextUtcMidnight, recordUsage, utcDay, workersAIProvider } from '../src/ai';
import { DBSCAN_EPS_PX, LLM_FALLBACK_MODEL, LLM_MODEL } from '../src/config';
import type { WriteupEvidence } from '../src/pipeline/evidence';
import { assignFindingKeys, hotspotAnchor } from '../src/pipeline/finding-keys';
import { PROMPT_VERSION } from '../src/pipeline/prompts/writeup.v2';
import { templateFinding, templateSeverity } from '../src/pipeline/templates';
import { numbersIn, validateDraft, type ValidationResult } from '../src/pipeline/validate';
import { writeUpCluster } from '../src/pipeline/writeup';
import { processJob } from '../src/queue/consumer';
import type { JobDeps } from '../src/queue/jobs';
import { WRITEUP_FIXTURE, WRITEUP_V1_FIXTURE, echoWriter, fakeAiBinding, llmReply, realWriteupReply } from './fake-ai';
import { api, createPlaytest, postJson } from './helpers';
import { seedEmberHollow } from './seed';

const SENT = { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } } as QueueSendResponse;
let logs: string[];
let send: MockInstance<Queue['send']>;

beforeEach(() => {
  send = vi.spyOn(env.QUEUE, 'send').mockResolvedValue(SENT);
  vi.spyOn(env.QUEUE, 'sendBatch').mockResolvedValue(SENT);
  logs = [];
  for (const level of ['info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Noon UTC on a day of its own, so each test starts with an empty ai_usage. */
let dayCounter = 0;
const freshDay = () => Date.UTC(2027, 0, 1 + dayCounter++, 12);

const EV: WriteupEvidence = WRITEUP_FIXTURE.evidence;
const REAL = JSON.parse(WRITEUP_FIXTURE.text) as FindingDraft;
const withChanges = (changes: Partial<FindingDraft>) => JSON.stringify({ ...REAL, ...changes });

/** Rejection reasons ([] if the reply passed), so assertions never sit behind a condition. */
const reasonsOf = (r: ValidationResult): string[] => (r.ok ? [] : r.reasons);
const draftOf = (r: ValidationResult): FindingDraft => {
  if (!r.ok) throw new Error(`rejected: ${r.reasons.join('; ')}`);
  return r.draft;
};
const zone = (zoneId: string) => ({ kind: 'zone' as const, zoneId, cx: 1, cy: 1 });
const hot = (cx: number, cy: number) => ({ kind: 'hotspot' as const, zoneId: null, cx, cy });

// --- Stage 5 ------------------------------------------------------------------------------------

describe('stage 5: validate', () => {
  it('the fixture is a real writeup.v2 reply', () => {
    expect(WRITEUP_FIXTURE.prompt_version).toBe(PROMPT_VERSION);
  });

  it('accepts the real 70B reply as recorded, keeping both citations', () => {
    const result = validateDraft(WRITEUP_FIXTURE.text, EV);
    expect(result).toMatchObject({ ok: true, dropped: [] });
    expect(draftOf(result).citations).toEqual(REAL.citations);
  });

  it('rejects a reply that is not JSON, and one missing fields', () => {
    expect(validateDraft('Here is the finding: the bridge is hard.', EV)).toMatchObject({
      ok: false,
      reasons: ['reply is not a JSON object'],
    });
    const missing = validateDraft(JSON.stringify({ title: 'x' }), EV);
    expect(reasonsOf(missing).join(' ')).toMatch(/summary/);
  });

  it('tolerates a ```json fence around the object', () => {
    expect(validateDraft('```json\n' + WRITEUP_FIXTURE.text + '\n```', EV).ok).toBe(true);
  });

  it('drops a made-up citation and keeps the real ones; fails when none is real', () => {
    const fake = 'evt_01MA8F00000000000000000000';
    const result = validateDraft(withChanges({ citations: [...REAL.citations, fake] }), EV);
    expect(result).toMatchObject({ ok: true, dropped: [fake] });
    expect(draftOf(result).citations).not.toContain(fake);

    const onlyFake = validateDraft(withChanges({ citations: [fake, 'utt_01MA8F00000000000000000001'] }), EV);
    expect(onlyFake).toMatchObject({ ok: false, reasons: ['no citation is an id from the evidence'] });
  });

  it('rejects a number in the summary that is not a cluster stat', () => {
    const result = validateDraft(withChanges({ summary: 'One tester fell 12 times, losing 80 seconds.' }), EV);
    expect(reasonsOf(result)).toEqual(['summary states 12, which is not in the cluster stats']);
    expect(validateDraft(withChanges({ summary: 'One tester died ten times here.' }), EV).ok).toBe(true);
    expect(validateDraft(withChanges({ summary: 'One tester died eleven times here.' }), EV).ok).toBe(false);
  });

  it('reads tester labels and node names as labels, not counts', () => {
    expect(numbersIn('T2 fell 3 times in Level2/Zones/Bridge, losing 119.4 seconds (1,038 tokens).')).toEqual([3, 119.4, 1038]);
  });

  it('rejects output that contains code', () => {
    for (const possible_cause of [
      'Possibly `jump_velocity = -400.0` is too low.',
      'Possibly the jump height is too low:\n```gdscript\nvar jump_velocity := -520.0\n```',
      'Possibly func _physics_process(delta): is skipping input.',
      'Possibly player.gd reads input late.',
    ]) {
      const result = validateDraft(withChanges({ possible_cause }), EV);
      expect(reasonsOf(result)).toContain('possible_cause contains code');
    }
  });

  it('rejects telling the designer what to change or make, allows reporting what a tester said', () => {
    for (const [field, text] of [
      ['possible_cause', 'Possibly the gap is too wide. Consider adding a ledge before the bridge.'],
      ['possible_cause', 'Possibly the gap is too wide, so the designer should widen the platform.'],
      ['summary', 'One tester fell 10 times. Reduce the gap to fix it.'],
      ['ask_next', 'Would it help if the platform should be widened?'],
      ['possible_cause', 'It is recommended to slow the platform; possibly it is too fast.'],
    ] as const) {
      const result = validateDraft(withChanges({ [field]: text }), EV);
      expect(reasonsOf(result)).toContain(`${field} tells the designer what to change or make`);
    }
    const reported = validateDraft(
      withChanges({ possible_cause: 'Possibly the jump felt weak; T1 suggested reducing the spikes while playing.' }),
      EV,
    );
    expect(reported.ok).toBe(true);
  });

  it('rejects causes stated as fact, questions that are tasks, and gendered references', () => {
    const fact = validateDraft(withChanges({ possible_cause: 'The jump is too short for the gap.' }), EV);
    expect(reasonsOf(fact)).toContain('possible_cause is not phrased as a hypothesis');
    const task = validateDraft(withChanges({ ask_next: 'Watch where testers look before jumping.' }), EV);
    expect(task.ok).toBe(false);
    const gender = validateDraft(withChanges({ summary: 'One tester fell 10 times; she lost 80 seconds.' }), EV);
    expect(reasonsOf(gender)).toContain('summary refers to a tester by more than their label');
  });

  it('titles must name the zone and the friction, never a bare word', () => {
    for (const title of ['Frustration', 'Confusion on the level', 'Falls', 'Trouble on bridge']) {
      expect(reasonsOf(validateDraft(withChanges({ title }), EV)).some((r) => r.startsWith('title does not'))).toBe(true);
    }
    expect(reasonsOf(validateDraft(withChanges({ title: 'Frustration' }), EV))).toEqual([
      'title does not name the zone bridge',
      'title does not say what the friction was (deaths, falls, idling, quits, backtracking)',
    ]);
    for (const title of ['Repeated falls on bridge', '10 deaths on the Bridge', 'T1 kept dying at bridge']) {
      expect(validateDraft(withChanges({ title }), EV).ok).toBe(true);
    }
    // Zone ids match however they are spaced or cased.
    const start: WriteupEvidence = { ...EV, cluster: { ...EV.cluster, zone_id: 'start_area' } };
    expect(reasonsOf(validateDraft(withChanges({ title: 'Long idling in Start Area', summary: 'One tester lost 80 seconds.' }), start))).toEqual([]);
    const hotspot: WriteupEvidence = { ...EV, cluster: { ...EV.cluster, kind: 'hotspot', zone_id: null } };
    expect(validateDraft(withChanges({ title: 'Deaths at an unlabeled spot' }), hotspot).ok).toBe(true);
    expect(reasonsOf(validateDraft(withChanges({ title: 'Deaths near the pit' }), hotspot))).toEqual([
      'title does not name the place (an unlabeled spot)',
    ]);
  });

  it('ask_next must ask what the tester saw, expected or was trying to do, never for fixes', () => {
    for (const ask_next of [
      'What do you think would help you judge the jump distance more accurately in this zone?',
      'What do you think would make the spike corridor zone feel less frustrating?',
      'What would make it easier to cross the bridge?',
      'Do you have any ideas for the bridge?',
      'How could this section be improved?',
      'What would you suggest for the gap?',
    ]) {
      expect(reasonsOf(validateDraft(withChanges({ ask_next }), EV))).toEqual(['ask_next asks testers for fixes or design ideas']);
    }
    expect(reasonsOf(validateDraft(withChanges({ ask_next: 'How did the bridge feel?' }), EV))).toEqual([
      'ask_next does not ask what the tester saw, expected or was trying to do',
    ]);
    for (const ask_next of [
      'What were you trying to do when you jumped and fell on the bridge?',
      'What did you expect to happen when you jumped from the ledge?',
      'What did you see on the bridge before you fell?',
      'What were you looking for while you stood still?',
    ]) {
      expect(validateDraft(withChanges({ ask_next }), EV).ok).toBe(true);
    }
  });

  it('the real v1 reply now fails: its ask_next asked the tester for a fix', () => {
    expect(reasonsOf(validateDraft(WRITEUP_V1_FIXTURE.text, WRITEUP_V1_FIXTURE.evidence))).toEqual([
      'ask_next asks testers for fixes or design ideas',
    ]);
  });

  it('the stats template always validates (zone and hotspot)', () => {
    const zoneTemplate = templateFinding(EV);
    expect(validateDraft(JSON.stringify(zoneTemplate), EV).ok).toBe(true);
    expect(zoneTemplate.title).toBe('Deaths in bridge');
    expect(zoneTemplate.summary).toBe('1 of 1 testers hit friction in zone bridge: 10 deaths, 80 seconds lost.');
    expect(zoneTemplate.severity).toBe('high');
    const hotspotEv: WriteupEvidence = { ...EV, cluster: { ...EV.cluster, kind: 'hotspot', zone_id: null, seconds_lost: 15 } };
    expect(validateDraft(JSON.stringify(templateFinding(hotspotEv)), hotspotEv).ok).toBe(true);
    expect(templateFinding(hotspotEv).title).toBe('Deaths at an unlabeled spot');
    const mixed: WriteupEvidence = { ...EV, cluster: { ...EV.cluster, zone_id: 'start_area', signals: { idle: 3, death: 0, quit: 3, backtrack: 0 } } };
    expect(templateFinding(mixed).title).toBe('Idling and quits in start_area');
    expect(validateDraft(JSON.stringify(templateFinding(mixed)), mixed).ok).toBe(true);
    expect(templateSeverity(hotspotEv)).toBe('low');
  });
});

// --- Stage 4 on the fake binding ----------------------------------------------------------------

describe('stage 4: write-up through ai.ts (fake binding)', () => {
  it('valid output: one 70B call in JSON mode, stored as written, spend recorded', async () => {
    const day = freshDay();
    const { binding, run } = fakeAiBinding(realWriteupReply());
    const out = await writeUpCluster(env.DB, workersAIProvider(binding), EV, () => day);
    expect(run).toHaveBeenCalledTimes(1);
    const [model, inputs] = run.mock.calls[0] ?? [];
    expect(model).toBe(LLM_MODEL);
    expect(inputs).toMatchObject({ response_format: { type: 'json_schema' }, max_tokens: 600 });
    expect(JSON.stringify(inputs)).not.toMatch(/session_id|ses_|"x":|"y":/); // structured evidence only
    expect(out).toMatchObject({ model: LLM_MODEL, promptVersion: PROMPT_VERSION, usedTemplate: false, llmCalls: 1, rejected: [] });
    expect(out.draft.title).toBe('Falls on bridge');
    expect(out.neurons).toBeCloseTo(62.4994, 3); // 1207 in + 148 out on the 70B
    const usage = await env.DB.prepare('SELECT neurons, calls FROM ai_usage WHERE day = ?1 AND model = ?2')
      .bind(utcDay(day), LLM_MODEL)
      .first<{ neurons: number; calls: number }>();
    expect(usage?.calls).toBe(1);
    expect(usage?.neurons).toBeCloseTo(62.4994, 3);
  });

  it('accepts a JSON mode response that comes back as an object', async () => {
    const { binding } = fakeAiBinding({ response: REAL, usage: { prompt_tokens: 1000, completion_tokens: 100 } });
    const out = await writeUpCluster(env.DB, workersAIProvider(binding), EV, freshDay);
    expect(out.usedTemplate).toBe(false);
  });

  it('invalid JSON, then valid: retries once and tells the model why', async () => {
    const { binding, run } = fakeAiBinding(llmReply('Sure! The bridge was hard.'), realWriteupReply());
    const out = await writeUpCluster(env.DB, workersAIProvider(binding), EV, freshDay);
    expect(run).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(run.mock.calls[1]?.[1])).toMatch(/previous reply was rejected:\\n- reply is not a JSON object/);
    expect(out).toMatchObject({ usedTemplate: false, llmCalls: 2, rejected: ['attempt 1: reply is not a JSON object'] });
  });

  it('a made-up citation is dropped and recorded, not retried', async () => {
    const fake = 'evt_01MA8F00000000000000000000';
    const { binding, run } = fakeAiBinding(llmReply(withChanges({ citations: [...REAL.citations, fake] })));
    const out = await writeUpCluster(env.DB, workersAIProvider(binding), EV, freshDay);
    expect(run).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ usedTemplate: false, dropped: [fake] });
    expect(out.draft.citations).toEqual(REAL.citations);
  });

  it('a wrong number twice: falls back to the stats template', async () => {
    const wrong = llmReply(withChanges({ summary: '3 testers fell 12 times on the bridge.' }));
    const { binding, run } = fakeAiBinding(wrong, wrong);
    const out = await writeUpCluster(env.DB, workersAIProvider(binding), EV, freshDay);
    expect(run).toHaveBeenCalledTimes(2);
    expect(out).toMatchObject({ usedTemplate: true, model: LLM_MODEL, llmCalls: 2, draft: templateFinding(EV) });
    expect(out.rejected).toEqual([
      'attempt 1: summary states 3, 12, which is not in the cluster stats',
      'attempt 2: summary states 3, 12, which is not in the cluster stats',
    ]);
  });

  it('output suggesting code twice: falls back to the template', async () => {
    const code = llmReply(withChanges({ possible_cause: 'Possibly the jump is short; set `jump_velocity = -520` in player.gd.' }));
    const { binding } = fakeAiBinding(code, code);
    const out = await writeUpCluster(env.DB, workersAIProvider(binding), EV, freshDay);
    expect(out.usedTemplate).toBe(true);
    expect(out.rejected).toContain('attempt 2: possible_cause contains code');
    expect(out.draft.possible_cause).not.toMatch(/jump_velocity/);
  });

  it('"JSON Mode couldn\'t be met" counts as an invalid reply', async () => {
    const { binding, run } = fakeAiBinding(new Error("5025: JSON Mode couldn't be met"), realWriteupReply());
    const out = await writeUpCluster(env.DB, workersAIProvider(binding), EV, freshDay);
    expect(run).toHaveBeenCalledTimes(2);
    expect(out).toMatchObject({ usedTemplate: false, llmCalls: 2 });
  });

  it('over 8,500 neurons the 8B writes it; if the 8B is gone, the template is used instead of failing', async () => {
    const day = freshDay();
    await recordUsage(env.DB, day, 'earlier', 8_600);
    const { binding, run } = fakeAiBinding(new Error(`5007: No such model ${LLM_FALLBACK_MODEL} or task`));
    const out = await writeUpCluster(env.DB, workersAIProvider(binding), EV, () => day);
    expect(run.mock.calls[0]?.[0]).toBe(LLM_FALLBACK_MODEL);
    expect(out).toMatchObject({ usedTemplate: true, model: LLM_FALLBACK_MODEL, llmCalls: 0 });
    expect(out.rejected[0]).toMatch(/model unavailable/);
    expect(logs.join('\n')).toMatch(/fallback model .* is unavailable, using the template/);
  });

  it('over 8,500 neurons with the 8B available: the 8B writes it', async () => {
    const day = freshDay();
    await recordUsage(env.DB, day, 'earlier', 8_600);
    const { binding, run } = fakeAiBinding(realWriteupReply());
    const out = await writeUpCluster(env.DB, workersAIProvider(binding), EV, () => day);
    expect(run.mock.calls[0]?.[0]).toBe(LLM_FALLBACK_MODEL);
    expect(out).toMatchObject({ usedTemplate: false, model: LLM_FALLBACK_MODEL });
    expect(out.neurons).toBeCloseTo((4_119 * 1207 + 34_868 * 148) / 1e6, 4);
  });

  it('the main model being gone is not hidden behind a template', async () => {
    const { binding } = fakeAiBinding(new Error(`5007: No such model ${LLM_MODEL} or task`));
    await expect(writeUpCluster(env.DB, workersAIProvider(binding), EV, freshDay)).rejects.toBeInstanceOf(ModelUnavailableError);
  });

  it('above 9,500 neurons: BudgetExceededError, no call made', async () => {
    const day = freshDay();
    await recordUsage(env.DB, day, 'earlier', 9_480);
    const { binding, run } = fakeAiBinding(realWriteupReply());
    await expect(writeUpCluster(env.DB, workersAIProvider(binding), EV, () => day)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(run).not.toHaveBeenCalled();
  });
});

// --- Stable keys --------------------------------------------------------------------------------

describe('finding keys', () => {
  it('zones key by zone id; new hotspots key by their rounded centroid', () => {
    expect(assignFindingKeys([zone('bridge'), hot(412.4, 300.6)], [])).toEqual(['zone:bridge', 'hotspot:412,301']);
    expect(hotspotAnchor('hotspot:412,301')).toEqual({ cx: 412, cy: 301 });
  });

  it('a hotspot that moved less than eps keeps its key; farther away it gets a new one; a key is used once', () => {
    const known = [{ key: 'hotspot:400,300', cx: 405, cy: 300 }];
    expect(assignFindingKeys([hot(430, 310)], known)).toEqual(['hotspot:400,300']);
    expect(assignFindingKeys([hot(405 + DBSCAN_EPS_PX + 1, 300)], known)).toEqual([`hotspot:${405 + DBSCAN_EPS_PX + 1},300`]);
    expect(assignFindingKeys([hot(410, 300), hot(420, 300)], known)).toEqual(['hotspot:400,300', 'hotspot:420,300']);
  });
});

// --- Synthesis job + API ------------------------------------------------------------------------

type Ctx = { playtestId: string; ownerToken: string };

async function newPlaytest(): Promise<Ctx> {
  const { playtestId, ownerToken } = await createPlaytest();
  await seedEmberHollow(playtestId);
  return { playtestId, ownerToken };
}

async function synthesize({ playtestId, ownerToken }: Ctx): Promise<string> {
  const res = await postJson(`/v1/playtests/${playtestId}/synthesize`, {}, ownerToken);
  return SynthesizeResponse.parse(await res.json()).jobId;
}

const deps = (provider: JobDeps['provider'], now: number): JobDeps => ({ provider, now: () => now });

async function getFindings({ playtestId, ownerToken }: Ctx) {
  const res = await api(`/v1/playtests/${playtestId}/findings`, { headers: { Authorization: `Bearer ${ownerToken}` } });
  expect(res.status).toBe(200);
  return FindingsResponse.parse(await res.json());
}

function putDecision(findingId: string, body: unknown, token?: string) {
  return api(`/v1/findings/${findingId}/decision`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function jobRow(id: string) {
  return env.DB.prepare('SELECT status, stage, cursor, next_run_at, attempts FROM jobs WHERE id = ?1').bind(id).first();
}

describe('synthesis stages 4-5 and the findings API', () => {
  it('writes one finding per cluster by impact; GET passes the schema and every citation is in its cluster', async () => {
    const ctx = await newPlaytest();
    const jobId = await synthesize(ctx);
    const writer = echoWriter();
    const day = freshDay();
    expect(await processJob(env, jobId, deps(writer.provider, day))).toBe('continue');
    expect(await jobRow(jobId)).toMatchObject({ status: 'pending', stage: 'writeup', cursor: 3 });
    // Not published while the run is unfinished.
    expect((await getFindings(ctx)).findings).toEqual([]);
    expect(await processJob(env, jobId, deps(writer.provider, day))).toBe('done');
    expect(writer.run).toHaveBeenCalledTimes(6);

    const body = await getFindings(ctx);
    expect(body.synthesis).toEqual({ jobId, status: 'done', stage: 'done', nextRunAt: null });
    expect(body.findings.map((f) => [f.rank, f.findingKey, f.cluster.testersAffected])).toEqual([
      [0, 'zone:bridge', 4],
      [1, 'zone:far_ledge', 3],
      [2, 'zone:spike_corridor', 3],
      [3, 'zone:locked_gate', 2],
      [4, expect.stringMatching(/^hotspot:\d+,\d+$/), 2],
      [5, 'zone:key_room', 1],
    ]);
    for (const f of body.findings) {
      expect(f).toMatchObject({ model: LLM_MODEL, promptVersion: PROMPT_VERSION, usedTemplate: false, decision: null });
      expect(f.summary).toBe(`${f.cluster.testersAffected} of 4 testers lost ${f.cluster.secondsLost} seconds here.`);
      const cluster = await env.DB.prepare('SELECT evidence FROM clusters WHERE id = ?1').bind(f.clusterId).first<{ evidence: string }>();
      const evidence = JSON.parse(cluster?.evidence ?? '[]') as string[];
      for (const id of f.citations) expect(evidence).toContain(id);
    }
    const gate = body.findings.find((f) => f.findingKey === 'zone:locked_gate');
    expect(gate?.citations.some((id) => id.startsWith('utt_'))).toBe(true);
  });

  it('a budget pause resumes at the cursor next UTC day without redoing finished write-ups', async () => {
    const ctx = await newPlaytest();
    const jobId = await synthesize(ctx);
    const writer = echoWriter();
    const day = freshDay();
    expect(await processJob(env, jobId, deps(writer.provider, day))).toBe('continue');
    expect(writer.run).toHaveBeenCalledTimes(3);

    await recordUsage(env.DB, day, 'earlier', 9_500);
    expect(await processJob(env, jobId, deps(writer.provider, day))).toBe('waiting_budget');
    expect(await jobRow(jobId)).toMatchObject({ status: 'waiting_budget', stage: 'writeup', cursor: 3, next_run_at: nextUtcMidnight(day), attempts: 0 });
    expect(writer.run).toHaveBeenCalledTimes(3);

    // Woken early (a stray message): not claimable. After 00:00 UTC: resumes at cluster 4.
    expect(await processJob(env, jobId, deps(writer.provider, day + 60_000))).toBe('skipped');
    expect(await processJob(env, jobId, deps(writer.provider, nextUtcMidnight(day) + 1))).toBe('done');
    expect(writer.run).toHaveBeenCalledTimes(6);
    const rows = await env.DB.prepare('SELECT cluster_id FROM findings WHERE job_id = ?1').bind(jobId).all();
    expect(rows.results).toHaveLength(6);
    expect(new Set(rows.results.map((r) => r['cluster_id'])).size).toBe(6);
  });

  it('a template fallback is stored with used_template, model and prompt version', async () => {
    const ctx = await newPlaytest();
    const jobId = await synthesize(ctx);
    const { binding } = fakeAiBinding(llmReply('not json'));
    const day = freshDay();
    await processJob(env, jobId, deps(workersAIProvider(binding), day));
    await processJob(env, jobId, deps(workersAIProvider(binding), day));
    const { findings } = await getFindings(ctx);
    expect(findings).toHaveLength(6);
    for (const f of findings) expect(f).toMatchObject({ usedTemplate: true, model: LLM_MODEL, promptVersion: PROMPT_VERSION });
    expect(findings[0]?.summary).toBe('4 of 4 testers hit friction in zone bridge: 4 deaths, 2 idle stretches, 1 quit, 58 seconds lost.');
    const row = await env.DB.prepare('SELECT used_template, llm_calls, rejected_reasons FROM findings WHERE id = ?1')
      .bind(findings[0]?.id)
      .first<{ used_template: number; llm_calls: number; rejected_reasons: string }>();
    expect(row).toMatchObject({ used_template: 1, llm_calls: 2 });
    expect(JSON.parse(row?.rejected_reasons ?? '[]')).toEqual(['attempt 1: reply is not a JSON object', 'attempt 2: reply is not a JSON object']);
  });

  it('re-running keeps the old findings visible until the swap, and decisions follow the finding key', async () => {
    const ctx = await newPlaytest();
    const day = freshDay();
    const first = await synthesize(ctx);
    await processJob(env, first, deps(echoWriter().provider, day));
    await processJob(env, first, deps(echoWriter().provider, day));
    const before = await getFindings(ctx);
    const gate = before.findings.find((f) => f.findingKey === 'zone:locked_gate');
    if (!gate) throw new Error('no gate finding');

    const put = await putDecision(gate.id, { decision: 'by_design', note: '  The gate is meant to be found late. ' }, ctx.ownerToken);
    expect(put.status).toBe(200);
    expect(DecisionResponse.parse(await put.json())).toMatchObject({
      findingId: gate.id,
      findingKey: 'zone:locked_gate',
      decision: { decision: 'by_design', note: 'The gate is meant to be found late.', stale: false },
    });

    const second = await synthesize(ctx);
    expect(second).not.toBe(first);
    expect(await processJob(env, second, deps(echoWriter().provider, day))).toBe('continue');
    // Mid-run: still the first run's findings, decision attached.
    const mid = await getFindings(ctx);
    expect(mid.findings.map((f) => f.id)).toEqual(before.findings.map((f) => f.id));
    expect(mid.synthesis).toMatchObject({ jobId: second, status: 'pending', stage: 'writeup' });

    expect(await processJob(env, second, deps(echoWriter().provider, day))).toBe('done');
    const after = await getFindings(ctx);
    expect(after.findings).toHaveLength(6);
    expect(after.findings.map((f) => f.id).some((id) => before.findings.some((b) => b.id === id))).toBe(false);
    expect(after.findings.map((f) => f.findingKey)).toEqual(before.findings.map((f) => f.findingKey));
    const gateAgain = after.findings.find((f) => f.findingKey === 'zone:locked_gate');
    expect(gateAgain?.decision).toMatchObject({ decision: 'by_design', note: 'The gate is meant to be found late.', stale: false });
    expect(after.findings.filter((f) => f.decision !== null)).toHaveLength(1);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM findings WHERE playtest_id = ?1').bind(ctx.playtestId).first<{ n: number }>();
    expect(count?.n).toBe(6);

    // The evidence changed since the decision (e.g. more testers stuck at the gate): stale.
    await env.DB.prepare(`UPDATE finding_decisions SET testers_affected = 1 WHERE playtest_id = ?1`).bind(ctx.playtestId).run();
    const stale = (await getFindings(ctx)).findings.find((f) => f.findingKey === 'zone:locked_gate');
    expect(stale?.decision?.stale).toBe(true);

    // Deciding again replaces the decision (one row per key) and clears stale.
    expect((await putDecision(gateAgain?.id ?? '', { decision: 'accepted' }, ctx.ownerToken)).status).toBe(200);
    const row = await env.DB.prepare('SELECT decision, note, finding_id FROM finding_decisions WHERE playtest_id = ?1')
      .bind(ctx.playtestId)
      .all();
    expect(row.results).toEqual([{ decision: 'accepted', note: null, finding_id: gateAgain?.id }]);
    expect((await getFindings(ctx)).findings.find((f) => f.findingKey === 'zone:locked_gate')?.decision?.stale).toBe(false);
  });

  it('PUT decision: 400 on a bad body, 401 without a token, with another playtest\'s token, or for an unknown finding', async () => {
    const ctx = await newPlaytest();
    const jobId = await synthesize(ctx);
    const day = freshDay();
    await processJob(env, jobId, deps(echoWriter().provider, day));
    await processJob(env, jobId, deps(echoWriter().provider, day));
    const [finding] = (await getFindings(ctx)).findings;
    if (!finding) throw new Error('no finding');

    for (const bad of [{ decision: 'accept' }, { decision: 'accepted', note: 'x'.repeat(1001) }, {}]) {
      const res = await putDecision(finding.id, bad, ctx.ownerToken);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_body' });
    }
    expect((await putDecision(finding.id, { decision: 'accepted' })).status).toBe(401);
    const other = await createPlaytest();
    expect((await putDecision(finding.id, { decision: 'accepted' }, other.ownerToken)).status).toBe(401);
    expect((await putDecision('fnd_01MA8F00000000000000000000', { decision: 'accepted' }, ctx.ownerToken)).status).toBe(401);
    expect((await putDecision('not-an-id', { decision: 'accepted' }, ctx.ownerToken)).status).toBe(401);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM finding_decisions WHERE playtest_id = ?1').bind(ctx.playtestId).first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it('GET findings: 401 without or with the wrong owner token; empty before any synthesis', async () => {
    const ctx = await newPlaytest();
    expect((await api(`/v1/playtests/${ctx.playtestId}/findings`)).status).toBe(401);
    const other = await createPlaytest();
    const res = await api(`/v1/playtests/${ctx.playtestId}/findings`, { headers: { Authorization: `Bearer ${other.ownerToken}` } });
    expect(res.status).toBe(401);
    expect(await getFindings(ctx)).toEqual({ playtestId: ctx.playtestId, synthesis: null, findings: [] });
    expect(send).not.toHaveBeenCalled();
  });
});

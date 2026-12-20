/**
 * Stage 5 (SPEC §10, CLAUDE.md "Validate, then trust"). Checks one raw LLM reply against the
 * cluster's evidence. Deterministic, no AI. In order:
 *   1. parse   the reply is a JSON object (a ```json fence or text around the object is tolerated)
 *   2. shape   it matches FindingDraft
 *   3. cite    citations that are not ids from this cluster's evidence are dropped; none left fails
 *   4. numbers every number in title and summary is one of the cluster stats
 *   5. content no code, no telling the designer what to change or make (core rule), causes
 *              phrased as hypotheses, no personal details about testers
 *   6. form    the title names the zone and the friction (never a bare "Frustration"); ask_next
 *              asks what the tester saw, expected or was trying to do, never for fixes or ideas
 * A failure returns every reason, so the retry can tell the model what to fix.
 */
import { FindingDraft } from '@afterplay/shared';
import type { WriteupEvidence } from './evidence';

export type ValidationResult =
  | { ok: true; draft: FindingDraft; dropped: string[] }
  | { ok: false; reasons: string[]; dropped: string[] };

/** The JSON object in `text`: the whole reply, or the span from the first { to the last }. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error('no JSON object in reply');
    return JSON.parse(trimmed.slice(start, end + 1));
  }
}

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
};

/**
 * Numbers stated in `text`: digit groups not glued to letters (so "T2" and "Level2" are labels,
 * not counts) and number words. "1,038" reads as 1038.
 */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?<![\p{L}\p{N}_.])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_.])\d+(?:\.\d+)?(?![\p{L}\p{N}_])/gu)) {
    out.push(Number(m[0].replace(/,/g, '')));
  }
  for (const m of text.toLowerCase().matchAll(/\b[a-z]+\b/g)) {
    const n = NUMBER_WORDS[m[0]];
    if (n !== undefined) out.push(n);
  }
  return out;
}

/** The numbers a summary may state: the cluster stats as the model received them. */
export function allowedNumbers(ev: WriteupEvidence): Set<number> {
  const c = ev.cluster;
  const values = [c.testers_affected, c.sessions_total, c.seconds_lost, Math.round(c.seconds_lost), ...Object.values(c.signals)];
  return new Set(values);
}

// --- Content rules (core rule: Afterplay analyzes, it never designs) --------------------------

/** Code, file names, node paths written as code, or code fences. */
const CODE_PATTERNS: RegExp[] = [
  /```/,
  /`[^`\n]+`/,
  /\b(func|function|def|var|const|let|class|extends|return|import|export)\s+[\w$]+\s*[(=:{]/,
  /=>|\+\+|--\s*\w|[{};]\s*$|\w\s*==\s*\w|\w\s*!=\s*\w/m,
  /\b\w+\.(gd|tscn|tres|ts|js|py|cs|cpp|json)\b/i,
  /\b\w+\s*\([^)]*\)\s*[;{]/,
  /\$[A-Z]\w*/,
];

/** Verbs for changing the game, as gerunds ("consider adding") and as imperatives ("Add a sign"). */
const CHANGE_GERUNDS =
  'adding|removing|reducing|increasing|lowering|raising|making|changing|moving|placing|widening|shortening|extending|adjusting|tweaking|redesigning|simplifying|replacing|introducing|implementing|reworking|nerfing|buffing';
const CHANGE_IMPERATIVES =
  'add|remove|reduce|increase|lower|raise|make|change|move|place|widen|shorten|extend|adjust|tweak|redesign|simplify|replace|introduce|implement|rework|nerf|buff';
const CHANGE_PARTICIPLES =
  'added|removed|reduced|increased|lowered|raised|made|changed|moved|placed|widened|shortened|extended|adjusted|tweaked|redesigned|simplified|replaced|introduced|implemented|reworked|nerfed|buffed';

/** Telling the designer what to change or make. Reporting what a tester said ("T1 suggested reducing…") is allowed. */
const DIRECTIVE_PATTERNS: RegExp[] = [
  /\b(you|the designers?|designers?|developers?|the developers?|the team|we)\s+(should|could|might want to|may want to|need to|must|ought to|can)\s+(?!ask\b|check\b|observe\b|watch\b|see\b|find out\b)/i,
  new RegExp(`\\b(consider|try|recommend|we suggest|i suggest|it is recommended to|it would help to)\\s+(${CHANGE_GERUNDS}|${CHANGE_IMPERATIVES})\\b`, 'i'),
  /\b(is|are) recommended\b|\brecommendation\b/i,
  new RegExp(`\\b(should|must|needs? to) be (${CHANGE_PARTICIPLES})\\b`, 'i'),
  new RegExp(`(?:^|[.!?]\\s+)(${CHANGE_IMPERATIVES})\\s`, 'i'),
];

/** Personal details beyond a T-label: gendered pronouns or a name-like reference. */
const PERSONAL_PATTERNS: RegExp[] = [/\b(he|she|him|her|his|hers|himself|herself)\b/i];

/** A cause must read as a hypothesis. */
const HYPOTHESIS = /\b(possibl\w*|perhaps|may|might|could|likely|unclear|seems?)\b/i;

// --- Form rules (prompt v2) ----------------------------------------------------------------------

/** Words that say what the friction was. */
const FRICTION_WORDS =
  /\b(deaths?|died|dies|dying|falls?|fell|falling|idl(e|es|ed|ing)|stuck|stall\w*|wait\w*|paus\w*|quits?|quitting|backtrack\w*|retrac\w*|lost|confus\w*|hesitat\w*|struggl\w*|fail\w*|repeat\w*|retr(y|ies|ied)|spikes?)\b/i;

/** "start_area", "Start Area" and "start-area" all name zone start_area. */
const zoneWords = (text: string) => text.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');

/** ask_next must be about the tester's own experience at that moment... */
const EXPERIENCE_QUESTION =
  /\b(see|saw|seen|notic\w*|spot(ted)?|expect\w*|trying|try to|tried|wanted to|want to|look\w* for|aim\w*|goal|thought|think (was|would|is) happen\w*|plan\w*|intend\w*|understand|figure)\b/i;

/** ...and never ask testers to design the fix. */
const FIX_QUESTION =
  /\b(suggest\w*|ideas?|improv\w*|fix\w*|redesign\w*|would help|could help|might help|help you|make (it|this|that|the \w+)( feel)? (easier|better|clearer|less \w+|more \w+)|what would make|what could make|how (would|could|should|can) (we|you|the game|the designer|this|it) (change|improve|fix|make)|should (we|the game|the designer|be changed))\b/i;

/** "What do you think would make the spike corridor feel less frustrating?" */
const MAKE_BETTER = /\b(would|could|might) (make|have made)\b[^?]*\b(easier|better|clearer|simpler|less|more|fun|enjoyable|fair\w*)\b/i;

export function formViolations(draft: FindingDraft, ev: WriteupEvidence): string[] {
  const reasons: string[] = [];
  const title = zoneWords(draft.title);
  const zone = ev.cluster.zone_id ? zoneWords(ev.cluster.zone_id) : null;
  const namesPlace = zone ? title.includes(zone) : /\b(unlabeled|unlabelled|hotspot|spot)\b/.test(title);
  if (!namesPlace) reasons.push(zone ? `title does not name the zone ${ev.cluster.zone_id}` : 'title does not name the place (an unlabeled spot)');
  if (!FRICTION_WORDS.test(draft.title)) reasons.push('title does not say what the friction was (deaths, falls, idling, quits, backtracking)');
  if (FIX_QUESTION.test(draft.ask_next) || MAKE_BETTER.test(draft.ask_next)) reasons.push('ask_next asks testers for fixes or design ideas');
  else if (!EXPERIENCE_QUESTION.test(draft.ask_next)) reasons.push('ask_next does not ask what the tester saw, expected or was trying to do');
  return reasons;
}

export function contentViolations(draft: FindingDraft): string[] {
  const reasons: string[] = [];
  const fields: [string, string][] = [
    ['title', draft.title],
    ['summary', draft.summary],
    ['possible_cause', draft.possible_cause],
    ['ask_next', draft.ask_next],
  ];
  for (const [name, text] of fields) {
    if (CODE_PATTERNS.some((p) => p.test(text))) reasons.push(`${name} contains code`);
    if (DIRECTIVE_PATTERNS.some((p) => p.test(text))) reasons.push(`${name} tells the designer what to change or make`);
    if (PERSONAL_PATTERNS.some((p) => p.test(text))) reasons.push(`${name} refers to a tester by more than their label`);
  }
  if (!HYPOTHESIS.test(draft.possible_cause)) reasons.push('possible_cause is not phrased as a hypothesis');
  if (!draft.ask_next.trim().endsWith('?')) reasons.push('ask_next is not a question');
  return reasons;
}

/** Stage 5 for one reply. `ev` is exactly what the model was given. */
export function validateDraft(text: string, ev: WriteupEvidence): ValidationResult {
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch {
    return { ok: false, reasons: ['reply is not a JSON object'], dropped: [] };
  }
  const parsed = FindingDraft.safeParse(raw);
  if (!parsed.success) {
    const reasons = parsed.error.issues.map((i) => `${i.path.join('.') || 'reply'}: ${i.message}`);
    return { ok: false, reasons, dropped: [] };
  }
  const draft = parsed.data;

  const known = new Set([...ev.events.map((e) => e.id), ...ev.quotes.map((q) => q.id)]);
  const citations = [...new Set(draft.citations)].filter((id) => known.has(id));
  const dropped = [...new Set(draft.citations)].filter((id) => !known.has(id));

  const reasons: string[] = [];
  if (citations.length === 0) reasons.push('no citation is an id from the evidence');

  const allowed = allowedNumbers(ev);
  for (const [name, value] of [
    ['title', draft.title],
    ['summary', draft.summary],
  ] as const) {
    const wrong = numbersIn(value).filter((n) => !allowed.has(n));
    if (wrong.length) reasons.push(`${name} states ${wrong.join(', ')}, which is not in the cluster stats`);
  }
  reasons.push(...contentViolations(draft));
  reasons.push(...formViolations(draft, ev));

  if (reasons.length) return { ok: false, reasons, dropped };
  return { ok: true, draft: { ...draft, citations }, dropped };
}

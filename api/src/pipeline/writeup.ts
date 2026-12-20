/**
 * Stage 4 + 5 for one cluster (SPEC §10): write-up through ai.ts, validate, retry once with the
 * reasons, then fall back to the stats template. The LLM never sees more than the structured
 * evidence, and nothing it returns is stored unless validate.ts passed it.
 *
 * Errors: BudgetExceededError and TransientAIError propagate (the job waits or retries). If the
 * fallback model is gone from the catalog (ModelUnavailableError), the template is used instead
 * of failing the job. The main model being gone still fails loudly.
 */
import type { FindingDraft } from '@afterplay/shared';
import { JsonModeError, ModelUnavailableError, writeFinding, type AIProvider } from '../ai';
import { LLM_FALLBACK_MODEL } from '../config';
import type { WriteupEvidence } from './evidence';
import { PROMPT_VERSION, RESPONSE_JSON_SCHEMA, SYSTEM_PROMPT, retryPrompt, userPrompt } from './prompts/writeup.v2';
import { TEMPLATE_MODEL, templateFinding } from './templates';
import { validateDraft } from './validate';

/** LLM attempts per cluster: the first, and one retry (CLAUDE.md rule 4). */
const MAX_ATTEMPTS = 2;

export type WriteupOutcome = {
  draft: FindingDraft;
  /** Model last called (or TEMPLATE_MODEL if no call was made). */
  model: string;
  promptVersion: string;
  usedTemplate: boolean;
  llmCalls: number;
  neurons: number;
  /** Citations the model made that are not in the cluster's evidence (dropped). */
  dropped: string[];
  /** Why attempts were rejected, prefixed with the attempt number. */
  rejected: string[];
};

export async function writeUpCluster(
  db: D1Database,
  provider: AIProvider,
  ev: WriteupEvidence,
  now: () => number,
): Promise<WriteupOutcome> {
  const rejected: string[] = [];
  const dropped = new Set<string>();
  let reasons: string[] = [];
  let model: string = TEMPLATE_MODEL;
  let llmCalls = 0;
  let neurons = 0;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const user = attempt === 1 ? userPrompt(ev) : retryPrompt(ev, reasons);
    let text: string;
    try {
      const res = await writeFinding(db, provider, { system: SYSTEM_PROMPT, user, jsonSchema: RESPONSE_JSON_SCHEMA, now });
      llmCalls++;
      neurons += res.neurons;
      model = res.model;
      text = res.text;
    } catch (err) {
      if (err instanceof JsonModeError) {
        llmCalls++;
        reasons = ['the reply did not match the JSON schema'];
        rejected.push(`attempt ${attempt}: ${reasons[0]}`);
        continue;
      }
      if (err instanceof ModelUnavailableError && err.model === LLM_FALLBACK_MODEL) {
        console.error(`[afterplay] write-up: fallback model ${LLM_FALLBACK_MODEL} is unavailable, using the template: ${err.message}`);
        model = LLM_FALLBACK_MODEL;
        rejected.push(`attempt ${attempt}: model unavailable (${err.message.slice(0, 120)})`);
        break;
      }
      throw err;
    }
    const result = validateDraft(text, ev);
    for (const id of result.dropped) dropped.add(id);
    if (result.ok) {
      return { draft: result.draft, model, promptVersion: PROMPT_VERSION, usedTemplate: false, llmCalls, neurons, dropped: [...dropped], rejected };
    }
    reasons = result.reasons;
    rejected.push(...reasons.map((r) => `attempt ${attempt}: ${r}`));
  }

  return {
    draft: templateFinding(ev),
    model,
    promptVersion: PROMPT_VERSION,
    usedTemplate: true,
    llmCalls,
    neurons,
    dropped: [...dropped],
    rejected,
  };
}

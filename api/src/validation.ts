import type { Context } from 'hono';
import type { $ZodError } from 'zod/v4/core';

type HookResult = { success: true } | { success: false; error: $ZodError };

/**
 * zValidator hook: a compact 400 with Zod issue paths and messages, never the input echoed back
 * (request bodies may carry tokens or tester speech in later milestones).
 */
export function invalidBody(result: HookResult, c: Context): Response | undefined {
  if (result.success) return undefined;
  return c.json({ error: 'invalid_body', issues: summarize(result.error) }, 400);
}

export function summarize(error: $ZodError): string[] {
  return error.issues.slice(0, 10).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
}

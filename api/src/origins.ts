/** Browser origins allowed to call /v1 (CORS) and to hand a session to an embedded game. */
export function webOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => /^https?:\/\/[^/\s]+$/.test(o));
}

/** Hono typing shared by all routes. `Env` comes from `wrangler types` (worker-configuration.d.ts). */

export type AppEnv = Env & {
  /** Optional secret (`wrangler secret put ADMIN_TOKEN`). When set, POST /v1/playtests requires it. */
  ADMIN_TOKEN?: string;
};

export type SessionStatus = 'live' | 'ended' | 'processed' | 'failed';

/** The authenticated session, set by the sessionAuth middleware. */
export type AuthedSession = {
  id: string;
  status: SessionStatus;
};

export type AppBindings = {
  Bindings: AppEnv;
  Variables: { session: AuthedSession };
};

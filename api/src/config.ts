/** Tunable constants for the API. Pipeline constants (idle threshold, death penalty, DBSCAN eps) join this file on Day 4. */

/** Events POST token bucket per session: average 1 request/s with a small burst for unload flushes. */
export const EVENTS_RATE_CAPACITY = 5;
export const EVENTS_RATE_REFILL_PER_SEC = 1;

/** Cache lifetime for build assets other than index.html (seconds). Re-uploads show up within this window. */
export const BUILD_ASSET_MAX_AGE = 300;

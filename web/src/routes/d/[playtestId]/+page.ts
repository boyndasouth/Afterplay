import { error } from '@sveltejs/kit';
import { PlaytestId } from '@afterplay/shared';
import type { PageLoad } from './$types';

// Client-only: the owner token lives in this tab's sessionStorage, which the server never sees.
export const ssr = false;

export const load: PageLoad = ({ params }) => {
  const parsed = PlaytestId.safeParse(params.playtestId);
  if (!parsed.success) error(404, 'This dashboard link is not valid.');
  return { playtestId: parsed.data };
};

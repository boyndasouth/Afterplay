import { error } from '@sveltejs/kit';
import { PlaytestId } from '@afterplay/shared';
import type { PageLoad } from './$types';

// Client-only: the page is all browser APIs (mic, MediaRecorder, postMessage).
export const ssr = false;

export const load: PageLoad = ({ params }) => {
  const parsed = PlaytestId.safeParse(params.playtestId);
  if (!parsed.success) error(404, 'This playtest link is not valid.');
  return { playtestId: parsed.data };
};

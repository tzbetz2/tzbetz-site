// POST /api/clips {url} -> a logged-in clipper sends an X clip link for review.
import { json, currentUser } from '../../lib/accounts.js';
import { submitClip } from '../../lib/clips.js';

export async function onRequestPost({ request, env }) {
  try {
    const me = await currentUser(request, env);
    if (!me) return json({ error: 'Log in with Kick or Twitch first' }, 401);
    return await submitClip(request, env, me);
  } catch (e) {
    return json({ error: 'Could not send that right now, try again in a minute' }, 503);
  }
}

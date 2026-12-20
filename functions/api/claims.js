// POST /api/claims -> a logged-in viewer sends a screenshot for a social task. It waits for approval.
import { json, currentUser, submitClaim } from '../../lib/accounts.js';

export async function onRequestPost({ request, env }) {
  try {
    const me = await currentUser(request, env);
    if (!me) return json({ error: 'Log in first (Kick, Twitch or Discord)' }, 401);
    return await submitClaim(request, env, me);
  } catch (e) {
    return json({ error: 'Could not send that right now, try again in a minute' }, 503);
  }
}

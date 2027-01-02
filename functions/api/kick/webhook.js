// POST /api/kick/webhook -> Kick sends tzbetz's chat messages here (set this address in the Kick app's webhook settings).
// Every message is checked against Kick's signature before it counts.
import { CONFIG } from '../../../lib/core.js';
import { verifyKick, kickChatSeen } from '../../../lib/tracker.js';
import { sgChat } from '../../../lib/streamgames.js';

export async function onRequestPost({ request, env }) {
  const body = await request.text();
  try {
    if (!(await verifyKick(env, request.headers, body))) return new Response('bad signature', { status: 401 });
    if (request.headers.get('Kick-Event-Type') === 'chat.message.sent') {
      const e = JSON.parse(body);
      const s = e.sender || {};
      const forUs = !e.broadcaster || String(e.broadcaster.channel_slug || e.broadcaster.username || '').toLowerCase() === CONFIG.kickChannel.toLowerCase();
      if (forUs && s.user_id != null && !s.is_anonymous) {
        await kickChatSeen(env, s, Date.now());
        try { await sgChat(env, 'kick', { id: s.user_id, name: s.username }, e.content); } catch (x) {}
      }
    }
    return new Response('ok');
  } catch (e) {
    return new Response('ok'); // never make Kick retry forever over our own hiccup
  }
}
export const onRequestGet = () => new Response('TZBETZ Kick webhook');

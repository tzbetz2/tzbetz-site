// POST /api/twitch/webhook -> Twitch (EventSub) tells us about tzbetz's chat messages so we know who is really chatting.
// Every call is checked against Twitch's signature first. The subscription itself is created by the tracker (lib/tracker.js).
import { CONFIG } from '../../../lib/core.js';
import { verifyTwitch, twitchChatSeen, putSetting } from '../../../lib/tracker.js';
import { db } from '../../../lib/accounts.js';
import { sgChat } from '../../../lib/streamgames.js';

export async function onRequestPost({ request, env }) {
  const body = await request.text();
  try {
    if (!(await verifyTwitch(env, request.headers, body))) return new Response('bad signature', { status: 403 });
    const type = request.headers.get('Twitch-Eventsub-Message-Type');
    const j = JSON.parse(body);
    if (type === 'webhook_callback_verification') return new Response(String(j.challenge || ''), { status: 200, headers: { 'Content-Type': 'text/plain' } });
    if (type === 'notification' && j.subscription && j.subscription.type === 'channel.chat.message') {
      const e = j.event || {};
      const forUs = String(e.broadcaster_user_login || '').toLowerCase() === CONFIG.twitchChannel.toLowerCase();
      if (forUs && e.chatter_user_id) {
        await twitchChatSeen(env, { id: e.chatter_user_id, name: e.chatter_user_login }, Date.now());
        try { await sgChat(env, 'twitch', { id: e.chatter_user_id, name: e.chatter_user_login }, e.message && e.message.text); } catch (x) {}
      }
    } else if (type === 'revocation') {
      await putSetting(await db(env), 'twitch_es', { ok: false, at: 0 }); // the tracker will set it up again
    }
    return new Response('ok');
  } catch (e) {
    return new Response('ok'); // never make Twitch retry forever over our own hiccup
  }
}
export const onRequestGet = () => new Response('TZBETZ Twitch webhook');

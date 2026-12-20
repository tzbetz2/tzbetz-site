// POST /api/admin/kick -> tzbetz connects Kick chat to the watch tracker (subscribes the site to chat.message.sent).
import { json, db, requireAdmin } from '../../../lib/accounts.js';
import { kickApi, kickChannel, putSetting } from '../../../lib/tracker.js';

export async function onRequestPost({ request, env }) {
  try {
    const a = await requireAdmin(request, env); if (a.error) return a.error;
    if (!env.KICK_CLIENT_ID || !env.KICK_CLIENT_SECRET) return json({ error: 'Kick keys are missing in Cloudflare settings' }, 503);
    const d = await db(env);
    let ch;
    try { ch = await kickChannel(env, d); } catch (e) { return json({ error: 'Could not reach Kick: ' + e.message }, 502); }
    const bid = Number(ch.broadcaster_user_id);
    // Reuse an existing subscription if there is one.
    let existing = null;
    try {
      const list = await kickApi(env, d, 'events/subscriptions?broadcaster_user_id=' + bid);
      existing = (list.data || []).find((s) => s.event === 'chat.message.sent' || s.name === 'chat.message.sent');
    } catch (e) {}
    let subId = existing && (existing.id || existing.subscription_id);
    if (!subId) {
      let r;
      try {
        r = await kickApi(env, d, 'events/subscriptions', { method: 'POST', body: JSON.stringify({ broadcaster_user_id: bid, events: [{ name: 'chat.message.sent', version: 1 }], method: 'webhook' }) });
      } catch (e) {
        return json({ error: 'Kick said no (' + e.message + '). Check that webhooks are turned on in your Kick app with the address https://tzbetz.net/api/kick/webhook' }, 502);
      }
      const row = (r.data || [])[0] || {};
      if (row.error) return json({ error: 'Kick said: ' + row.error + '. Check that webhooks are turned on in your Kick app with the address https://tzbetz.net/api/kick/webhook' }, 502);
      subId = row.subscription_id;
    }
    await putSetting(d, 'kick_sub', { id: subId || null, broadcaster_id: bid, at: Date.now() });
    return json({ ok: true, reused: Boolean(existing) });
  } catch (e) {
    return json({ error: 'Could not connect Kick chat' }, 503);
  }
}

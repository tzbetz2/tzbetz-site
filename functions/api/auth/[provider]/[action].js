// /api/auth/kick/start, /api/auth/kick/callback, /api/auth/twitch/start, /api/auth/twitch/callback
// /api/auth/twitch/bot -> tzbetz connects the watch-time tracker (needs to be logged in as tzbetz)
import { startLogin, finishLogin, providerNames } from '../../../../lib/accounts.js';

export async function onRequestGet({ request, env, params }) {
  const provider = String(params.provider || '').toLowerCase();
  if (!providerNames.includes(provider)) return new Response('Not found', { status: 404 });
  try {
    if (params.action === 'start') return await startLogin(request, env, provider);
    if (params.action === 'bot') return await startLogin(request, env, provider, { bot: true });
    if (params.action === 'callback') return await finishLogin(request, env, provider);
  } catch (e) {
    return new Response(null, { status: 302, headers: { Location: '/?tab=sup&login=error#boards' } });
  }
  return new Response('Not found', { status: 404 });
}

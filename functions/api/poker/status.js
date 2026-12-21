// GET /api/poker/status -> quick health check: is the site connected to the poker table?
export async function onRequestGet({ env }) {
  const out = { site: 'ok', poker_binding: Boolean(env.POKER), points_db: Boolean(env.DB) };
  if (env.POKER) {
    try {
      const stub = env.POKER.get(env.POKER.idFromName('main'));
      const r = await stub.fetch('https://poker.internal/ws');
      out.table_status = r.status; // 426 = the table answered (it only talks over websockets)
      out.table_says = (await r.text()).slice(0, 80);
    } catch (e) { out.table_error = String((e && e.message) || e).slice(0, 300); }
  }
  return new Response(JSON.stringify(out, null, 2), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

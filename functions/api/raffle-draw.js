// POST /api/raffle-draw  -> draws the winner of the raffle week that just ended. (Cloudflare Pages Function)
// Anyone can press the button, but it can't be rigged or re-rolled:
//  - the winner comes from the week's tickets + the public drand number made right after the week ended,
//    so every press gives the same winner, and nobody (not even tzbetz) could know it in advance;
//  - the result is saved in the RAFFLE storage, so later presses just show the saved winner.
import { CONFIG, lastEndedWeek, weekInfo, ticketList, pickFromSeed, pickTicket, drandRoundAfter, drandRandomness, getRoobetPlayers, mask } from '../../lib/core.js';

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

// What the page gets back: the winner's name, and everyone else's names hidden for the spinning reel.
function forPage(rec) {
  const d = rec.draws[rec.draws.length - 1];
  return {
    label: rec.label, prize: rec.prize, winner: d.winner, ticket: d.ticket, total: d.total, playersInDraw: d.playersInDraw, at: d.at,
    proof: d.round ? { round: d.round, randomness: d.randomness } : null,
    reel: rec.players.map((p) => ({ name: mask(p.username), tickets: p.tickets })),
  };
}

export async function onRequestPost({ env }) {
  if (!env.RAFFLE) return json({ error: 'The raffle draw is not set up yet (RAFFLE storage missing in Cloudflare settings)' }, 503);
  const now = new Date();
  const w = lastEndedWeek(now);
  const info = weekInfo(w);
  if (info.id < (env.FIRST_DRAW_WEEK || CONFIG.firstDrawWeek)) return json({ error: 'No raffle week is waiting to be drawn' }, 409);
  try {
    const savedRaw = await env.RAFFLE.get('raffle:' + info.id);
    if (savedRaw) { const rec = JSON.parse(savedRaw); if (rec.draws && rec.draws.length) return json({ draw: forPage(rec), already: true }); }

    const players = ticketList(await getRoobetPlayers(env, w.start, w.end));
    if (!players.length) return json({ error: 'No tickets this week' }, 409);

    let pick, round = null, randomness = null;
    try {
      round = drandRoundAfter(w.end);
      randomness = await drandRandomness(round);
      pick = pickFromSeed(players, randomness);
    } catch (e) {
      round = null; randomness = null;
      pick = pickTicket(players); // drand unreachable: fall back to a secure random pick, saved once like normal
    }
    const rec = {
      id: info.id, label: info.label, number: w.number, start: w.start.toISOString(), end: w.end.toISOString(),
      prize: CONFIG.rafflePrize, players, totalTickets: players.reduce((s, p) => s + p.tickets, 0),
      draws: [{ ...pick, at: now.toISOString(), round, randomness }],
    };
    await env.RAFFLE.put('raffle:' + info.id, JSON.stringify(rec));
    await env.RAFFLE.put('raffle:latest', info.id);
    return json({ draw: forPage(rec), already: false });
  } catch (e) {
    return json({ error: 'Could not draw right now, try again in a minute' }, 503);
  }
}

export async function onRequestGet({ env }) {
  // Replay: the saved draw for the week that just ended (or 404 if it hasn't been drawn).
  if (!env.RAFFLE) return json({ error: 'not set up' }, 503);
  const info = weekInfo(lastEndedWeek(new Date()));
  const raw = await env.RAFFLE.get('raffle:' + info.id);
  const rec = raw ? JSON.parse(raw) : null;
  if (!rec || !rec.draws || !rec.draws.length) return json({ error: 'not drawn yet' }, 404);
  return json({ draw: forPage(rec), already: true });
}

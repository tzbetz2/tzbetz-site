// GET /api/data  -> everything the page needs, with player names partly hidden. (Cloudflare Pages Function)
import { CONFIG, monthWindow, weekWindow, lastEndedWeek, weekInfo, mask, getRoobetPlayers, getSheetTab, rankSupporters, rankClippers, latestWinners, getLive, pointsOpen, clipsOpen, clipWeek } from '../../lib/core.js';
import { clipBoard } from '../../lib/clips.js';
import { monthBoard } from '../../lib/accounts.js';

export async function onRequestGet({ env }) {
  const now = new Date();
  const month = monthWindow(now);
  const week = weekWindow(now);
  const siteBoard = pointsOpen(now) && Boolean(env.DB); // from Jan 1 the points board reads approved points from the site's own database
  const siteClips = clipsOpen(now) && Boolean(env.DB); // the clip board reads the site's own clips from its start date
  const out = {
    updatedAt: now.toISOString(),
    month: { start: month.start.toISOString(), end: month.end.toISOString() },
    week: { start: week.start.toISOString(), end: week.end.toISOString(), number: week.number, paused: week.paused },
    prizes: { roobet: CONFIG.roobetPrizes, supporters: CONFIG.supporterPrizes, clippers: CONFIG.clipperPrizes, raffle: CONFIG.rafflePrize },
    clipFormUrl: env.CLIP_FORM_URL || '',
    roobet: null, raffle: null, supporters: null, clippers: null, winners: null, live: { kick: false, twitch: false },
    problems: [],
  };

  const [monthly, weekly, sup, clips, wins, live] = await Promise.allSettled([
    getRoobetPlayers(env, month.start, month.end),
    week.paused ? Promise.resolve(null) : getRoobetPlayers(env, week.start, week.end),
    siteBoard ? monthBoard(env, CONFIG.supporterPrizes.length + 5, now) : getSheetTab(env, 'Supporters'),
    siteClips ? Promise.all([clipBoard(env, clipWeek(now).id), clipBoard(env, clipWeek(new Date(clipWeek(now).start.getTime() - 3600000)).id)]) : getSheetTab(env, 'Clips'),
    getSheetTab(env, 'Winners'),
    getLive(env),
  ]);

  if (monthly.status === 'fulfilled') {
    out.roobet = {
      players: monthly.value.length,
      top: monthly.value.slice(0, CONFIG.roobetPrizes.length).map((p) => ({ name: mask(p.username), weighted: p.weighted, wagered: p.wagered, rankImage: p.rankImage })),
    };
    const first = CONFIG.milestones[0].at;
    const ms = monthly.value.filter((p) => p.weighted > 0);
    out.milestones = {
      tiers: CONFIG.milestones,
      players: ms.length,
      reached: CONFIG.milestones.map((t) => ms.filter((p) => p.weighted >= t.at).length),
      list: ms.slice(0, 150).map((p) => ({ name: mask(p.username), v: Math.round(p.weighted), rankImage: p.rankImage })),
      min: first,
    };
  } else out.problems.push(monthly.reason.message);

  if (week.paused) out.raffle = { paused: true, totalTickets: 0, players: 0 };
  else if (weekly.status === 'fulfilled') {
    const holders = weekly.value
      .map((p) => ({ name: mask(p.username), tickets: Math.floor(p.weighted / CONFIG.ticketEvery) }))
      .filter((p) => p.tickets > 0)
      .sort((a, b) => b.tickets - a.tickets);
    out.raffle = { totalTickets: holders.reduce((s, p) => s + p.tickets, 0), players: holders.length, list: holders.slice(0, 50) };
  } else if (monthly.status === 'fulfilled') out.problems.push(weekly.reason.message);

  if (sup.status === 'fulfilled') {
    if (siteBoard) out.supportersWaiting = sup.value.filter((r) => !r.eligible).slice(0, 5).map((r) => ({ name: r.name, points: r.points, need: r.need }));
    out.supporters = siteBoard
      ? sup.value.filter((r) => r.eligible).slice(0, CONFIG.supporterPrizes.length).map((r) => ({ name: r.name, points: r.points }))
      : rankSupporters(sup.value).slice(0, CONFIG.supporterPrizes.length).map((r) => ({ name: mask(r.name), points: r.points }));
  } else out.problems.push(sup.reason.message);

  if (clips.status === 'fulfilled') {
    if (siteClips) {
      const cw = clipWeek(now), lw = clipWeek(new Date(cw.start.getTime() - 3600000));
      const strip = (l) => l.map((r) => ({ name: r.name, points: r.points, clips: r.clips }));
      out.clippers = strip(clips.value[0]);
      out.clipWeeks = { now: { label: cw.label, list: out.clippers }, last: { label: lw.label, list: strip(clips.value[1]) } };
    } else out.clippers = rankClippers(clips.value).slice(0, CONFIG.clipperPrizes.length);
  } else out.problems.push(clips.reason.message);

  if (wins.status === 'fulfilled') out.winners = latestWinners(wins.value);

  // Raffle draw: the week that just ended is either waiting for its DRAW WINNER press, or already drawn.
  try {
    const last = weekInfo(lastEndedWeek(now));
    if (last.id >= (env.FIRST_DRAW_WEEK || CONFIG.firstDrawWeek)) {
      const rec = env.RAFFLE ? JSON.parse((await env.RAFFLE.get('raffle:' + last.id)) || 'null') : null;
      const d = rec && rec.draws && rec.draws[rec.draws.length - 1];
      if (d) out.lastRaffle = { label: rec.label, prize: rec.prize, winner: d.winner, ticket: d.ticket, total: d.total, at: d.at };
      else out.pendingDraw = { label: last.label, prize: CONFIG.rafflePrize, ready: Boolean(env.RAFFLE) };
    }
    if (!out.lastRaffle && env.RAFFLE) {
      const id = await env.RAFFLE.get('raffle:latest');
      const rec = id && id !== last.id ? JSON.parse((await env.RAFFLE.get('raffle:' + id)) || 'null') : null;
      const d = rec && rec.draws && rec.draws[rec.draws.length - 1];
      if (d) out.lastRaffle = { label: rec.label, prize: rec.prize, winner: d.winner, ticket: d.ticket, total: d.total, at: d.at };
    }
  } catch (e) {}
  if (live.status === 'fulfilled') out.live = live.value;

  out.problems = [...new Set(out.problems)];
  return new Response(JSON.stringify(out), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60, s-maxage=120' },
  });
}

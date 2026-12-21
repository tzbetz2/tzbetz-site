# tzbetz-poker

The live Texas Hold'em table for tzbetz.net. It runs as its own small Cloudflare Worker with a Durable Object (free plan), and the tzbetz.net site connects to it.

- `src/engine.js` – the poker rules (dealing, betting, side pots, showdown, timers). Runs only on the server.
- `src/index.js` – the live table: player connections, seats, host controls, and TZBETZ points buy-ins and cash-outs (D1 database `tzbetz-points`).
- `wrangler.toml` – Cloudflare settings. `workers_dev = false`, so the worker has no public address; only the tzbetz.net site can reach it.

## One-time setup

1. Put your D1 database ID in `wrangler.toml` (`database_id`). Find it in Cloudflare: Storage & Databases → D1 → tzbetz-points.
2. Cloudflare → Workers & Pages → Create → Import a repository → pick `tzbetz-site`. Name it `tzbetz-poker`, set the root directory to `poker`, then deploy.
3. In the Pages project (tzbetz-site) → Settings → Bindings → Add → Durable Object namespace. Variable name `POKER`, namespace `tzbetz-poker_PokerTable`. Save, then redeploy the site.

## Rules in short

- Up to 10 seats. The host (tzbetz) opens the table with free chips or TZBETZ points, picks the blinds and buy-in (minimum 100), and can pause, change blinds, kick and close.
- Hands deal by themselves when 2+ players are seated.
- Points tables use this month's balance. The buy-in comes off when you sit, and your chips come back when you stand up. Points tables close by themselves when a new month starts.
- 2 timeouts in a row = sitting out. Out of chips for 3 minutes = stood up.

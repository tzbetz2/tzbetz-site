# TZBETZ site

One-page leaderboard site for code TZBETZ on Roobet. Runs on Cloudflare Pages (free plan).

## What's in here

- `public/index.html` – the page (desktop and phone layouts)
- `public/roobet-logo.png` – the faded logo behind the headline
- `functions/api/data.js` – gives the page the leaderboard, raffle, points, clipping, winners and live status
- `functions/api/rank.js` – the "Find your rank" search
- `lib/core.js` – prizes, dates and the Roobet + Google Sheet connections (prize amounts live at the top of this file)

## Cloudflare Pages build settings

- Framework preset: **None**
- Build command: *(leave empty)*
- Build output directory: **public**

## Settings to add (Pages project → Settings → Variables and Secrets)

| Name | What to put | Type |
|---|---|---|
| `ROOBET_TOKEN` | Your Roobet affiliate API token (use a fresh one) | Secret |
| `ROOBET_USER_ID` | Your Roobet user ID | Text |
| `SHEET_ID` | The long ID from your Google Sheet's link, between `/d/` and `/edit` | Text |
| `CLIP_FORM_URL` | Link to a Google Form where clippers send their X links (optional) | Text |
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | From dev.twitch.tv, only for the Twitch LIVE badge (optional) | Secret |

Never put the token in a file or a chat. It only goes in these settings.

## How the numbers work

- Roobet race: this calendar month in UTC (1st 00:00 to next 1st), ranked by weighted wager, top 15 paid.
- Raffle: Monday 00:00 UTC to next Monday, 1 ticket per $100 weighted wager.
- Points, Clipping, Winners: read from the Google Sheet tabs Supporters, Clips and Winners, refreshed every couple of minutes.
- Player names show partly hidden (Gambler123 → Ga•••3).

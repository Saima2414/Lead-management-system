# Automated Lead Management & Email Tracking System

A working full-stack system: a lead capture form stores submissions, fires off
a personalized auto-email with a tracking pixel + trackable link, and an
analytics dashboard shows opens/clicks in real time.

## Technologies Used
- **Backend:** Node.js + Express
- **Database:** SQLite via Node's built-in `node:sqlite` module (no native
  build step — works out of the box on any Node 22.5+ host, including free
  hosting tiers)
- **Email:** Nodemailer (Gmail SMTP)
- **Frontend:** Plain HTML/CSS/JS (no framework, fast to load, zero build
  step)
- **Bonus AI feature:** Rule-based keyword classifier (category + priority)
  — no external API key required, but easy to swap for an LLM call if you
  have an API key.

## Architecture

```
[Lead Form] --POST /api/leads--> [Express API]
                                      |
                                      ├─ saves lead -> leads table (SQLite)
                                      ├─ classifies requirement (category + priority)
                                      ├─ creates a unique tracking_id -> email_tracking table
                                      └─ sends personalized email (Nodemailer)
                                           - contains open-tracking pixel (1x1 png)
                                           - contains a trackable "Learn more" link

[Email opened]  --GET /track/open/:id.png--> marks opened=1, opened_at
[Link clicked]  --GET /track/click/:id-->     marks clicked=1, redirects to real URL

[Dashboard] --GET /api/stats--> aggregates totals, open rate %, click rate %
```

### Database schema
- `leads` — stores **only** user-submitted data: name, email, phone,
  company, requirement, plus the auto-generated category/priority and a
  timestamp.
- `email_tracking` — one row per email sent: a unique `tracking_id`,
  `sent_at`, `opened` / `opened_at`, `clicked` / `clicked_at`, and the real
  destination URL.

## How Tracking Works

**Open tracking:** Every email embeds an invisible 1x1 pixel image
(`<img src=".../track/open/<id>.png">`). When the recipient's email client
loads images (most clients do this automatically), it hits that URL, which
flips `opened = 1` for that tracking ID. The route returns a real (tiny)
transparent PNG so the email renders normally.

**Click tracking:** The "Learn more" button doesn't link directly to the
destination — it links to `/track/click/<id>`. That route logs the click
(`clicked = 1`), then issues a 302 redirect to the actual target URL. This
is the same pattern services like Mailchimp use.

**Dashboard:** `/api/stats` aggregates everything live from the database
(no caching), so the dashboard auto-refreshes every 5 seconds and always
reflects current totals: total leads, emails sent, opens, open rate, clicks,
click rate.

## Running Locally

```bash
npm install
cp .env.example .env   # fill in EMAIL_USER / EMAIL_PASS (Gmail App Password)
npm start
```
Visit `http://localhost:3000` for the form and `http://localhost:3000/dashboard.html`
for the dashboard.

If `EMAIL_USER`/`EMAIL_PASS` aren't set, the app still works fully — it just
logs the email HTML to the console instead of sending it, so you can test
the rest of the pipeline without setting up SMTP first.

## Deploying

This app auto-detects its environment:
- If a `POSTGRES_URL` / `DATABASE_URL` env var is present, it uses **Postgres** (required on Vercel, since serverless functions don't have a persistent filesystem).
- Otherwise it uses Node's built-in **SQLite** (zero setup — fine for local dev or always-on hosts like Render).

### Option A: Vercel (serverless)

1. **Push to GitHub** (see steps above).
2. Go to [vercel.com](https://vercel.com) → **Add New → Project** → import your GitHub repo. Vercel will detect `vercel.json` automatically — no extra config needed.
3. **Before clicking Deploy**, add a Postgres database:
   - In the project → **Storage** tab → **Create Database** → **Postgres** (Neon, free tier) → Connect it to this project.
   - This automatically sets `POSTGRES_URL` (and a few related env vars) for you.
4. Go to **Settings → Environment Variables** and add:
   - `EMAIL_USER` → your Gmail address
   - `EMAIL_PASS` → Gmail App Password ([myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords))
   - `LEARN_MORE_URL` → any real destination URL for the "Learn more" link
   - `BASE_URL` → leave blank for now
5. Click **Deploy**. Once live, copy your URL (e.g. `https://your-app.vercel.app`).
6. Go back to **Environment Variables**, set `BASE_URL` to that exact URL, then **Redeploy** (Deployments tab → ⋯ → Redeploy). This step matters — without it, tracking links inside emails will point to the wrong place.

### Option B: Render (always-on server, simplest)

1. Push to GitHub.
2. [render.com](https://render.com) → **New → Web Service** → connect the repo.
3. Build Command: `npm install` | Start Command: `npm start`.
4. Add env vars: `BASE_URL` (your Render URL), `EMAIL_USER`, `EMAIL_PASS`, `LEARN_MORE_URL`.
5. Deploy — live in ~2 minutes. No database setup needed; SQLite just works here since Render keeps the server running continuously.

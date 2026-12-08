# Metricook

Self-hosted social media scheduler, publisher and analytics, in the style of Metricool and Buffer.
Plain Node.js 22, **zero npm dependencies**, SQLite built in.

## What works

| Area | Status |
|---|---|
| Accounts, sign-in, multiple brands (workspaces) | Done |
| Composer: one text for all networks, per-network custom text, live character counters, per-network previews, image upload with alt text | Done |
| Validation against each network's limits before scheduling | Done |
| Publish now, schedule for a time, save drafts, Buffer-style queue with weekly time slots per brand time zone | Done |
| Calendar (month/week), drag a post to another day to reschedule | Done |
| Background publisher: retries with backoff (1, 5, 15, 60 min) on 429/5xx, stops on auth errors and flags the account, never re-sends a post that might already be live | Done |
| Analytics: likes, reposts, replies, views per post, follower history, engagement by network, top posts, best-time-to-post heatmap, CSV export | Done |
| AI: "Adapt with AI" rewrites the text for each network with Claude (needs `ANTHROPIC_API_KEY`), output checked against the limit | Done |
| Sandbox: a mock server that copies each platform's API, so you can try everything without real accounts | Done |

### Networks

| Network | Post text | Images | Metrics | Works on your own account without app review |
|---|---|---|---|---|
| Bluesky | ✅ (links + hashtags clickable) | ✅ up to 4 | ✅ | Yes (app password) |
| Mastodon | ✅ | ✅ up to 4 | ✅ | Yes (access token) |
| Telegram channel | ✅ | ✅ up to 10 | followers only | Yes (bot token) |
| X (Twitter) | ✅ | not yet | ✅ (costs money per read) | Yes, paid pay-per-use API |
| LinkedIn profile | ✅ | not yet | needs review | Yes (Share on LinkedIn product) |
| Facebook Page | ✅ | ✅ up to 10 | ✅ | Yes, for Pages you admin, in development mode |
| Instagram business | ✅ (image required) | ✅ up to 10 (JPEG) | ✅ | Yes, in development mode; needs a public `PUBLIC_URL` |
| TikTok, YouTube, Pinterest, Threads, Google Business | planned | | | No: platform review first |

## How it was tested

`npm test` runs 12 tests. The end-to-end tests drive the real API against the mock platforms: connect all 7 networks, reject bad credentials (including a wrong X OAuth signature), validate limits, publish text and images to all 7, retry on 500, stop on 401, schedule and queue, refresh metrics, export CSV, and check that one user cannot read or change another user's data. The X OAuth 1.0a signer is checked against the official example from X's docs.

**Not yet tested against the live networks.** The build machine had no access to them. The connectors follow each platform's documented API, but the first real post on each network is the true test. If one fails, the error from the network is shown on the post.

## Run it

```bash
# Try everything with fake networks (sandbox):
npm run dev          # app on http://localhost:3000, mock platforms on :4010
# In Accounts, pick a network → "Fill demo credentials" → Connect.

# Real use:
cp .env.example .env # set PUBLIC_URL and APP_SECRET
npm start

npm test             # 12 tests
```

Docker: `docker build -t metricook . && docker run -p 3000:3000 -v metricook-data:/data -e PUBLIC_URL=https://your.domain metricook`

## Security notes

- Passwords: scrypt. Sessions: random token, stored hashed, HttpOnly + SameSite cookie, Secure on HTTPS.
- Platform tokens: AES-256-GCM at rest, never returned by the API.
- CSRF: every state-changing call needs a custom header that cross-site pages can't send.
- Every query is scoped to the signed-in user's brands (tested).
- Uploads are checked by file signature, not by name; stored under random names.
- Mastodon instance URLs are checked against private network addresses (SSRF). Known gap: DNS rebinding.
- CSV export escapes formula cells. Strict Content-Security-Policy.
- Only the first person can sign up unless `ALLOW_SIGNUP=1`.

## Layout

```
src/server.js          entry point
src/api.js             REST API
src/scheduler.js       publisher + metrics worker
src/providers/*.js     one file per network
src/ai.js              Claude rewriter
mock/server.js         sandbox copies of the platform APIs
public/                web app (no build step)
test/                  tests
```

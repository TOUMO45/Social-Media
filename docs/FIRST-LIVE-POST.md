# Your first live post on X and LinkedIn

Everything below happens on your own developer accounts. Metricook can't do these steps for you.
Budget about 30 minutes for X and 20 for LinkedIn.

## 0. Decide where Metricook runs

The "Log in with…" buttons send you to X or LinkedIn and back to Metricook, so both platforms need
to know Metricook's address (the **callback URL**).

| You run it… | `PUBLIC_URL` | X callback URL | LinkedIn redirect URL |
|---|---|---|---|
| On your computer | `http://localhost:3000` | `http://localhost:3000/api/oauth/x/callback` | `http://localhost:3000/api/oauth/linkedin/callback` |
| On a server | `https://your.domain` | `https://your.domain/api/oauth/x/callback` | `https://your.domain/api/oauth/linkedin/callback` |

The callback URL must match **exactly**: same scheme, host, port and path. If a platform refuses a
`localhost` address, deploy first or use the "paste keys" option, which needs no callback.

## 1. X (Twitter)

1. Go to the X developer console (developer.x.com), sign in with the X account you want to post from, and create a **Project** and an **App**.
2. Add credit under billing. X now charges per request (pay-per-use), so posting fails with a payment error until there is a balance. Check the current price per post in the console.
3. In the App, open **User authentication settings** → Set up:
   - App permissions: **Read and write**
   - Type of App: **Web App, Automated App or Bot** (this gives you a Client Secret)
   - Callback URI: your X callback URL from the table above
   - Website URL: any page about your project (required by the form)
4. Open **Keys and tokens** and copy the **OAuth 2.0 Client ID** and **Client Secret**.
5. Put them in Metricook's `.env`, then restart:
   ```
   PUBLIC_URL=http://localhost:3000
   X_CLIENT_ID=...
   X_CLIENT_SECRET=...
   ```
6. In Metricook: **Accounts → X → Log in with X**. Approve on X. You land back on Accounts with "Connected @you".
7. Click **+ Create post**, pick only your X account, write one line, and click **Publish now**.
   Then try one with an image.

**Alternative without a callback (paste keys):** in Keys and tokens, after setting permissions to Read
and write, generate the **API Key and Secret** and the **Access Token and Secret**, then paste all four
in Accounts → X. Regenerate the access token if you changed permissions after creating it.

**If it fails**, the post shows X's exact error. The common ones:
- `401` or "Unauthorized": the callback URL doesn't match, or the access token was made before Read and write was set.
- `402`/`403` with a payment or credits message: add credit.
- `403` "not permitted": the app is missing Read and write, or the `media.write` scope (log in again).
X login sessions last 2 hours and Metricook refreshes them on its own. If X ever stops accepting the refresh, click **Log in again**.

## 2. LinkedIn (your personal profile)

1. Go to linkedin.com/developers → **Create app**. LinkedIn requires a LinkedIn **Page** to attach the app to. Any page you admin works, and you can create one in a minute.
2. In the app's **Products** tab, add **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect**. Both are self-serve and normally approved instantly.
3. In the **Auth** tab:
   - Copy the **Client ID** and **Primary Client Secret**
   - Under **Authorized redirect URLs**, add your LinkedIn redirect URL from the table above
   - Check that the scopes `openid`, `profile` and `w_member_social` are listed
4. Put them in `.env`, then restart:
   ```
   LINKEDIN_CLIENT_ID=...
   LINKEDIN_CLIENT_SECRET=...
   ```
5. In Metricook: **Accounts → LinkedIn → Log in with LinkedIn**, then approve.
6. Publish a one-line test post, then one with an image, then one with 2 or more images.

LinkedIn logins last **60 days** and standard apps get no refresh token. Accounts shows how many days are left. When it runs out, click **Log in again**.

**Company Pages and LinkedIn analytics** need LinkedIn's **Community Management API**, which requires a
review and a registered business. Personal-profile posting above doesn't.

**If it fails:**
- "redirect_uri does not match": the URL in the Auth tab must match exactly.
- `401`: the token expired, so log in again.
- `403` "ACCESS_DENIED": the **Share on LinkedIn** product isn't added yet.
- `426`: LinkedIn retired the API version. Set `LINKEDIN_VERSION` in `.env` to a newer month (YYYYMM) from LinkedIn's versioning page.

## 2b. Inbox permissions (optional)

The inbox reads what each login already allows. X mentions need `tweet.read` and `users.read` (already asked). Facebook comments need `pages_read_user_content` and `pages_manage_engagement` on the Page token; Instagram comments need `instagram_manage_comments`. LinkedIn and TikTok do not open comments to third-party apps without partner approval, so they are not in the inbox.

## 2c. YouTube and TikTok (when you're ready)

- **YouTube:** Google Cloud console → new project → enable *YouTube Data API v3* → OAuth consent screen (External, add yourself as a test user) → Credentials → OAuth client ID (Web application) with redirect URI `PUBLIC_URL/api/oauth/youtube/callback`. Put the ID and secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Until Google audits the project, uploaded videos stay private.
- **TikTok:** developers.tiktok.com → create an app → add *Login Kit* and *Content Posting API* (Direct Post) → redirect URI `PUBLIC_URL/api/oauth/tiktok/callback`. Put the client key and secret in `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET`. Until TikTok approves the audit, every post is private (SELF_ONLY). TikTok needs a public HTTPS `PUBLIC_URL` for the redirect.

## 3. Where to get help from the platforms

- **X:** the developer community forum (devcommunity.x.com) and the support links inside the developer console.
- **LinkedIn:** the support link on linkedin.com/developers, and the Microsoft Learn LinkedIn API docs (learn.microsoft.com/linkedin).

## 4. Tell me what happened

Send me the error text from the failed post (Posts → Failed) and I'll fix the connector. The first real post on each network is the true test, because the build machine couldn't reach X or LinkedIn.

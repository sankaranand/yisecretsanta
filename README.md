# Chris Mother Chris Child: Yi Puducherry

A small installable web app (PWA) for the Yi Puducherry Christmas gift exchange.

- **Hosting:** Cloudflare Pages (free) serves the app. Supabase (free) handles login, data and rules.
- **Email:** Amazon SES via `yi@mail.pulsebay.in`, for login codes and notifications.
- **Cost:** ₹0 at this scale.

## What's in this folder

| Path | What it is |
|---|---|
| `public/` | The app. Cloudflare Pages serves this folder. |
| `public/config.js` | The only file you edit: your Supabase URL and anon key. |
| `supabase/schema.sql` | The whole database: tables, security rules, draw logic. Run it once. |
| `supabase/functions/notify/index.ts` | Email notifications (new registration, approval, draw done, new message). |
| `supabase/email-template-login-code.html` | Login-code email to paste into Supabase. |
| `tests/` | Database tests used during development (optional). |

---

## Setup (about 30 minutes)

### 1. Create the Supabase project
1. Go to supabase.com and create a free account. Create a **New project**.
   - Name: `yi-santa`
   - Region: **Mumbai (ap-south-1)**
   - Save the database password somewhere safe.
2. Wait about 2 minutes until the project is ready.

### 2. Create the database
1. Open `supabase/schema.sql`. Near the top, check that the super admin email is the one you'll log in with (`hello@sankaranand.com`).
2. In Supabase, go to **SQL Editor → New query**. Paste the whole file and click **Run**. You should see "Success".
3. The first game is created already: entries close 10 Dec 11:59 pm, draw 11 Dec, Christmas lunch 27 Dec 12:30 pm, budget ₹1,000–₹10,000. You can change all of these later in the app's **Admin → Settings**.

### 3. Login emails through SES
In Supabase → **Authentication**:

1. **Sign In / Providers → Email:**
   - Keep Email enabled and **Confirm email** on.
   - Set **Email OTP length** to 6 and **Email OTP expiration** to 3600.
2. **Emails → SMTP Settings:** turn on **Enable custom SMTP**.
   - Sender email: `yi@mail.pulsebay.in`
   - Sender name: `Yi Puducherry`
   - Host: `email-smtp.<your-ses-region>.amazonaws.com`. Use the region where `mail.pulsebay.in` is verified.
   - Port: `465`
   - Username and password: your SES SMTP credentials.
3. **Emails → Templates:**
   - Open **Magic Link**. Set the subject to `Your Chris Mother Chris Child login code`.
   - Paste the contents of `supabase/email-template-login-code.html` as the body.
   - Do the same for **Confirm signup**.
   - The `{{ .Token }}` in the template is what makes Supabase send a 6-digit code instead of a link. A code works better in an installed app on iPhone.
4. **Rate Limits:** raise "emails sent per hour" to 100 or more, so many members can register at once.
5. **URL Configuration:** set **Site URL** to your Cloudflare address from step 6, e.g. `https://yi-santa.pages.dev`.

### 4. Email notifications (Edge Function)
1. Supabase → **Edge Functions → Deploy a new function → Via editor**. Name it **`notify`**.
2. Replace the sample code with `supabase/functions/notify/index.ts` and click **Deploy**.
3. Go to **Edge Functions → Secrets** and add:

| Name | Value |
|---|---|
| `SMTP_HOST` | `email-smtp.<your-ses-region>.amazonaws.com` |
| `SMTP_USER` | SES SMTP username |
| `SMTP_PASS` | SES SMTP password |
| `MAIL_FROM` | `Yi Chris Mother Chris Child <yi@mail.pulsebay.in>` |
| `APP_URL` | `https://yi-santa.pages.dev` (your real address) |

The app works without this step; members just won't get notification emails. Login codes still work, because step 3 handles those.

### 5. Connect the app to Supabase
1. Supabase → **Project Settings → API Keys**. Copy the **Project URL** and the **anon / publishable** key.
2. Paste both into `public/config.js`.
3. Never use the `service_role` or secret key here.

### 6. Put the app online (Cloudflare Pages, from GitHub)
1. Go to dash.cloudflare.com and choose **Workers & Pages → Create → Pages → Connect to Git**.
2. Authorise GitHub and pick **sankaranand/yisecretsanta**.
3. Use these build settings:
   - Production branch: `main`
   - Framework preset: **None**
   - Build command: *(leave empty)*
   - Build output directory: `public`
4. Click **Save and Deploy**. Your app goes live at `https://<project-name>.pages.dev`.
5. If your address is different from `yi-santa.pages.dev`, update **Site URL** (step 3) and **APP_URL** (step 4).

Every push to `main` redeploys the app automatically.

### 7. First login and launch
1. Open the app and log in with `hello@sankaranand.com`. You become super admin automatically and skip approval.
2. Check **Admin → Settings**: dates, event name, venue and budget.
3. Share the link in the Yi group. Ask members to open it and use **Add to Home Screen**.
4. New sign-ups appear under **Admin → Members → Waiting for approval**. You get an email for each one.

---

## Running the game

| When | What you do |
|---|---|
| Until 10 Dec | Approve members as they register. Members join and add up to 5 wishes. They can withdraw any time before the draw. |
| 11 Dec | **Admin → Draw → Draw now.** Entries and withdrawals close, and everyone gets an email. If you click it by mistake, **Undo draw** works until the first message is sent. |
| 11–27 Dec | Members see their Chris Child and message their Chris Child and Chris Mother anonymously. If someone drops out: **Admin → Members → Remove from game**. Their Chris Mother takes over their Chris Child, and nobody else's pairing changes. |
| 27 Dec | **Admin → Pairings:** turn off blind mode, then **Print** the list for the reveal. |
| After the event | **Admin → Settings → Mark game complete.** Next year, use **Start new game** there. Members stay registered. |

**Blind mode.** You are both admin and player, so blind mode is on by default and hides all pairings from you. This includes reported messages that involve you. Every new super admin starts with blind mode on.

**Message privacy.** Organisers can't read messages. They see a message only if the person who received it taps **Report**. They can then see who sent it and hide it.

**Late joiners.** Adding someone after the draw would mean changing at least one existing pairing, so entries stay closed once the draw is done.

---

## How the secret is protected
- The browser never reads tables directly. Every table is locked, and the app can only call database functions that check who is asking.
- No function ever returns a member's Chris Mother, by name or by id. When a member writes to their Chris Mother, the database works out who that is on its own side.
- Notification emails say "your Chris Mother" or "your Chris Child", never a name.
- Directory and wishlists show names only. Emails and mobile numbers are visible to super admins only.

## Free-plan notes
- **Supabase pauses a free project after about a week with no use.** During December it stays active. Before next season, open the Supabase dashboard and click **Resume project**. Your data is kept.
- **Cloudflare Pages:** static hosting is free with no traffic limit.

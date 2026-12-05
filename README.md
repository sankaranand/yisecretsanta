# Yi Puducherry Christmas Draw

A small, installable member PWA for the Yi Puducherry Christmas child draw. The website is a static Vite build; Supabase provides email verification, sign-in, Postgres and access control. Cloudflare Pages can host the built app. AWS SES is configured as Supabase Auth's custom SMTP sender.

## Local setup

1. Create a Supabase project and apply the SQL files in `supabase/migrations/` in filename order. If the initial migration is already applied, apply `202612050002_open_optin_now.sql` to remove the old December 6 opt-in gate.
2. In Supabase Authentication → Email Templates, set both **Confirm signup** and **Magic Link** email bodies to include `{{ .Token }}`. Supabase then sends a 6-digit code, which members enter in the app. Keep email confirmation enabled.
3. Configure custom SMTP with your AWS SES SMTP endpoint, SMTP username/password for the same AWS region, and a verified sender address. SES must have production access in that region to email unverified recipient addresses. Keep credentials in Supabase's Auth settings; do not add them to this repository.
4. Create `.env` from `.env.example` and set `VITE_SUPABASE_URL` and the public anon/publishable key. The public key is intended for the browser; never use the service-role key here.
5. Install dependencies and run `npm run dev`.
6. Register the initial super-admin account in the app and verify its email. Then run this one-time statement in Supabase SQL Editor, replacing the email:

   ```sql
   update public.profiles p
   set role = 'super_admin'
   from auth.users u
   where u.id = p.id and u.email = 'YOUR_EMAIL_ADDRESS' and u.email_confirmed_at is not null;
   ```

After that, super admins can promote other verified accounts in the admin screen.

## Cloudflare Pages

- Build command: `npm run build`
- Build output directory: `dist`
- Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as Pages build environment variables.
- Deploy the `dist` output. OTP verification happens in the page where the member requested the code, so members do not need to follow a redirect link.

## Product rules implemented

- Members can opt in immediately and withdraw until the super admin starts the draw. The draw action and participation changes serialize on the game row; after the draw starts, participation locks.
- The manual draw creates a one-to-one cycle, so each participant gives to one person, receives from one person, and never draws themselves. At least two participants are required.
- Participants see only their assigned Christmas child. The database does not return the identity of the member assigned to them, including through the anonymous message feature.
- Member-facing message RPCs omit sender identity. Recipients see only the note; super admins can see sender, recipient and message text.
- The app never reveals who drew a participant. Pairings are visible only to super admins for event administration; the reveal is in person.
- Wishlists are optional, limited to five entries and become read-only once the draw begins.

## Before launch

Set the event dates in the admin screen, verify the SES sender and production status, test email confirmation with a real member address, and review Supabase Auth redirect URLs. The app currently has no live Supabase project configured.

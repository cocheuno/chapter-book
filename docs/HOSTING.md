# Hosting Chapter Book (Neon + Vercel)

Step 2 of the accepted review. Operators are invite-only first. Secrets stay in the host environment, never in git. See `docs/PRIVACY.md`.

## What you are standing up

| Piece | Host |
| --- | --- |
| Public brochure | GoDaddy (`scs-wisconsin-usa.org`) — unchanged |
| Chapter Book | Vercel |
| Postgres | Neon, AWS **US East (Ohio)** or **N. Virginia** |
| DNS later | Cloudflare CNAME for **For Members** — not this step |

## Environment variables (Vercel → Settings → Environment Variables)

The database variables come from Vercel's Neon integration; the others are typed here. See [Preview database and secrets (H1)](#preview-database-and-secrets-h1) for previews.

| Name | Value |
| --- | --- |
| `DATABASE_URL` (and `DATABASE_URL_UNPOOLED`, `PG*`, `POSTGRES_*`) | **Set by the Neon integration** (Vercel → **Storage**). Not typed or edited by hand |
| `BETTER_AUTH_SECRET` | Long random string (32+ bytes). Not the database password. Changing it makes every setup key unreadable, so everyone must enroll in two-step sign-in again. |
| `BETTER_AUTH_URL` | Public origin, currently `https://chapter-book-beryl.vercel.app` (no trailing slash) |
| `PUBLIC_ORIGIN` | **Production and Preview:** the public address of the book, now `https://chapter-book-beryl.vercel.app` (no trailing slash). Used for canonical links and share-card images. Falls back to `BETTER_AUTH_URL`. |
| `VITE_AUTH_ENABLED` | `true` |
| `ALLOW_PREVIEW_MIGRATIONS` | **Preview** only. `off` until H1 step 3; then exactly `on` |
| `PRODUCTION_DB_ENDPOINT` | **Preview** only. Production's Neon endpoint id (`ep-…`); see H1 step 3 |
| `FOUNDER_EMAIL` | **Production** only. The address of the chapter's admin account. Only that address can open an empty hosted book. |
| `GROK_CHROME` | Optional. `off` always turns it off and `on` always turns it on. Unset means off on every Vercel deployment. Keep it set to `off` on Production and Preview. |
| `BOOK_REGISTRATION` | `on` opens in-book registration on this deployment; an admin still turns it on per event. Unset or any other value keeps the register, consent and pay links closed. Set it on Production only when the chapter is ready (see PAYMENTS-RUNBOOK.md). |
| `BROKER_SIGNIN` | Leave unset on Vercel (Production and Preview). Grok's Google/X sign-in service then stays off on a hosted app. Set to `on` only for a deployment that must use it. |
| `CSP_MODE` | Leave unset. The content security policy is enforced. Set to `report` to send it as report-only without a code change. |
| `REQUIRE_TWO_FACTOR` | `on` requires every admin to set up two-step sign-in before using the book. `off` does not. Blank requires it only when `VERCEL_ENV` is `production`. Editors and viewers are never required to set it up. |
| `TURNSTILE_SITE_KEY` | **Production:** the real widget's site key. **Preview:** Cloudflare's test key `1x00000000000000000000AA`. On Production, registration and consent stay closed unless both keys are set. On Preview and locally, no keys means no check. |
| `TURNSTILE_SECRET_KEY` | **Production:** the real widget's secret key. **Preview:** Cloudflare's test key `1x0000000000000000000000000000000AA`. On Production, registration and consent stay closed unless both keys are set. On Preview and locally, no keys means no check. |
| `MAIL_PROVIDER` | **Production** only. `resend` turns email on, together with `RESEND_API_KEY`. Unset keeps every message held. No other deployment sends, whatever it has. See MAIL.md. |
| `RESEND_API_KEY` | **Production** only. A Resend key limited to sending. |
| `CRON_SECRET` | **Production** only. 16 or more letters and digits. Vercel sends it with the daily run that sends waiting mail; without it that run is refused. |
| `MAIL_WEBHOOK_SECRET` | **Production** only. The signing secret (`whsec_…`) of the Resend webhook. Without it, bounce and complaint notices are refused. |
| `STRIPE_WEBHOOK_SECRET` | **Production** only. The signing secret (`whsec_…`) of the Stripe event destination for `/api/stripe/events`. Without it, card payments are marked paid by hand. See PAYMENTS-RUNBOOK.md. |

Do not paste these into GitHub, Slack, or chat.

## Never set these on Vercel

Leave each value blank on Production and Preview.

| Name | Why |
| --- | --- |
| `GROK_GATE_ORIGIN` | The workspace gate. A hosted app must not accept that identity header. |
| `GROK_PROJECT_ID` | Marks the process as a published workspace project. Vercel is not one. |
| `GROK_AUTH_ISSUER` | The broker's address. Hosted sign-in does not use the broker. |
| `GROK_AUTH_CLIENT_ID` | The broker client id. A hosted app must not present one. |
| `GROK_AUTH_CLIENT_SECRET` | The broker client secret. Setting it would open a second sign-in door. |

## After a suspected leak

An admin opens Chapter and presses **Sign out everyone**. Everyone, including that admin, has to sign in again. A browser that is already signed in is refused on its next request, because every request checks the session in the database. The activity log records `sessions_revoked` and the number of sessions removed.

Each Preview build clears the sign-in sessions in its own copy, so reviewers sign in again on every Preview. The same clear deletes every two-step sign-in row and every sign-in limit row, and sets two-step sign-in off for every user, because a Preview copy has its own `BETTER_AUTH_SECRET` and cannot read a setup key from another deployment. A production build never deletes those rows. The clear runs only after the preview database check has already shown the database is not production. A preview that skips migrations does not clear sessions. The "no migrations — nothing to do" path still clears them when that check allowed the database.

## Sign-in protections

Every request checks the session in the database. A signed cookie whose session row is gone is refused at once.

Each address may try to sign in 5 times a minute. Ten wrong passwords in 15 minutes lock that account until those 15 minutes end. The same lock applies when the address is not an operator, so the answer does not say which emails can sign in. An admin's reset link clears the lock.

A Preview copy has the stored text of mail removed. Password hashes stay, so operators can sign in there.

## If the only admin loses the phone and the backup codes

Setting `REQUIRE_TWO_FACTOR=off` on Production and redeploying does not help that sign-in. Two-step sign-in is already on, so the code is still required. Recovery is two statements the owner runs in the Neon SQL editor on the Production branch. Replace the placeholder address with the admin's address:

```sql
delete from "twoFactor" where "userId" = (select id from "user" where email = 'admin@example.com');
update "user" set "twoFactorEnabled" = false where email = 'admin@example.com';
```

The admin then signs in with the password and enrolls again.

## Security headers

Every response sends `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`. A header that is already present is left as it is, including the CORS headers on `/api/public-site`.

When the app is hosted (`VERCEL_ENV` or `BETTER_AUTH_URL` is set), the response also sends `Strict-Transport-Security: max-age=31536000`, `X-Frame-Options: DENY`, and an enforcing `Content-Security-Policy` with `default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; frame-src https://challenges.cloudflare.com; form-action 'self' https://checkout.stripe.com; base-uri 'self'; frame-ancestors 'none'; object-src 'none'`. Grok's workspace preview leaves `BETTER_AUTH_URL` unset and shows the app in an iframe, so those three stay off there. The policy is enforced. `CSP_MODE=report` on Vercel switches it to report-only without a code change. Leave `CSP_MODE` unset normally.

The style allowlist, the class filter, and the stylesheet guard keep editor copy inside its place. The allowlist allows only listed properties and drops any margin whose value is negative, or whose value contains `calc(`, `min(`, `max(`, `clamp(`, or `var(`. The class filter drops tokens that can move or layer content. The stylesheet guard forces static position, no transform, no translate, and no float inside `.announcement-html`. There is no CSS containment. Paths under `/r/` and `/c/` also send `Cache-Control: no-store` when the response has no cache header yet.

Generate a secret locally (do not commit the output):

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Neon

**As built:** the database was created through Vercel's Neon integration, in Vercel-Managed mode. The Neon organization is "Vercel: cocheuno's projects", and the project is `chapter-book-db`. Its settings live in Vercel → **Storage**. The manual steps below are kept for reference only.

1. Sign in at https://console.neon.tech
2. **New project** named `chapter-book`
3. Region: **AWS US East (Ohio)** `aws-us-east-2` (or N. Virginia). Region cannot be moved later.
4. **Connect** → enable **connection pooling** → copy the URI into Vercel as `DATABASE_URL`

Empty Neon is fine. `npm run build` on Vercel runs `scripts/migrate.mjs` and applies `migrations/` to that environment's database. A Preview build skips this unless `ALLOW_PREVIEW_MIGRATIONS=on` and its database is not production's (see H1 step 3 below).

## Vercel

1. Import https://github.com/cocheuno/chapter-book
2. Framework: leave as the repo `vercel.json` (`npm run build`)
3. Add the env vars above
4. Deploy
5. After the first URL exists, set `BETTER_AUTH_URL` to that origin and redeploy if you did not know it yet

The first person to sign in on the **empty** hosted book is founder **admin**. After that, sign-up without the invite token is refused. Use a real operator email there — it lives in Neon, not in git.

## Preview database and secrets (H1)

**How the database is connected.** Vercel's Neon integration (Vercel-Managed) owns `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `PG*`, and `POSTGRES_*`.

- You cannot edit or remove them under Environment Variables.
- They are set for Production, Preview, and Development. Since step 1, each new preview deployment of a branch **other than `main`** gets its own Neon branch's values, for its build and its running site, in place of production's.
- Their settings are in Vercel → **Storage** → `chapter-book-db`.

**Never reset the database password in the Neon Console.** Vercel's copy would not update, and the live site would lose its database until the integration is reconnected. If a reset is ever needed, do it through the integration (Vercel → Storage), or ask Vercel support.

**Where this stands (2026-10-03): H1 is done.** Steps 1–6 are complete.

- A preview of any branch other than `main` gets its own Neon branch, `preview/<git-branch>`, a copy of production. Its build migrates that copy, and its running site reads and writes it. The copy holds real records, which is why step 4 matters.
  - Verified on 2026-10-03: the `claude/chapter-book-review-enhancements-ez1onx` preview logged `[migrate] target: ep-… · VERCEL_ENV=preview` with the copy's endpoint id, and Neon showed only that copy waking up. Production stayed asleep.
- **A preview built from `main` gets no copy.** Its build and its running site both use **production**. Neon never makes a `preview/main` branch.
  - On 2026-10-03, a redeploy of a `main` preview with the old flag-only guard ran `scripts/migrate.mjs` against production. Nothing was applied (`[migrate] up to date.`).
  - The guard now skips such builds with `[migrate] WARNING … production's`.
  - The running app refuses that database too. A server function and sign-in fail with "This preview is not connected to a preview database." and the app does not open a connection. The fix is the same as for the migrator (H1 step 3).
  - **Do not edit content on a preview of `main`: it is the live database.**
- A preview built **before** 2026-10-03 also reads and writes **production**. Do not edit content on one; redeploy it first.
- Vercel redacts full database hosts in build logs (`[REDACTED]`). That is why the migrate line prints only the endpoint id (`ep-…`).

**"Needs Attention" on the database variables.** Vercel marks the integration's password-bearing variables `readable-secret`: anyone with access to the project can read them back.

- They were created on 2026-09-18, after Vercel's April 2026 incident, so that incident did not expose them.
- No password reset is needed.
- `BETTER_AUTH_SECRET` is already stored as Sensitive, with separate values for Production and Preview. Nothing to do there.

Do not paste a password, connection string, or secret into git, GitHub, Slack, or chat.

1. **Turn on Preview Branching.** *Done 2026-10-03.*
   - In Vercel, open **Storage** and click `chapter-book-db`. Open the **Projects** tab.
   - On the `chapter-book` row, click **⋯**. Two choices appear:
     - **Update Project Connection**: click this one.
     - **Remove Project Connection**: never click this one. It takes the database variables away from the live site.
   - The **Update Project Connection** dialog has three parts. There is no "Advanced Options" button.
     - **Environments**: leave **Production**, **Preview**, and **Development** all ticked. Unticking Production removes the live site's database.
     - **Require Active Resource Before Deploy**: turn the **Required** switch on. A new option appears, **Create database branch for deployment**, with checkboxes for **Preview** and **Production**.
       - Tick **Preview**.
       - **Never tick Production.** The live site must keep using Neon's `main` branch, where the chapter's records are. A branch per production deploy would point the live site at a fresh copy, and entries made after the copy would be left behind.
     - **Custom Environment Variable Prefix**: leave it empty. A prefix renames the variables (for example `X_DATABASE_URL`), and the book reads `DATABASE_URL`.
   - Click **Save**.

   From then on, each preview deployment gets its own Neon branch, `preview/<git-branch>`, a fresh copy of production. Its connection is injected at deploy time and does not appear under Environment Variables.
2. **Check it.** *Done 2026-10-03.* Redeploy a preview: Deployments → a preview → **⋯** → **Redeploy**.
   - A branch named `preview/<git-branch>` appears in the Neon Console, under Branches, made by Vercel. The 2026-10-03 check made `preview/h1-preview-migrations`.
   - The branch has its own compute, so its host (`ep-…-pooler…neon.tech`) differs from production's.
   - The build log says `[migrate] preview build: skipping migrations`; that is expected.
3. **Allow preview migrations.** *Done 2026-10-03.*
   - The guard (`migrateSkipReason` in `scripts/migration-plan.mjs`) lets a preview build migrate only when `ALLOW_PREVIEW_MIGRATIONS` is exactly `on` **and** its database is a Neon endpoint other than `PRODUCTION_DB_ENDPOINT`. If anything is missing or unclear, it skips.
   - **Find production's endpoint id.** The latest **Production** build log prints `[migrate] target: ep-… · VERCEL_ENV=production`; the `ep-…` part is the id. It is also in the Neon Console under Branches → `main` → Computes. It is not a password, but keep it out of git like every host detail.
   - Settings → **Environment Variables** → add `PRODUCTION_DB_ENDPOINT` with that id. **Sensitive: off** (it is config, not a secret). Environments: **Preview** only. Branch: leave empty.
   - Then edit `ALLOW_PREVIEW_MIGRATIONS`, still **Preview** only, and change `off` to exactly `on`: lowercase, no quotes or spaces.
   - Redeploy a preview of a branch **other than `main`** that was built after the guard was merged, and search its build log for `migrate`:
     - `[migrate] target: ep-… · VERCEL_ENV=preview` with an id **different** from production's, then `up to date` or `applied …`: the build migrated its own copy. This is the normal result.
     - `[migrate] WARNING preview build: skipping migrations. This build's DATABASE_URL is production's …`: the guard held. Expected for a preview of `main`. On any other branch, check that Preview Branching (step 1) is still on.
     - `PRODUCTION_DB_ENDPOINT is not a Neon endpoint id` or `ALLOW_PREVIEW_MIGRATIONS is not on`: fix that variable's value, then redeploy.
4. **Protect previews.** *Done 2026-10-03.*
   - Settings → **Deployment Protection** → turn **Vercel Authentication** on, with scope **Standard Protection**. Never choose **All Deployments**: it would lock the public site.
   - Then create a **Protection Bypass for Automation** secret and store it in a password manager. Leave the secret box empty so Vercel generates one: 32 letters and digits. Never use an example value from a document or chat, since anyone can read those. Vercel exposes it to deployments as `VERCEL_AUTOMATION_BYPASS_SECRET`. The WP-00 content snapshot sends it as the header `x-vercel-protection-bypass`, and sends `x-vercel-set-bypass-cookie: true`, only on requests to the site being snapshotted. Do not commit it.
5. **Check access** in a private browser window. *Done 2026-10-03.*
   - The preview URL asks for a Vercel login.
   - `https://chapter-book-beryl.vercel.app/p/ai-conference` and `https://scs-wisconsin-usa.org` load without it.
   - Check those two addresses, not a raw `*.vercel.app` deployment URL: Standard Protection can lock generated deployment URLs while the production domain stays public.
6. **Clean up after every merge.**
   - **Neon's free plan holds 10 branches per project,** `main` included. A preview of any branch other than `main` gets its own `preview/<git-branch>` copy, and Vercel deletes it only when that branch's deployments expire (6 months by default). So the slots fill up after about nine pull requests, and a maintenance branch takes a slot too.
   - **When the project is full,** a new preview fails at once: the pull request's **Vercel** check says "Deployment has failed" within seconds, before any build log, while CI passes. This happened on 2026-10-04 with pull request 26. Deleting the copies of merged pull requests fixed it. Then the failed deployment was redeployed: Vercel → **Deployments** → its row → **⋯** → **Redeploy**.
   - **The routine:** after a pull request merges and its checks are done, delete its copy. In the Neon Console (Vercel → **Storage** → `chapter-book-db` → **Open in Neon**), open **Branches**, find `preview/<that branch>`, click **⋯**, and choose **Delete**. Only ever delete `preview/…` branches. **Never delete `main`**: it is the live database.
   - Deleting a copy does not touch production. An old preview that used it can no longer reach a database, which is fine once its pull request is merged.
   - History: the manual Neon branch named `preview`, made on 2026-10-02, was deleted on 2026-10-03. The nine copies left by pull requests 12 and 16–25 were deleted on 2026-10-04.

## Backups (C17)

**Monthly.** An admin opens Chapter → Export spreadsheets → Download full export, and saves the zip in the chapter's private storage (a folder only officers can open). Delete exports older than a year.

**Monthly restore point.** The Neon free plan keeps only 6 hours of history, so once a month, in the Neon console, create a branch from main named `backup-YYYY-MM` (no compute needed). Keep the last three and delete older ones. To restore: first make a fresh `backup-YYYY-MM-DD` branch of the current main, then use Neon's Restore on main with the backup branch as the source, then redeploy Production in Vercel (Deployments, the latest Production row, the ⋯ menu, Redeploy), then check the site.

**Once a quarter, restore drill.** In the Neon console, create a branch from the latest `backup-YYYY-MM` branch (not from main), named `restore-drill-YYYY-MM`, not connected to Vercel. Compare its row count for every table with main, allowing for changes made since the backup. Then delete the drill branch. Last drill: October 19, 2026, from backup-2026-10: all 50 tables matched.

## Cloudflare (later)

Point **For Members** at the Vercel URL. Do not put Postgres on Cloudflare.

## Check

- `https://<vercel-host>/login` shows Sign in, not “New volunteer”
- Empty book: “Open the book” once
- Chapter → Operators after you are in
- `/site` still does not list CRM people

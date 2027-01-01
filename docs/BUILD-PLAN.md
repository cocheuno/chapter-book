# Build plan for Grok Build

**What this is:** the step-by-step instructions for the changes proposed in `docs/REVIEW-2026-09.md`. The review says *what* and *why*. `docs/PAYMENTS.md` and `docs/MAIL.md` are detailed specs. This file says *how*, in small work packages (WP) that Grok Build can take one at a time.

## How to use it

1. Give Grok Build **one work package at a time, in order.** One package = one branch = one pull request.
2. Use the prompt template below with the package number.
3. A package marked **Needs D#** waits for that decision, and one marked **Needs H#** waits for a human task. Both are listed below, with the defaults.
4. Wait for both checks on the pull request to turn green: **Vercel** (the preview built) and **CI / test, typecheck, lint, build** (WP-08, build added in WP-95).
5. Run the Content guard Action for the pull request (`docs/CONTENT-GUARD.md`, "In GitHub"). The normal result is `no differences`.
6. Review the pull request against the package's **Done when** list, then merge.
7. After merging, delete the pull request's Neon preview copy (`docs/HOSTING.md`, H1 step 6). Neon's free plan holds 10 branches, and a full project makes every new preview fail.

**Prompt template** (replace `WP-XX`):

> Read docs/BUILD-PLAN.md: the "House rules" section and work package WP-XX, plus any review, PAYMENTS.md, or MAIL.md sections it names. Implement only WP-XX, on a new branch. Follow the steps, meet every "Done when" item, and add the listed tests. Install with `npm ci`; do not run `npm install`, which rewrites `package-lock.json`. Run `npm test`, `npm run typecheck`, and `npm run lint`: all three must pass, because the pull request's CI check runs the same commands. Obey "Rule 1: existing content never changes": no migration or code may alter, delete, hide, reorder, or rewrite existing data, and the public pages must look the same. Open a pull request titled "WP-XX: <package title>". In its description, leave a heading "Content snapshot diff" with the text "Pending: Content guard Action run by the maintainer." If a step does not match the code as it is now, or seems to need changing existing content, stop and explain instead of guessing.

## Rule 1: existing content never changes

Code changes must not change the chapter's current data, or what the public website shows. Content changes only when an editor changes it, on a desk, on purpose.

- **Migrations only add.** They may add:
  - new tables
  - new columns, either empty or with a default that keeps today's behavior
  - new indexes

  They may **not** `update`, `delete`, `truncate`, `drop`, or `rename` anything that exists. No backfills that fill in or rewrite values. WP-00 adds a check that fails the tests if a new migration tries.
- **Code never rewrites stored content,** whether on load, on read, or on deploy: no re-seeding, normalizing, auto-fixing, auto-archiving, or auto-hiding.
- **New behavior is opt-in for existing items.** A new flag or setting defaults to what the site does today. Editors turn it on item by item. New items may start with the new default.
- **The public sees the same thing.** Every published page, the GoDaddy embed, and the JSON feed stay the same, with one exception: a package whose stated purpose is to fix how content displays. That pull request lists every affected item with before and after, and the chapter approves it before merging.
- **Prove it on every package.** Using WP-00's tools:
  - the Content guard Action compares production's public pages with the pull request's preview, which runs on a copy of production data (H1)
  - the reviewer compares production's data checksum before and after the merge

  `no differences` and `unchanged` are the normal results.
- **If a package seems to need changing existing content, stop and ask.** Do not work around this rule.

## House rules (every package)

**Stack**

- TanStack Start (React 19, Vite 8), deployed on Vercel through Nitro.
- **Server functions:** `createServerFn` (see `src/lib/crm/actions.ts`).
- **Server routes:** `createFileRoute(...)({ server: { handlers } })` (see `src/routes/api/public-site.ts`).
- **Database:** Postgres through `getSql()` tagged templates (`src/lib/db.ts`). Neon in production; PGLite locally and in the Grok preview.
- **Auth:** Better Auth (`src/lib/auth/server.ts`).

**Database changes**

- Add a new numbered file in `migrations/`. Check the highest existing number and use the next one.
- Idempotent: `create table if not exists`, `add column if not exists`. PGLite-safe: no extensions. Never edit a migration that already exists.
- **Additive only (Rule 1).** No `update`, `delete`, `drop`, `truncate`, or `rename` in a migration.
- Ids are text from `nid()` (`src/lib/crm/ids.ts`).
- Every table has `chapter_id`, and every query filters on it.
- **Migrations run on every Vercel build against that environment's database**, so each one must be safe on production data.

**`getSql()` runs each statement on whichever pooled connection is free.**

- `begin` / `commit` sent as separate calls is **not** a transaction.
- Use single-statement conditional updates (`update … where … returning id`).
- Or add a `transaction(fn)` helper to `src/lib/db.ts` that holds one client.

**Server functions for operators**

1. `.middleware([authMiddleware])`
2. `const m = await loadMember(context.userId)`
3. `assertEditor(m.role)` for writes, or `assertAdmin(m.role)` for admin-only actions
4. Validate input with `.validator(z.object({...}).parse)`

**Public server functions** (no sign-in):

- only read, unless the package says otherwise
- never return CRM people
- validate every input

**Tests**

- Put rules in small pure modules, like `src/lib/crm/operator-rules.ts`.
- Test them with `node:test` in a sibling `*.test.ts`, importing with the `.ts` extension.
- `npm test` finds every `*.test.ts` under `src/`.

**Public copy**

- Multi-line editor copy is rendered with `PublicCopy` (after WP-09). A value that is `<section>…</section>` is sanitized HTML; anything else is plain text.
- Never use `dangerouslySetInnerHTML` on an unsanitized string.

**Privacy (`docs/PRIVACY.md`)**

- No real names, emails, phones, or addresses in code, tests, seeds, or docs. Use `.example` addresses.
- No `.env` files. New host variables go in `.env.example` as **names only**.

**Grok Build's own scaffolding.** Do not edit these, except where a package says so:

- `server/middleware/grok-pwa.ts`
- `scripts/grok-*`
- `public/__grok/`
- `src/lib/auth/preview.ts`
- `src/lib/preview-host-bridge.ts`
- `src/lib/auth/gate*`
- `src/routeTree.gen.ts`: the router plugin regenerates it. Commit the regenerated file; never hand-edit it.

**Keep the Grok preview working.** Anything that depends on the deployed host (framing rules, production-only switches) checks a host variable, so the preview keeps today's behavior.

**Line numbers in the review drift.** Find code by function name.

**UI wording** matches the existing desks: short, plain sentences ("the book", "desk", "shelf").

**Docs.** Update `docs/*.md` when behavior changes. Change `docs/DESIGN.md` only for decisions the chapter has accepted.

---

## Decisions (made by the chapter, not Grok)

| ID | Decision | Default if nobody objects | Blocks |
| --- | --- | --- | --- |
| D1 | Where the public site lives (review §9): **A** GoDaddy stays the shell, or **B** the book serves the site | **B, in two steps** | WP-44 (A) or WP-45 (B) only |
| D2 | Do one-line fields (titles, when, where, labels) also accept `<section>` HTML? (review §7) | **No, plain text** | Scope of WP-09 |
| D3 | Conference parts, tiers, prices, capacity, early-bird dates, refund policy (PAYMENTS.md, Open decisions) | Entered as data by editors | Go-live only (WP-25) |
| D4 | Is a minor admitted without guardian consent on file? | **No** | WP-22 |
| D5 | Mail provider (MAIL.md) | **Resend** | WP-50 |

## Human tasks (not for Grok)

| ID | Task | Needed by |
| --- | --- | --- |
| H1 | Previews get their own database: turn on the Neon integration's **Preview Branching** (Vercel → Storage → `chapter-book-db` → Projects → **⋯** → **Update Project Connection** → **Create database branch for deployment**: Preview only, never Production; done 2026-10-03), so each preview deployment gets a fresh Neon branch copied from production, never production itself (review S9). Turn on Deployment Protection, since the copies hold real records. Set `PRODUCTION_DB_ENDPOINT` and `ALLOW_PREVIEW_MIGRATIONS=on` for Preview, so preview builds migrate their copy and refuse production. **Done 2026-10-03.** A preview of `main` gets no copy and uses production. Follow `docs/HOSTING.md`, "Preview database and secrets (H1)" | Before WP-00 is used |
| H2 | Vercel Production: set `FOUNDER_EMAIL` (the current admin's address), `GROK_CHROME=off`, `PUBLIC_ORIGIN`. `FOUNDER_EMAIL` and `GROK_CHROME` were done for WP-02 and WP-03; `PUBLIC_ORIGIN` is set | WP-02, WP-03, WP-12 |
| H3 | Cloudflare: a chapter hostname for the book (review W2). Then update `BETTER_AUTH_URL` and the embed `<script src>` on GoDaddy | Before flyers |
| H4 | A short address on the main domain, for example `scs-wisconsin-usa.org/ai`, redirecting to the conference page. Use it on all print | Before flyers |
| H5 | After WP-01 ships: open Chapter → Operators → "Accounts without access", remove any you don't recognize, and re-issue pending invites. **Done 2026-10-04** | After WP-01 |
| H6 | Vercel plan: Pro, or Vercel's written OK, before live payments (PAYMENTS.md, Before live money #4) | WP-25 |
| H7 | Stripe account: nonprofit details, EIN, bank, two owners with two-factor, statement descriptor, receipts on, branding, cards and wallets only (PAYMENTS.md #5–9) | WP-21 (test), WP-25 (live) |
| H8 | Stripe webhook endpoint and secret; test keys on Preview, live keys on Production | WP-21, WP-25 |
| H9 | Cloudflare Turnstile site and secret keys | WP-20 |
| H10 | Vercel Blob store (creates `BLOB_READ_WRITE_TOKEN`) | WP-41 |
| H11 | Pastoral and venue work in review §4: bishop, chancery permission for Mass, celebrant, letters of suitability, diocesan safe-environment coordinator, venue contract and insurance, hotel block, schools | See the review's dated checklist |
| H12 | Chapter mailbox, sending provider, DNS records (MAIL.md, "Switching it on" 1–4) | WP-50 |
| H13 | For D1 = B: a list of every current GoDaddy page address, for redirects; the DNS switch itself | WP-45 |

---

## Order

| WP | Title | Depends on | Status | Review |
| --- | --- | --- | --- | --- |
| **Phase 0: security and foundations (October), done 2026-10-04** | | | | |
| 00 | Content guard: migration check, content snapshot, data checksum | — | Done 2026-10-03 (PR 16; Action PR 17; fixes PR 18, 20) | Rule 1 |
| 01 | Invites need the token | — | Done 2026-09-30 (PR 10) | S1 |
| 02 | Founder path only for `FOUNDER_EMAIL`; one chapter | 01 | Done 2026-10-04 (PR 19) | S6 |
| 03 | No Grok script or share-tag stripping in production | — | Done 2026-10-04 (PR 21) | S12, W1 |
| 04 | Broker sign-in off in production | — | Done 2026-10-04 (PR 22) | S3 |
| 05 | Security headers and safer editor HTML | 03 | Done 2026-10-04 (PR 23) | S4, S5 |
| 06 | Public reads only read; honest errors; caching | — | Done 2026-10-04 (PR 24) | S2, S7, S8 |
| 07 | Chapter scoping and safe CSV | — | Done 2026-10-04 (PR 25) | S10, S11 |
| 08 | Lockfile, lint, CI | — | Done 2026-10-04 (PR 26) | W5 |
| **Phase 0b: website and CRM basics (Oct–Nov)** | | | | |
| 09 | `<section>` HTML on every public field | 05 | Done (PR 28) | §7 |
| 10 | Website quick fixes | 09 | Done (PR 29) | §9 |
| 11 | Real dates on events | 10 | Done (PR 30) | §9 |
| 12 | Server-rendered public pages, share cards, JSON-LD, real 404 | 03, 09, 11 | Done (PR 32) | W1 |
| 13 | Conference page for three days | 11, 12 | Done (PR 33) | W3 |
| 14 | Post-nominals and salutations | — | Done (PR 34) | §5 |
| 15 | Conference checklist and treasurer hat | — | Done (PR 35) | §4 |
| 16 | Password reset links | 01 | Done (PR 36) | §8 |
| 17 | Person statuses and dated affiliations | — | Done (PR 37) | §8 |
| 18 | Breadcrumbs, Recent menu, lists that remember their filter | — | Done (PR 42) | Usability |
| **Phase 1–3: registration and payments (Oct–Dec)** | | | | |
| 20 | Free registration and the mail outbox | 01, 05, 06, 09 | Done (PRs 38–40) | PAYMENTS Phase 1, MAIL seam |
| 21 | Stripe in test mode | 20 | Needs H7, H8 | PAYMENTS Phase 2 |
| 22 | Minors, groups, safe-environment records | 20 | Done | PAYMENTS Phase 3, §4 |
| 23 | Audit log everywhere | 20 | Done (PR 41) | C8 |
| 24 | Two-step sign-in and sign-in limit | 01 | Done (PR 76) | C9 |
| 25 | Go live | 21–24 | Needs D3, H6–H8 | PAYMENTS Phase 4 |
| **Data quality and reach** | | | | |
| 30 | Merge people | 23 | Done (PR 44) | C15 |
| 31 | CSV import with duplicate preview | 07, 34 | Done | §8 |
| 32 | Full export | 07, 23 | Done (PR 43) | §8, C17 |
| 33 | Tags and saved segments | — | Done | §8 |
| 34 | Secondary emails | — | Done | §8 |
| 35 | Task assignee and "My tasks" | — | Done | §8 |
| 36 | Engagement counts | — | Done | §8 |
| 38 | Forget a person | 23 | Done | §8 |
| **Pages (review §9)** | | | | |
| 40 | Content model: pages, drafts, revisions, redirects | 10, 11 | Ready | §9 |
| 41 | Media library with PDFs | 40 | Needs H10 | §9 |
| 42 | Menus | 40 | Ready | §9 |
| 43 | SEO fields, sitemap, robots | 12, 40 | Ready | §9 |
| 44 | Option A: page and menu hooks for GoDaddy | 40, 42 | Needs D1 = A | §9 |
| 45 | Option B: the book serves the public site | 40–43 | Needs D1 = B, H13 | §9 |
| 46 | Conference page section order | — | Done (PR 57) | |
| 47 | Registration integrity before switching on (F05–F07) | 20 | Done (PR 58) | |
| 48 | Pay with a Stripe Payment Link | 47 | Done (PR 59) | |
| 49 | Registration form details | 48 | Done (PR 60) | |
| 49b | Registrations update People (fill blanks; one-click apply) | 49 | Done (PR 61) | |
| 81 | Registration safety before switching on (R3-01, R3-02, R3-07, R3-12) | 49b | Done (PR 62) | |
| 82 | Money, spam and docs before switching on (R3-04, R3-06, R3-10, R3-11, R3-14) | 81 | Done (PR 63) | |
| 83 | Forget, purge and viewers reach registration data (R3-03, R3-05, R3-15, R3-17) | 81 | Done (PR 65) | |
| 84 | Homepage control: top of page, order, sections, past events | 11, 12 | Done (PR 64) | |
| 85 | Export attendee emails from an event | 23 | Done (PR 66) | |
| 86 | Security updates within the current version ranges | — | Done (PR 67) | |
| 87 | Better Auth 1.7 upgrade (sign-in library) | 86 | Done (PR 68) | |
| 88 | Colour theme for a conference page | 84 | Done (PR 69) | |
| 89 | A photo is deleted only when nothing uses it | 88 | Done (PR 70) | |
| 90 | Return from Stripe after payment | 82 | Done (PR 71) | |
| 91 | Close the preview sign-in doors on the hosted app | 90 | Done (PR 72) | |
| 92 | Never refuse money | 91 | Done (PR 73) | |
| 93 | Registration abuse limits | 92 | Done (PR 74) | |
| 94 | Public copy and security headers | 93 | Done (PR 75) | |
| 102 | People and event basics | 101 | Done | |
| **Mail** | | | | |
| 50 | Registration mail: confirmations and payment messages | 20 | Built; needs H12 to switch on | MAIL.md |
| 50b | Letters and newsletters, reset links by email, "Find my registration", reminders | 50 | Ready | MAIL.md |
| **Fixes from the October 2026 architecture review** | | | | |
| 60 | Review fixes: time zone, read-only reads, wording | — | Done (PR 53) | |
| 61 | Transactions for merge and forget; merge keeps tags; stricter migration guard | — | Done (PR 54) | |
| 63/64/71 | Safety switches and viewer limits (second review, round 1) | — | Done (PR 55, fix in PR 56) | |

---

## Phase 0: security and foundations

### WP-00 Content guard

**Why:** Rule 1. Every later package must show that it leaves the chapter's content alone.

**Steps:**

1. **Migration check.**
   - Add `scripts/migration-guard.mjs` and `scripts/migration-guard.test.mjs`, and add the test to `SCRIPT_TESTS` in `scripts/run-tests.mjs`.
   - It fails when any migration **numbered after `0018`** contains, outside comments:
     - `update`, `delete`, `truncate`, `drop`, or `rename`
     - `alter column … type`
     - `alter column … set default` on an existing column
   - `drop` does not apply to `drop index` of an index the same migration created.
   - Existing migrations are not checked.
2. **Content snapshot.**
   - Add `scripts/content-snapshot.mjs <base-url> <out.json>`. It uses Playwright, with `executablePath` from `CHROMIUM_PATH` if set, because public pages render in the browser until WP-12. When `VERCEL_AUTOMATION_BYPASS_SECRET` is set, send that value as the header `x-vercel-protection-bypass` on every request (the preview sits behind Vercel Authentication; see `docs/HOSTING.md`). It saves:
     - the `/api/public-site` JSON
     - the visible text of `/site`, of every `/p/<slug>` in the feed, and of each speaker page
     - a full-page screenshot of each, next to the JSON
   - Add `scripts/content-diff.mjs <before.json> <after.json>`, which prints every difference, page by page.
3. **Data checksum.**
   - Add `scripts/content-checksum.mjs <out.json>`. It runs **read-only** with `DATABASE_URL`.
   - For each content table it records the row count and an `md5` over the columns that existed at snapshot time, ordered by id. The column list is saved in the file, so columns added later do not change the sum.
   - Content tables:
     - `site_settings`, `site_items`, `site_images` (id and mime)
     - `events`, `event_sessions`, `event_speakers`
     - `mail_templates`, the list tables
     - `persons`, `organizations`, `affiliations`, `participations`, `touches`, `tasks`
   - A second mode, `--compare <before.json>`, prints any table whose count or sum changed.
4. **Pull request checklist.** Add `.github/pull_request_template.md` with:
   - "Snapshot diff (paste, or 'none')"
   - "Checksum compare (paste, or 'unchanged')"
   - "Rule 1: this PR changes no existing content (yes/no; if no, list items and get approval)"

**How each later package uses it:** each preview deployment gets a fresh Neon branch copied from production (H1, Preview Branching). The pull request's Vercel preview runs the package's migrations on that copy (verified 2026-10-03). Use the pull request's own branch preview, never a preview of `main`, which uses production. Before and after:

- `content-checksum`: read-only against production (before), then against the preview's branch after its migrations ran (after)
- `content-snapshot` against production and against the preview

Both diffs go in the pull request.

**Done when:**

- A new migration containing `update site_items …` fails `npm test`.
- A snapshot of production and one of an unchanged preview produce an empty diff.

**Tests:** the migration guard (catches each forbidden form; allows `create table`, `add column`, `create index`; ignores comments).

### WP-01 Invites need the token

**Why:** today anyone who knows an invited address can sign up with it and receive the invite, including admin (review S1).

**Files:**

- `src/lib/auth/server.ts`
- `src/lib/crm/member.ts`
- `src/lib/crm/operators.ts`
- `src/lib/crm/operator-rules.ts` and its test
- `src/routes/login.tsx`
- `src/routes/chapter/index.tsx`

**Steps:**

1. **Rule.** In `operator-rules.ts`, add a pure `signUpAllowed({ bookEmpty, founderAllowed, email, invite })`. `invite` is either `null` or `{ email, expiresAt, acceptedAt }`. It returns `true` only when:
   - the book is empty and the founder rule allows this email, or
   - the invite exists, is unexpired and unaccepted, and its email equals the sign-up email (lower-cased).
2. **Guard sign-up.** In `server.ts`, add `hooks.before` using `createAuthMiddleware` and `APIError` from `better-auth/api`. Check the installed version under `node_modules/better-auth` for the exact API. If `ctx.path === "/sign-up/email"`:
   - read the header `x-invite-token`
   - hash it with `hashInviteToken`
   - look up the invite by `token_hash`
   - call `signUpAllowed`
   - if it is not allowed: `throw new APIError("FORBIDDEN", { message: "Chapter Book is invite-only." })`

   Merge with any existing `hooks`.
3. **Accept with the token.** In `operators.ts`, add the server function `acceptInvite` (`authMiddleware`, input: the token string):
   - Find the invite by hash.
   - Refuse it if it is missing, used, or expired, or if the signed-in user's email differs from the invite ("This invite is for a different email.").
   - Claim it with `update operator_invites set accepted_at = now() where id = … and accepted_at is null returning id`. Insert into `chapter_members` **only** if a row came back.
4. **Remove email-only acceptance.** In `member.ts`, delete the branch of `loadMember` that accepts an invite by email (the `operator_invites` lookup).
5. **Login page.** In `login.tsx`, when `?invite=` is present:
   - Pass the token on sign-up: `authClient.signUp.email({ ..., fetchOptions: { headers: { "x-invite-token": token } } })`.
   - Call `acceptInvite` before redirecting.
   - On sign-in with a token (an existing account accepting an invite), also call `acceptInvite`.
6. **Accounts without access.** On Chapter → Operators, add an admin-only list: rows in `"user"` with no `chapter_members` row. Each has a Remove button that deletes that user's `"session"`, `"account"`, and `"user"` rows, and only when they have no membership. This frees an address someone claimed before the fix.

**Done when:**

- Posting to `/api/auth/sign-up/email` without a valid token fails with 403, except on the founder path.
- A token cannot be accepted by a different email.
- An invited person signs up and lands in the book with the invited role.
- An admin can remove an account that has no access.

**Tests:** `signUpAllowed` covering:

- empty book with the founder email
- empty book with another email
- a matching invite
- an invite for a different email
- an expired invite
- an accepted invite
- no invite at all

### WP-02 Founder path only for `FOUNDER_EMAIL`; one chapter

**Why:** an empty database makes the first visitor admin (review S6).

**Steps:**

1. **Founder rule.** Add `founderAllowed(email, env)` in `operator-rules.ts`:
   - `true` when `FOUNDER_EMAIL` is set and matches the email (case-insensitive).
   - When `FOUNDER_EMAIL` is unset: `true` only if there is no `DATABASE_URL` (local PGLite and the Grok preview).
2. **Use it** in `loadMember` before `bootstrapChapter`, and in WP-01's `signUpAllowed`.
3. **Login state.** `getLoginState` reports `founder: true` only when the book is empty. It never reveals the founder address.
4. **One chapter.** Migration: `create unique index if not exists chapters_one_uq on chapters ((true));`. The database then refuses a second chapter, even from two first sign-ups at once.
   - First check production **read-only** with `select count(*) from chapters`. If it is not exactly 1, skip this step and tell the chapter; the migration would fail.
5. **Docs.** Add `FOUNDER_EMAIL` to `.env.example` (name only) and to `docs/HOSTING.md`.

**Done when:** on a hosted empty database, only `FOUNDER_EMAIL` can open the book, and a second chapter row cannot be inserted.

**Tests:** `founderAllowed` cases.

### WP-03 No Grok script or share-tag stripping in production

**Why:** `server/middleware/grok-pwa.ts` runs `injectGrokPwaHead` (`scripts/grok-pwa-shared.mjs`) on every HTML page **in production**. It does two things:

- **It deletes every `og:` and `twitter:` tag the page sets** (`stripShareMetaTags`) and replaces them with one site-wide card. Per-page share cards (WP-12) cannot work while it runs.
- **It adds `<script src="https://grok.com/grok-app-builder/extensions.js">` to every page,** including `/login` and the future register and manage pages. A third-party script there can read passwords and personal data (review S12).

**Steps:**

1. **Switch.** Add a pure `grokChromeEnabled(env)` in `src/lib/grok-chrome.ts`. It returns `false` when `GROK_CHROME === "off"`, and `true` otherwise, so the Grok preview is unchanged.
2. **Guard the middleware.** At the top of the handler in `server/middleware/grok-pwa.ts`, pass the response through untouched when `grokChromeEnabled` is false.
   - This is the **one** allowed change to that file: a guard, nothing else. If Grok Build regenerates the file, re-apply the guard.
3. **Keep a share card.** With the middleware off, pages would have no share tags until WP-12. Add site-wide defaults to the `head` in `src/routes/__root.tsx`:
   - `og:title`: the site title
   - `og:description`: the existing description
   - `twitter:card`

   Link previews then keep a card.
4. **Docs.** Add `GROK_CHROME` to `.env.example`. Document in `docs/HOSTING.md`: set `GROK_CHROME=off` on Vercel Production.

**Done when:**

- With `GROK_CHROME=off`, `curl -s <host>/login` and `curl -s <host>/p/ai-conference` contain no `grok.com`.
- With it unset, the Grok preview behaves as before.

**Tests:** `grokChromeEnabled` cases.

### WP-04 Broker sign-in off in production

**Why:** the Grok sign-in service can sign people in to production, and it links accounts by email without local verification (review S3).

**Steps:**

1. **Rule.** Add a pure `brokerSignInEnabled({ authConfigured, betterAuthUrl, flag })`: `true` only when `authConfigured` is true **and** (`betterAuthUrl` is empty, as in the preview, **or** `flag === "on"`).
2. **Use it** in `server.ts` for `grokOAuthPlugin`, and to leave the Grok providers out of `accountLinking.trustedProviders` when disabled.
3. **Do not change `authConfigured`.** `src/lib/auth/verify.server.ts` uses it to decide whether sign-in is enforced. Changing it would switch sign-in off, or crash with a database configured.
4. **Docs.** Add `BROKER_SIGNIN` to `.env.example` and `docs/HOSTING.md`: leave it unset in production.

**Done when:** in production, email and password work, and the Grok OAuth routes are gone. In the preview, sign-in behaves as before. If the preview sets `BETTER_AUTH_URL`, use `BROKER_SIGNIN=on` there.

**Tests:** `brokerSignInEnabled` cases.

### WP-05 Security headers and safer editor HTML

**Why:** review S4 and S5. This must keep `<section>` HTML working everywhere.

**Steps:**

1. **Headers on every response.** Add a Nitro middleware, `server/middleware/security-headers.ts`. Files in `server/middleware/` register automatically; wrap `next()` the way `grok-pwa.ts` does.
   - Always: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
   - **Only when `BETTER_AUTH_URL` is set** (deployed; the Grok preview shows the app in an iframe):
     - `Strict-Transport-Security: max-age=31536000`
     - `X-Frame-Options: DENY`
     - `Content-Security-Policy-Report-Only`:
       `default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-src https://challenges.cloudflare.com; form-action 'self' https://checkout.stripe.com; base-uri 'self'; frame-ancestors 'none'`
   - Keep the CORS headers on `/api/public-site`.
2. **Style allowlist.** In `announcement-html.ts`, replace `safeStyle` with an allowlist. Parse `property: value` pairs and keep only:
   - `text-align`, `color`, `background-color`
   - `font-size`, `font-weight`, `font-style`, `text-decoration`, `line-height`
   - `margin` and `margin-*`, `padding` and `padding-*`
   - `width`, `max-width`, `height`
   - `border`, `border-radius`
   - `list-style-type`, `vertical-align`

   Keep the existing `STYLE_BAD` checks on the values. Everything else is dropped: `position`, `z-index`, `opacity`, `transform`, and so on.

   **Rule 1 first.** Before narrowing the list:
   - Run a read-only query over every stored public field (`site_settings.about`; `site_items.summary` and `body`; `event_sessions.summary` and `body`; `event_speakers.body`) for `style=`, and list every property in use.
   - Add each one to the allowlist, unless it is `position`, `z-index`, or `transform`.
   - If a published item uses one of those three, list it in the pull request and **stop for the chapter's decision**.
3. **Contain the copy.** In `src/styles.css`: `.announcement-html { contain: paint; }`. In `public/embed/chapter-site.js`, wrap rich HTML in `<div class="scs-rich" style="contain:paint">`.
   - `contain: paint` clips anything that reaches outside its box. Compare the WP-00 screenshots of every published page before and after. If anything is clipped, list it and stop for the chapter's decision.

**Done when:**

- The headers appear on the deployed host. Framing is refused there, and the Grok preview still loads.
- `position:fixed` and `z-index` are removed from editor HTML.
- The WP-00 snapshot and screenshot diff of published pages is empty, or every difference has been approved.

**Tests:** in `announcement-html.test.ts`, allowed properties are kept, blocked properties are dropped, and mixed declarations keep only the allowed part.

### WP-06 Public reads only read; honest errors; caching

**Why:** review S2, S7, S8.

**Steps:**

1. **Public reads stop writing.** In `site.ts`, remove the `ensureSiteContent`, `backfillSlugs`, and `backfillConference` calls from `loadPublishedSite` and `getPublicPage`. `listSite` keeps `backfillSlugs` and `backfillConference` but no longer calls `ensureSiteContent`.
2. **Seed once.** In `member.ts`, stop calling `ensureSite` in `loadMember`. The sample shelf is seeded only in `bootstrapChapter`.
3. **Honest errors.**
   - `loadPublishedSite` lets database errors throw.
   - `/api/public-site` answers them with **503** `{ "error": "unavailable" }` and `Cache-Control: no-store`.
   - `getPublicPage` returns `null` only for "not found" and throws on errors. The page says "This page is not available right now. Please try again shortly." WP-12 turns this into a real 503.
4. **Cache the feed.** In `public-cors.ts`, successful feed responses get `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=600`. `Vary: Origin` is sent on every feed response.
5. **Drop the cache-buster.** In `chapter-site.js`, remove `?t=Date.now()`.
6. **Cache images.** `/api/site-image/$id` sends `Cache-Control: public, max-age=31536000, immutable`.

**Done when:**

- Deleting every shelf item leaves the shelf empty after a refresh.
- With the database unreachable, the GoDaddy homepage keeps its own content.
- A repeat feed request within a minute is a cache hit (`x-vercel-cache: HIT`).

**Tests:** update `public-cors.test.ts`.

### WP-07 Chapter scoping and safe CSV

**Why:** review S10 and S11.

**Steps:**

1. **Scope by chapter.** `listInvites` and `exportNametags` join `events` on `e.id = p.event_id and e.chapter_id = ${m.chapterId}`. `previewMail` and `sendMail` add `e.chapter_id = ${m.chapterId}` to the event lookup and throw "Event not found" when an event id is given and that row is missing. `sendMail`'s notify-schools task lookup also filters `chapter_id`. `resolveAudience` adds `p.chapter_id = ${m.chapterId}` on the school-doors participation join and on event guests. `addInvite`, `addNamedGuest`, and `walkUpCheckIn` call `assertChapterEvent` before they write. `getHome`, `getEvent`, `updateEvent`, `cloneEvent`, `getAttendanceReport`, `closeDoor`, and `markNotifySchools` already check the chapter, or read after a lookup that throws "Event not found".
2. **Safe CSV.** New `src/lib/crm/csv.ts` with `csvCell(value)`:
   - quote the value and double any `"`
   - put `'` in front of a value that starts with `=`, `+`, `-`, `@`, a tab, or a carriage return

   Use it in `exportNametags`, and in every export from now on.

**Done when:** no query in `actions.ts` reads an event's rows without the chapter filter, and exports neutralize formulas.

**Tests:** `csvCell`.

### WP-08 Lockfile, lint, CI

**Steps:**

1. **Lockfile.** The lockfile was already in sync (`npm ci` passed on main), so nothing was committed.
2. **Lint errors.** Fix the four:
   - the empty block in `src/lib/app-data/client.server.ts` (add a comment saying why it is empty)
   - `prefer-const` in `actions.ts`
   - the control-character regex in `announcement-html.ts`: a disable comment with the reason was used, because `\u` escapes still trip `no-control-regex`
   - the useless escape in `announcement-html.ts`
3. **CI.** Add `.github/workflows/ci.yml`. It runs on pull requests and on pushes to `main`:
   - `actions/setup-node` with `node-version-file: .nvmrc` and the npm cache
   - `npm ci`, `npm test`, `npm run typecheck`, `npm run lint`

**Done when:** the pull request's CI run is green.

---

## Phase 0b: website and CRM basics

### WP-09 `<section>` HTML on every public field

**Why:** the chapter's rule is that every public-facing piece of copy accepts `<section>…</section>` HTML. Today several fields print raw tags (review §7). One-line fields stay plain text (D2).

**Steps:**

1. **One helper.** In `announcement-html.ts`, add `publicCopyHtml(raw)`:
   - If the trimmed value is one whole `<section>…</section>`: sanitize it and return it.
   - Else, if it contains tags (older bare HTML in page bodies): sanitize and wrap it in `<section>`.
   - Else: return `null`, meaning plain text.

   Switch `PublicCopy` and every caller of `publicRichHtml`, `announcementRichHtml`, and `announcementCardHtml` to it. Keep the old names as thin wrappers if tests use them.
2. **One component.** Render with `PublicCopy`:
   - the conference summary at the top of `conference-page.tsx`
   - the notice strip in `conference-page.tsx`
   - the masthead "about" on `/site`
   - `CopyCard` summaries on `/site`
   - any other multi-line public field
3. **Excerpts.** For the speaker lineup excerpt, and anywhere else text is clamped: plain words from `announcementPlainText(publicCopyHtml(x))`, falling back to `x`, then clamp. Fix `biographyText` in `conference-page.ts` so no tags reach an excerpt.
4. **Feed.**
   - `publicSiteDto` always sends `summaryHtml` as one `<section>`.
   - It adds `settings.aboutHtml`.
   - `chapter-site.js` renders `aboutHtml` for `data-scs="about"` when `safeSection` passes, and otherwise uses `textContent`.
5. **Editor hints.** On each multi-line field on the Website desk and in the conference builder, add the hint "Start with `<section>` for HTML". Show the live preview the Website desk already has for summaries.

**Rule 1:** Production was checked: every multi-line public value is plain text or one whole `<section>`, and the `<section>` values already display formatted. So this package changes nothing visible today, and the Content guard must report no differences.

Corrections:

- Nothing visible changes. A plain value keeps today's markup, the JSON feed stays byte-identical, and the Content guard must report no differences.
- Short copy that is one `<p>` today uses `PublicText`, which prints that same `<p>` when the value is plain.
- Workshops, practical notes, and the courses list use `PublicText` with the class name that `<p>` already has.
- The lineup card prints `excerptText` of the biography. `biographyText` and the speaker page stay as they are.

**Done when:** `<section><h2>Hi</h2><p>Text</p></section>` in any multi-line public field renders formatted on:

- `/p/…` pages
- `/site`
- the conference page, the notice strip, and the lineup excerpt (as plain words)
- the GoDaddy embed, masthead included

No literal `<section` or `&lt;section` appears anywhere public.

**Tests:**

- `publicCopyHtml`: section, bare HTML, plain text, and hostile input
- `publicSiteDto` emits `<section>`-wrapped `summaryHtml` and `aboutHtml`
- lineup excerpts contain no `<`

### WP-10 Website quick fixes

**Why:** review §9.

**Steps:**

1. **A switch for talks on the Articles shelf.** Items of kind `article` with a `conference_id` are conference talks.
   - Migration: `site_items` add `on_shelf boolean not null default true`. Every existing item keeps showing where it shows today.
   - The feed (`publicSiteDto` and `loadPublishedSite`) and `/site` leave out items where `on_shelf` is false.
   - The conference builder creates **new** talks with `on_shelf = false`.
   - Existing talks stay on the Articles shelf until an editor unticks "Also list on the Articles shelf". The checkbox is on the Website desk and in the conference builder, and the desk marks these items "Talk on <conference>".
   - Notices (announcements with a `conference_id`) are unaffected.
2. **Drafts by default.** New items start unpublished: `emptyItem` sets `published: false`, and the server uses `data.published ?? false`. Lists show a "Draft" badge.
3. **Preview drafts.**
   - New server function `getPreviewPage(slug)` with `authMiddleware`: the same data as `getPublicPage`, but without the `published` filter.
   - `/p/$slug?preview=1` uses it for signed-in operators and shows a banner: "Preview: not published."
   - The Website desk's link for a draft opens the preview.
4. **Confirm before removing.** Remove asks first: "Remove <title> from the site? Its page stops working." Use the Radix alert dialog already in the dependencies.
5. **Which database am I on?** A banner on the desks (`AppShell`) and on `/login` only. It never appears on `/site`, `/p/…`, or `/api/public-site`.
   - `VERCEL_ENV=production`: no banner.
   - No `DATABASE_URL`: test copy on this computer.
   - A preview whose Neon endpoint differs from `PRODUCTION_DB_ENDPOINT`: preview copy, thrown away.
   - A preview whose endpoint is the live one: this preview uses the live database.
   - A preview whose endpoint cannot be identified, or any other environment that has a database URL: treat it as the live one.

Corrections:

- New talks set `on_shelf` to false on insert only. An update leaves the existing shelf setting. The checkbox is on the Website desk only.
- Defaults apply to new items. A save keeps `published` and `on_shelf` when those values were not sent. New items start as drafts.
- Remove uses a Radix alert dialog with its parts styled directly, without `asChild`.
- The database banner is only on the desks and `/login`.

**Done when:**

- New talks appear only on the conference page. Existing talks move only when an editor unticks the box. The snapshot diff is empty.
- A new item is a draft until published, and its preview works for operators only.
- Remove asks first.

**Tests:** a pure shelf filter, with talks and notices.

### WP-11 Real dates on events

**Steps:**

1. **Migration:** `alter table site_items add column if not exists starts_on date; … ends_on date;`.
2. **Website desk:** date fields for events, and an optional "Show until" (`ends_on`) for announcements and courses.
   - For an event item linked to a gathering, the desk **suggests** that gathering's date. It is saved only when an editor saves the item.
   - No migration or code fills in dates for existing items.
3. **Upcoming.** Only items that have dates are affected:
   - Dated events sort by `starts_on`.
   - A dated item whose `ends_on` (or `starts_on`, when there is no end) is before today in `America/Chicago` leaves "Upcoming" by itself. It keeps its `/p/` address and appears under "Past events" on `/site`.
   - **Undated items keep today's order and visibility exactly.**
4. **"When" text.** When `when_label` is empty **and** the item has dates, derive it from them. For example: "Thursday–Saturday, April 15–17, 2027".
5. **Feed:** add `startsOn` and `endsOn`.

Corrections:

- Gathering dates use the constant `America/Chicago`, not `events.timezone`.
- The feed adds `startsOn` and `endsOn` only when those dates are set. Undated items gain no new keys.
- A save does not change a date it was not sent.

**Done when:**

- An event an editor has dated drops off "Upcoming" after its date, and dated events list in date order.
- The snapshot diff on production data is empty, because no existing item has a date yet.

**Tests:** an event today stays; the Chicago midnight edge; label formatting for one day and for a range.

### WP-12 Server-rendered public pages, share cards, JSON-LD, real 404

**Needs:** WP-03 (otherwise Grok's middleware strips the share tags), WP-09, WP-11, and `PUBLIC_ORIGIN` (H2).

**Steps:**

1. **Server rendering.** In `src/routes/p/$slug/index.tsx`, `src/routes/p/$slug/speakers/$speaker.tsx`, and `src/routes/site/index.tsx`:
   - Load the data in the route `loader` and render from `Route.useLoaderData()`, not `useEffect`.
   - The canonical redirect becomes `throw redirect(...)` in the loader.
   - Not found becomes `throw notFound()` with status 404. Unavailable becomes 503.
2. **Per-route `head`:**
   - title "<page title> · <public title>"
   - `description`: the plain summary, 160 characters at most. After WP-43, the SEO field.
   - `link rel=canonical` built from `PUBLIC_ORIGIN`
   - `og:title`, `og:description`, `og:type`, `og:url`, and `og:image` (an absolute URL to `/api/site-image/<id>`)
   - `twitter:card` = `summary_large_image`
3. **JSON-LD** on event and conference pages: schema.org `Event` with:
   - `name`, `startDate` and `endDate` (WP-11), `description`, `image`
   - `location` (a `Place`)
   - `organizer` (an `Organization`)
   - `eventAttendanceMode` = Offline, `eventStatus` = Scheduled

   `offers` is added in WP-21.

   **Corrections:** JSON-LD is a `{ "script:ld+json": object }` meta entry only when `eventJsonLd` is non-null. `eventJsonLd` is null unless `kind` is `event` and `starts_on` is set.
4. **Check** with `curl -s <host>/p/ai-conference`:
   - the HTML contains the title and summary text
   - exactly one `og:title`, the JSON-LD block, and no "Opening the page…"
   - an unknown address returns 404

- **Rule 1:** the WP-00 snapshot diff of visible page text is empty. Only what's in `<head>` changes: titles, share tags, JSON-LD.

**Tests:** a pure `eventJsonLd(item)` and `pageHead(item)`.

### WP-13 Conference page for three days

**Steps:**

1. **Program by day.** Group the program using `event_sessions.starts_at` from the conference builder, **only when every talk has a time**. Otherwise the program shows exactly as today. An editor switches it on by entering the times.
2. **Calendar file.** Add a `/p/<slug>/calendar.ics` server route built from `starts_on` / `ends_on`, the location, and the page address. Link it as "Add to calendar".
3. **Content, not code.** Venue, parking, accessible entrance, hotel block, "For schools", and "Reading" are typed as `<section>` copy by editors. Add those headings to the editor hint as a suggested outline.

**Corrections:**

- Session start times are entered on each session in the conference builder and stored on `event_sessions.starts_at`. Nothing is backfilled.
- The public program groups by day only when every talk has a start time. Otherwise the program, the topics, and the rest of the page stay as they are.
- "Add to calendar" is a plain link to `/p/<slug>/calendar.ics`, and only for a published event that has a date. With no dated pages, the link is not shown.
- The introduction field lists the suggested sections: Venue, Parking, Accessible entrance, Hotel block, For schools, and Reading.

**Done when:**

- Once every talk has a time, the program groups by Thursday, Friday, and Saturday.
- The `.ics` file opens in Google and Apple calendars.
- The snapshot diff on production data shows no differences (no page is dated and no session has a time yet).

**Tests:** grouping by day in `America/Chicago`; `.ics` output (escaped text, all-day versus timed).

### WP-14 Post-nominals and salutations

**Why:** review §5.

**Steps:**

1. **Migration:** `persons` add `post_nominals text` and `salutation_override text`.
2. **A post-nominal list.**
   - Add a **new** list, `post_nominal`: Ph.D., M.D., Sc.D., M.Sc., M.A., B.S., S.J., O.P., O.F.M., O.S.B., C.S.C., O.Carm.
   - The existing academic-title list and every person's stored titles stay as they are.
   - Add a People filter, "Degree in the title field". An editor can then move degrees to post-nominals person by person, on purpose.
3. **Names.** `composePersonName`: the prefix is the religious title, or else the academic prefix; then `, <post-nominals>` **when post-nominals are filled**.
   - With `post_nominals` empty, which is everyone at first, every name composes exactly as today.
   - Example once filled: "Rev. John Doe, S.J., Ph.D."
4. **Salutations.** A pure `salutation(person)` following the table in review §5; `salutation_override` wins. Women religious get "Dear Sister <given name>" by default; the override covers sisters known by surname.
5. **Mail.**
   - Add the merge field `{{salutation}}`.
   - Seeds for a **new** chapter: `Dear {{honorific}} {{family_name}},` becomes `Dear {{salutation}},`.
   - **Existing templates are not changed.** On the Mail desk, each template offers a button: "Use the salutation field", which an editor may press. Nothing changes until they do.
6. **Person form:** a post-nominals field, and a salutation preview with an override box.

**Corrections** (the implementation prompt wins):

- A blank religious title, academic title Dr., and a doctorate in the post-nominals prints without the Dr. honorific: "Jane Doe, Ph.D."
- Mother is "Dear Mother <given name>".
- `salutation()` is the whole greeting and has no trailing comma. The form preview adds one. New-chapter seeds start with `{{salutation}},`.
- Stored templates and lists change only when an editor presses "Use the salutation field" (after confirm) or "Switch back", or an admin presses "Add the suggested values" on an empty list.
- `addSuggestedListItems` reactivates an inactive match, skips an active match, inserts any other value at the end, and returns `{ added }`.

**Done when:** the person page and mail preview show correct names and salutations for every row of the §5 table.

**Tests:**

- `names.test.ts`: one case per row of the table, plus a priest-scientist with both titles.
- A case proving that with empty post-nominals the new `composePersonName` returns exactly what the old one did, for every seeded title combination.

### WP-15 Conference checklist and treasurer hat

**Steps:**

1. **New checklist.** Replace `CONFERENCE_CHECKLIST` in `src/lib/crm/constants.ts` with the table in review §4: keys, titles, offsets, hats.
2. **Treasurer hat.** Add `treasurer` wherever hats are listed; search for `hat`.
3. **Refresh an existing event, only when an editor asks.** On the event desk, add "Add missing checklist items". It adds items whose keys are missing and never touches existing tasks. Nothing changes for existing events until an editor presses it; the new list applies automatically only to events created afterwards.

**Corrections** (the implementation prompt wins):

- Hats are `HATS`: president, secretary, treasurer, events lead, and volunteer. `hatLabel` returns the label, or the key with underscores as spaces, or "" for null.
- `setTaskDueOn` sets one task's `due_on` to a `YYYY-MM-DD` date. A checklist row that is not done can offer "Use this date" when the plan date differs. That is the only date edit.
- Existing tasks stay as they are until an editor presses "Add missing checklist items" or "Use this date".

**Done when:** for an event starting 2027-04-16, the due dates match the review's table.

**Tests:** offsets to dates.

### WP-16 Password reset links

**Why:** there is no way back in for a locked-out operator (review §8).

**Steps:**

1. **Use Better Auth's own reset.** Set `emailAndPassword.sendResetPassword`, and `revokeSessionsOnPasswordReset` if the installed version has it. Check `node_modules/better-auth` for the current names (`requestPasswordReset` / `resetPassword`).
2. **Until mail exists,** `sendResetPassword` stores the link in a new table, `operator_resets (id, chapter_id, user_id, url, created_at, used_at)`, instead of sending it.
3. **Operators desk.** "Reset link" (admin only) triggers the reset for that operator and shows the stored link to copy, the same way invites work today.
4. **Login page.** Handle the reset link: new password twice, then sign in.

**Corrections** (the implementation prompt wins):

- `server.ts` only gains the reset callbacks and `disabledPaths: ["/request-password-reset"]`. The callback stores the token and does not use Better Auth's link, because that host is Production on Preview too. The browser builds `/login?reset=...` from the current origin.
- The table keeps a hash of the token, not the link. The plain token stays in memory only until the admin's request returns it.
- A book with one admin who is locked out still needs a database reset by the maintainer.

**Done when:** an admin can hand a locked-out operator a link that sets a new password and ends their old sessions. After WP-50, the same callback sends the link by email.

### WP-17 Person statuses and dated affiliations

**Why:** review §8.

**Steps:**

1. **Statuses.** Allowed values: `active`, `inactive`, `moved`, `deceased`, `do_not_contact`. Add `persons.deceased_on date`.
   - Deceased and do-not-contact people are left out of every audience and every invite.
   - A deceased person shows a small cross or "†" on their page and in lists. Their history is kept.
2. **Dated affiliations.** Migration: `affiliations` add `started_on date`, `ended_on date`.
   - Marking an office "not current" sets `ended_on` to today.
   - The partner desk shows "since <year>".
3. **June reminder.** In June, Home shows a reminder card: "Check clergy assignments (most change July 1)". It is a card only; nothing is written to the database. An editor can turn it into a task.
4. **No backfill.** Existing people keep their status, and existing affiliations have empty dates until an editor fills them.

**Corrections** (the implementation prompt wins):

- Marking an office not current sets `ended_on` to today in the chapter's time zone.
- Adding an office always inserts a new row with an empty start date. A past row for the same person, partner, and role stays ended. It is not turned current again.
- An editor sets the start date with `setAffiliationStart`. An empty value clears it.
- The invite guard is `addInvite` (the prompt called it `addParticipant`). A deceased person is refused with "This person is marked deceased." The do-not-contact message stays.

**Done when:** deceased people never appear in audiences, and past offices keep their dates.

**Tests:** the audience filter (pure); the June card rule.

---

## Phase 1–3: registration and payments

### WP-20 Free registration and the mail outbox

Follow `docs/PAYMENTS.md`, **Phase 1**, with the Phase 1 prompt there, and `docs/MAIL.md`, "The seam". Also:

- `news_consent` is added (PAYMENTS.md, Data), and `resolveAudience` skips `news_consent = 'no'`.
- Turnstile uses `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` (H9). With no keys, which happens only in the preview, the check is skipped.
- Every export in the registrations desk uses `csvCell` (WP-07).
- Register-page copy blocks use `PublicCopy` (WP-09). The form and buttons are outside them.
- **Rule 1:** the conference page's Register button keeps the editor's typed link. An event setting, "Use Chapter Book registration", is off by default; while it is off, nothing on the public page changes. Turning it on is the editor's choice.

**Split:** WP-20a (tables and setup screen), WP-20b (public register page, holds, fulfil, manage page, held confirmations, the switch), WP-20c (registrations desk and exports).

**Corrections** (the implementation prompt wins):

- `registration_pages` holds the register-page copy and the on/off switch. `use_book_registration` defaults to false. Saving page copy does not change the switch.
- WP-20b: free tickets increment `taken` (not `held`). Undo is `taken = taken - n`.
- The throttle key is `register:` plus a hash of the IP. A raw IP is never stored.
- When `persons_name_no_email_uq` matches, link that no-email person and add the task `Web registration: check ${display_name} (matched by name only)`.
- `saveAgreement` stores `publicCopyHtml(html)` when that returns HTML, otherwise the trimmed text.
- Registration codes in this package are `Ryy-XXXX` (Crockford).
- WP-20b does not take payment, hold seats for paid tickets, open the desk, register minors, accept promo codes, or send mail. Confirmation rows stay `held`.
- While `use_book_registration` is false, `/p/<slug>/register` answers 404 and the conference Register buttons keep the typed link.

### WP-21 Stripe in test mode

`docs/PAYMENTS.md`, **Phase 2**. Also add `offers` to the event JSON-LD (WP-12): price range, `availability`, `validFrom`.

October 2026: the chapter uses in-book registration with a Stripe Payment Link hand-off (WP-47–49b, 81, 82); see PAYMENTS.md, Current model.

### WP-22 Minors, groups, safe-environment records

`docs/PAYMENTS.md`, **Phase 3**, with D4 (default: no admission without consent). Also, from review §4, add safe-environment fields to people:

- program
- training date
- diocese
- background check date and expiry
- letter of suitability (requested / received / expires) for visiting clergy

A desk list shows "Volunteers with minors: cleared / not cleared". Viewers never receive medical or emergency fields from the server.

### WP-23 Audit log everywhere

The `audit_log` table comes from WP-20. Write a row for:

- invites, role changes, disable and restore, reset links
- site publish, unpublish, remove
- every export
- merges (WP-30) and forgets (WP-38)

Add an admin-only "Activity" list on the Chapter desk, with filters by action and date.

### WP-24 Two-step sign-in and sign-in limit

An admin sets up two-step sign-in at `/account/security`. The setup key is shown as text, with a link that opens an authenticator app on this device. Backup codes are shown once, after the code is confirmed. Two-step sign-in is on only after that confirmation. Sign-in then asks for the code or a backup code. A backup code works once.

`REQUIRE_TWO_FACTOR=on` requires it for admins. `off` does not. A blank flag requires it only when `VERCEL_ENV` is `production`. Editors and viewers are never blocked. An admin who has not enrolled is sent to `/account/security`, and a direct call to an operator server function is refused until they enroll. An admin cannot turn it off while it is required. Another admin can reset an operator's two-step sign-in, which ends that operator's sessions and writes `two_factor_reset`. Resetting yourself is refused.

Email sign-in, sign-up, and password reset are limited to 5 attempts in 60 seconds, stored in the database. A Preview clear also removes two-step rows and sign-in limit rows and turns two-step sign-in off. Production does not.

**Done when:** an admin without two-step sign-in cannot use the book while it is required, an enrolled admin signs in with a code, a backup code works once, the sixth sign-in in a minute is refused and still counts after a restart, and editors and viewers are unaffected.

`REQUIRE_TWO_FACTOR=off` on Production is a temporary setting.

October 2026: the chapter uses in-book registration with a Stripe Payment Link hand-off (WP-47–49b, 81, 82); see PAYMENTS.md, Current model.

### WP-25 Go live

`docs/PAYMENTS.md`, **Phase 4**: human tasks H6–H8, then:

- a $1 live ticket and its refund
- then open registration

Code: a small "Test mode" banner on the registrations desk whenever the Stripe key starts with `sk_test_`.

October 2026: the chapter uses in-book registration with a Stripe Payment Link hand-off (WP-47–49b, 81, 82); see PAYMENTS.md, Current model.

### WP-46 Conference page section order

`site_items.section_order` (migration 0032) sets the order of sections on the conference page. An empty value keeps the default order.

**Done when:** a filled order is what the page shows, and a blank order leaves the default.

### WP-47 Registration integrity before switching on

One transaction locks the event row. The duplicate check runs inside that lock. Agreement and consent texts are bound to the version the visitor was shown.

**Done when:** two submissions cannot pass the duplicate check outside the lock, and the stored texts are the ones on the page.

### WP-48 Pay with a Stripe Payment Link

Ticket payment links (migration 0033). A paid registration stays 'pending' until the desk marks it paid.

**Done when:** each paid ticket can store a Payment Link, and a paid registration is 'pending' until marked paid.

### WP-49 Registration form details

Housing, meals, accessibility, emergency contact, badge affiliation, and the refund acknowledgement (migration 0034). Emergency fields stay hidden from viewers.

**Done when:** the form stores those details, and a viewer never receives the emergency fields.

### WP-49b Registrations update People

Blank People fields fill from the registration. A difference goes to one-click Apply or Dismiss.

**Done when:** a blank field is filled, and a difference waits for Apply or Dismiss.

### WP-81 Registration safety before switching on

Holds lapse after hold_hours. Cancel restores the earlier RSVP. A role from the form goes to review. Duplicates match on the attendee email (migration 0035).

**Done when:** a hold older than hold_hours can be released, cancel puts the earlier RSVP back, and the same attendee email cannot register twice.

### WP-82 Money, spam and docs before switching on

An admin sets a ticket's payment link. An issued ticket's price waits out pending holds and needs the new price typed back. On Production, registration stays closed unless both spam-check keys are set. Mark paid and refund record the Stripe id. Register, consent, and pay links share one gate.

**Done when:** those rules are in the book, PAYMENTS-RUNBOOK.md is the treasurer's note, and in-book registration stays off until the chapter turns it on.

### WP-83 Forget, purge and viewers reach registration data

Forget also clears registration form answers, emergency contacts, the consent link, and that person's name in confirmation emails. A consent they signed as a guardian keeps its date and loses their name and contact details. The after-event purge stays admin-only and stays 30 days after the event. It clears health and emergency details, dietary and accessibility needs, notes, roommate names, and guardians' phone and email, and it keeps names, tickets, payments, housing nights, and signed consent names and dates. Viewers see a Needs care badge and do not receive contact, health, consent, or review fields. A paper consent clears the consent link. An attendee email is blank or a valid email. Housing nights are at most 7 lines of 80 characters. New throttle keys and new consent signed-ip values use a keyed hash when BETTER_AUTH_SECRET is set. Existing rows stay as they are until an admin runs Forget or the purge.

**Done when:** an admin Forget and the after-event purge remove those fields and keep what this package lists, a viewer cannot open a mailing or see registration contact or health details, and existing rows stay unchanged until an admin runs Forget or the purge.

### WP-84 Homepage control

Editors choose the top of the public page (nothing, the next featured event, or one published item), the order of the five homepage sections, and the order of each shelf. Dated events stay in date order. An event with no start date stays on the homepage until it has a date or is unpublished. Past events can fill an optional embed hook. With the new columns empty, /site and the public feed stay as they are.

**Done when:** an editor can set the top, the section order, and the list order, and an empty homepage setting leaves /site and the feed unchanged.

### WP-85 Export attendee emails from an event

An editor exports one event's guest emails from the event page. The list is people who said yes, people who came, or everyone who has not declined. Outlook gets a CSV. Bcc gets the addresses copied. Forgotten, unsubscribed, do-not-contact, and deceased people are left out, and so is a guest with no email address. The export writes one activity-log row and does not change the guest list.

**Done when:** an editor can download the CSV or copy the Bcc list, a viewer does not see the button, opted-out people and guests without an email are left out, and the only write is that activity-log row.

### WP-86 Security updates within the current version ranges

The lockfile moves zod, vite, seroval, fast-uri, source-map-js, and better-auth to their patched versions inside the existing ranges. package.json and the code do not change. The better-auth advisories stay open until WP-87.

**Done when:** npm audit --omit=dev lists only the better-auth advisories and every check is green.

### WP-87 Better Auth 1.7

The library moves to 1.7.27. The sign-in tables are unchanged. Generic OAuth sign-in uses signIn.social and the /callback/<providerId> return address.

**Done when:** npm audit --omit=dev reports 0 vulnerabilities, every check is green, and email and password sign-in works on the Vercel Preview.

### WP-88 Colour theme for a conference page

An editor sets a colour theme on a conference page: parchment (today's colours), a preset, or four custom colours. The theme changes only that conference page and its register page. The highlight colour is for stripes and borders, not for text. Until a theme is chosen, the public pages stay as they are.

**Done when:** a conference can store a preset or a readable custom theme, an unreadable custom theme cannot be saved, and a page with no theme renders as it does today.

### WP-89 A photo is deleted only when nothing uses it

A picture file is removed only when no shelf item, session, or speaker in the chapter still uses it. Removing a session that shares a photo with a speaker leaves the file. A photo that nothing uses is deleted. A missing file is shown as no photo: the conference page and its speaker pages use the initials placeholder, and the editor says to upload the photo again. The stored id is left as it is on read, and a missing file is not restored.

**Done when:** a photo shared by a session and a speaker stays when the session is removed; a photo with no remaining use is deleted; a missing file shows as no photo on the conference page and its speaker pages; the editor shows "Photo missing — upload it again."

### WP-90 Return from Stripe after payment

Clicking Pay stores the registration's manage token in that browser for up to 24 hours. A fixed return page sends the buyer back to that registration. The Payment Link keeps its address, and nothing is written on the server.

**Done when:** after Pay, opening /p/<slug>/paid in the same browser lands on /r/<token>?paid=1, which shows the thank-you notice and only the small "Payment didn't go through?" link; opening that return page with nothing stored, or with a stored value older than 24 hours or malformed, shows the thank-you page with "Back to the event page" and removes the stored key; without ?paid=1 the manage page, the register page, and every other public page look as they do today and the Pay links still go to the same Stripe URL; the Registration setup page shows the return address; there is no migration and no server write.

### WP-91 Close the preview sign-in doors on the hosted app

On a hosted app (`VERCEL_ENV` or `BETTER_AUTH_URL` is set), bearer tokens and gate identity stay unloaded, and broker sign-in stays off unless its flag is `on`. Production trusts only its own origin. A preview build clears sign-in sessions in its own copy. An admin can sign everyone out. The workspace and a local machine stay as they are.

**Done when:** a hosted request cannot sign in with a bearer token or a gate header; production will not send a password reset to another site; a preview build empties its own session and verification tables and a production build does not; an admin can sign everyone out and an editor cannot; a build missing a required variable fails and names it; there is no migration.

### WP-92 Never refuse money

The public registration form no longer releases lapsed holds. An editor releases them with "Release lapsed holds". Mark paid accepts an expired registration and puts the person back, even if the event is full, with a red note. One Stripe payment id can be recorded on only one registration. A ticket price cannot change while any unpaid hold remains, lapsed or not.

**Done when:** a lapsed hold stays pending until an editor releases it; marking that expired registration paid restores the attendee, the seat, the participation, and the held mail, and the desk shows "Paid after hold expired."; a full event still accepts the payment and the note ends "Over capacity."; a cancelled or refunded registration is still refused; the same payment id cannot be recorded twice; changing a price is refused while any unpaid hold remains.

### WP-93 Registration abuse limits

Successful registrations are limited to 5 an hour from one address, and one purchaser email can hold at most 3 live registrations for an event. Only the honeypot, the spam check, and the already-registered refusal count toward the 10-an-hour lock-out. A web sign-up that links to an existing contact always leaves one task. Two people who share an email are told to leave the second email blank. After a refusal the spam-check widget starts over.

**Done when:** the sixth success in an hour is refused and creates nothing; a fourth live registration for the same purchaser email is refused until one is cancelled; ten "is full" or terms refusals do not lock the address out; a linked contact always gets one task and a new person gets none; the two duplicate sentences differ; the widget resets after a refusal.

### WP-94 Public copy and security headers

Class tokens that can move or cover the page are dropped when copy is shown, and `.announcement-html` forces static position so copy stays in the page flow. Margin values that use `calc(`, `min(`, `max(`, `clamp(`, or `var(` are dropped. `id` is no longer kept. The content security policy is enforced; `CSP_MODE=report` sends the report-only header instead. Registration and consent link pages show a fixed sentence when the loader fails, send `Cache-Control: no-store`, and the payment thank-you does not claim a payment was received. No migration.

**Done when:** a covering class overlay cannot sit over a public page; the live class names still render; a hosted response sends an enforcing content security policy; `/login`, the home desk, `/site`, a conference page, its register page, and a `/r/` page load with no policy violations; `/r/` and `/c/` send `Cache-Control: no-store` and do not print raw errors.

### WP-95 Guards and CI

A Preview whose database is production's, or that cannot show it is a different Neon endpoint, refuses to run. Server functions and sign-in fail with "This preview is not connected to a preview database." and no connection is opened. Production, a local machine, and the workspace stay as they are.

`scripts/migration-baseline.json` pins the SHA-256 of every migration that has already run (`0001` through `0039`, not `migrations/auth/`). CRLF is folded to LF before hashing. The baseline only grows. A changed or missing pinned file fails the guard. A file that is not pinned is statement-checked whatever its number, and that number must be higher than the highest pinned number. Files already pinned and numbered below `0019` stay exempt from the statement rules.

`scripts/clear-operational-book.mjs` is deleted. `npm test` applies each migration on an in-memory database, and applies each file numbered 0019 or higher a second time immediately. A second call to the applier, with every file already recorded, finds nothing left to run. CI runs `npm run build` with no `DATABASE_URL`. Vercel and the README install with `npm ci`.

`translate: none` lives in the `.announcement-html :where(*)` rule, beside `scale` and `rotate`, so the built stylesheet keeps `translate:none!important`.

**Done when:** the migration apply test passes and the suite is larger than 701 tests; a one-byte edit of an old migration fails the guard with "must not change"; a preview pointed at production's endpoint sends no query; a different endpoint is allowed to connect; `npm run build` passes with no `DATABASE_URL`; `npm ci` leaves the lockfile unchanged; the built stylesheet contains `translate:none!important`.

### WP-102 People and event basics

- **Exports.** Nametags include guests typed in by name. Meal lines count ticked diets as well as typed ones, on the desk and in the caterer file. The attendee export adds the form answers after its existing columns, and never guardian details or medical notes. An editor can export a saved list.
- **People.** A person's roles are edited on their page. At least one is needed, and an older role that is no longer listed is kept.
- **Events.** The title is edited on the event page. A title in use is refused. The public web page keeps its own title.
- **Close door** asks first, writes an activity entry with the guests it marked, and can be undone. Undo changes only those guests who are still marked no-show.
- **Home** lists overdue and undated tasks apart from "Due this week", which is today and the next six days.

**Done when:** a typed guest is on the nametags; a ticked diet counts for its meal; the attendee export's first 15 columns are unchanged; a saved list exports everyone on it; roles and titles can be changed; closing the door and undoing it leaves every guest as before; an overdue task is never under "Due this week".

### WP-105 Adults-only registration

An event with no guardian consent text takes adults only. On the register form a required "18 or older" confirmation for each person replaces the "Under 18" box, and the server refuses a registration that lacks it. The confirmation is checked, not stored. A guardian text that was cleared counts as none. An event with a guardian consent text keeps the "Under 18" box and the guardian block. Registrations already made are not changed.

**Done when:** without guardian text, the form and the server both refuse a person who is not confirmed; with guardian text, the form and the minors path work as before.

### WP-106 Housing information request

The register form has an optional box for each person: "Please send me housing and hotel information". The chapter sends that information by hand; the book sends nothing. The answer is kept with the person's other form answers (`housingInfo`), so there is no migration. The box is the whole Housing section.

The form no longer shows the event's housing text or asks about lodging, nights, room sharing, or a roommate, and Registration setup no longer has the Housing information and Housing nights boxes. Nothing stored is changed: the event's text stays in its columns, unused, and saving the setup page leaves it alone. Lodging answers given before still show on the desk and in the files. Room share is blank for a person who was not asked.

On the Registrations desk, "Copy housing emails" copies the address of each active person who asked, or the purchaser's when that person gave no email. The attendee's card says "Wants housing information". The attendee and housing files gain a `wants_housing_info` column after their existing columns, and the housing file also gains `purchaser_email`. The cell is blank when no form answers were stored.

**Done when:** a ticked box is stored and shown on the desk, in both files, and in the copied addresses; an unticked box does not stop a registration; a cancelled person is not in the copied addresses.

### WP-107 Header link to the chapter website

The chapter's name at the top of the conference page and of the register page links to the chapter website, as "Chapter home" at the foot of the conference page already does. It used to open `/site`, the book's own plain list. `/site` itself is unchanged.

**Done when:** the header link opens the chapter website from the conference page, the register form and the confirmation; the words and look of each page are unchanged.

### WP-109 Conference start and end times

An editor sets a conference's start and end, date and time, under Planning on its event page. They are saved in the event's time zone, and the end must be after the start. The end may be blank. Nothing stored changes until an editor saves.

- "Add to calendar" on the public page uses these times when that page shows a single day that matches the start.
- The last day for deleting health details, and "The event is over" for held mail, count from the end once there is one.
- The public page's own dates stay on Website.

**Done when:** 8:00 AM to 8:00 PM saves and shows again unchanged, and the calendar file carries both; an end at or before the start is refused; a viewer sees no form; a Gold Mass page is unchanged.

### WP-110 Cost and logistics for an event

An editor lists cost and logistics under "Cost and logistics" on any event's page on the Events desk: a heading of their choice and the details under it, in any order. They are kept in `event_details` (migration 0041) and show as "Cost and Logistics" on that event's public page, for a conference and for an ordinary event page. Nothing shows until an entry has details, so every page is unchanged until an editor adds one.

- "Add ticket prices" shows the tickets on sale and their prices, read from Registration setup each time the page opens. Prices are not typed a second time.
- On a conference page the section comes after the program. On the Events desk it is below Sessions, or below Program for a Gold Mass. Website, "Page sections", moves it.
- In plain text, a typed web address becomes a link.
- "Clone for next year" does not copy the entries. The full export has them in `event_details.csv`.

**Done when:** an entry with details shows and one without does not; a changed ticket price shows without editing the entry; a viewer can read the list but not change it; a page with no entries is unchanged.

### WP-111 Session types and end times

On a conference's event page, each entry under Sessions has a type (check-in, conference, Mass, dinner or talk), a start and an end. They are entered when the session is added, or later on its card, in the event's time zone. The type is `event_sessions.kind_key` (migration 0042); a session saved without one is a talk, as before. The end goes in the existing `event_sessions.ends_at`.

- The public program shows the start and end, and the type unless the title already says it. Only a talk links to an abstract or can be a keynote.
- Days are still used only when every session has a start (WP-13). Until then each card shows its own day, time and type.
- Only times are asked for. The day is the conference's own, from Starts under Planning. A conference of several days also asks which of its days; one with no start asks for a date.
- If the conference moves to another day, each session stays where it was saved and its card says so. Saving the session moves it.
- An end needs a start and must be after it, on the same day. The end may be blank.

**Done when:** a Mass with a start and an end shows both on the public page and is not called a talk; an end at or before the start is refused; a talk with a speaker still shows as a talk; a stored session with no type looks as it did.

### WP-112 More session types

The type list under Sessions is now check-in, breakfast, welcome, conference, talk, panel discussion, workshop, poster session, break, lunch, tour, prayer, confession, Mass, reception, dinner, closing remarks and other. The list is `SESSION_KIND_KEYS` in `src/lib/crm/session-rules.ts`. There is no migration, and stored sessions keep their type.

- "Other" is for anything not in the list. It needs a title, and the public page shows the title without a type.
- A session of type workshop is in the program, at its time. The separate "Workshops" section still lists only what is added as a Course under Website, so enter a workshop in one place, not both.

**Done when:** a lunch with a start and an end shows both on the public page; an "Other" without a title is refused, and with one shows no type, whether or not it has a time; every stored session looks as it did.

### WP-113 Sessions in time order

The Sessions list on a conference's event page is in order of start time, so a session added late, such as lunch, takes its place in the day. Sessions that start together are in title order, as in the public program. A session with no start comes last, in the order it was added. Only the order of that list changes: nothing stored is rewritten, there is no migration, and the public page is as it was.

**Done when:** a lunch added after a dinner is listed before it at once; changing a start moves the session; one with no start is last; the public page is unchanged.

### WP-115 Attendee app, before the event

A phone page for one event. It is off until an admin turns it on under "Attendee app" on the event page, so every page is unchanged until then. Settings are in `attendee_apps` (migration 0043).

- `/p/<slug>/app` is open to anyone. It shows the program, speakers and news from the published page, and the directions, parking and map that an editor types on the desk. It is not listed by search engines.
- `/a/<token>` is one attendee's own link. It adds "My ticket" and "People". Only the link's hash is kept, in `attendee_app_links`.
- An attendee gets a link from the registration page (`/r/<token>`), which has a button for each attendee. That makes the purchaser able to open the app of everyone they registered. That ends when the attendee turns on private messages (WP-120).
- On the Registrations desk, "New app link" makes a new link and ends the attendee's earlier ones.
- The check-in code opens the check-in desk at that attendee. Staff scan it with a phone's camera while signed in. It is not the private link, and it gives an attendee nothing.
- A registration awaiting payment opens the app without a check-in code or the people list. A cancelled, refunded or lapsed one opens nothing.
- No one is in the people list until they join it. The list shows a name, two short answers, and an email only if that person ticks the box. Minors cannot join or see it.
- Stars on sessions stay on the phone.

**Done when:** with the app off, `/p/<slug>/app` is not found and the registration page is unchanged; a scanned code shows one attendee on the check-in desk; a person who did not join, a minor and an unpaid registration are not in the people list; a replaced link stops opening.

### WP-118 Attendee app, comments and photos

Comments are off until an admin turns them on under "Attendee app" on the event page. Until then the app has no Comments tab. Turning them off hides them and deletes nothing. Tables are in migration 0044.

- An adult with a complete registration and their own link can read and post. Others see why they cannot. Each comment shows the name on the registration.
- A comment is for everyone or for one session. "Comments" on a session in the schedule opens that session's comments. There are no replies to one comment.
- A comment holds up to 1,000 letters and 4 photos. Limits are in `attendee-comment-rules.ts`: 30 comments an hour and 40 photos for each person, and 600 photos for the event.
- The phone makes each photo smaller before it is sent. The server takes only JPEG, up to 350 KB, and removes the place, time and phone details. Photos are in the database, about 200 MB at most, and open only under a private link.
- An attendee can delete their own comment and report someone else's. A reported comment stays up until staff remove it.
- Editors see comments on the desk, reported ones first, can search them by name or words, and can remove them. A writer whose ticket is refunded or cancelled is marked. A removed comment cannot be brought back. The activity log says who removed one, not what it said.
- The purchaser can open the app of everyone they registered (see WP-115), so they could post under those names, until that person turns on private messages (WP-120).

**Done when:** with comments off, the app is as it was in WP-115 and nothing can be posted; a minor and an unpaid registration cannot read comments or open a photo; a posted photo holds no location; a reported comment is first on the desk, and removing it removes its photos.

### WP-120 Attendee app, private messages

Messages are off until an admin turns them on under "Attendee app" on the event page. Until then the People tab is as it was. Turning them off hides them and deletes nothing. Tables are in migration 0045.

- **Each attendee turns messages on for themselves.** That gives their app a new link and ends every earlier one, and the registration page can make no more. So whoever registered them cannot open their app or read their messages. Only "New app link" on the Registrations desk makes another. One gap stays: a purchaser who turns messages on in someone else's app, before that person does, writes under that name until staff make a new link.
- **A new link from staff starts empty.** Its holder turns messages on again and sees nothing from before, so staff cannot read old messages by making a link.
- Both people must be in the people list for a first message. Either can answer after that, even after leaving the list. Someone who gets no answer can send 3 messages. Other limits are in `attendee-message-rules.ts`: 60 messages and 10 new people an hour.
- Either person can block the other. The blocked person sees the same words as when someone is away.
- **Staff can read a conversation only if one of the two reports it.** They see what was written up to the report, and the activity log records that they read it. Closing the report ends their access. Staff can stop one attendee from sending, and allow it again.
- The app looks for new messages while it is open. There are no phone notifications yet.

**Done when:** with messages off, nothing shows and nothing can be sent; after an attendee turns messages on, the links made before do not open and the registration page offers none; a minor, an unpaid registration and a blocked person cannot write; the desk shows no message without an open report; Forget, a transfer and the after-event purge delete the messages.

---

## Data quality and reach

### WP-30 Merge people

On a person page, "Merge with…" picks the other record and shows the two side by side, field by field.

- The survivor keeps chosen fields. Every link moves to it: affiliations, participations, touches, tasks, roles, registrations, relationships, tags.
- The other email becomes a secondary email (WP-34).
- Write an audit row. Admin or editor.

**Tests:** the pure field-merge function.

### WP-31 CSV import with duplicate preview

People → Import:

1. Upload a CSV and map its columns.
2. The preview sorts each row as **new**, **matches an existing person** (by any email), or **possible duplicate** (same name, and the same city or partner).
3. Import creates only the new people, with `source = 'import'` and `news_consent = 'unknown'`. It never overwrites; differences are listed as review tasks.

Up to 2,000 rows per file.

**Tests:** the row classification.

### WP-32 Full export

Chapter → Export (admin): a CSV for each of people, affiliations, partners, events, participations, and touches, with `csvCell`, zipped. Write an audit row. Also documents "Restore to a Neon branch once a quarter" in `docs/HOSTING.md`.

### WP-33 Tags and saved segments

- **Tables:** `tags` and `person_tags`. Tags can be added from the person page and from lists.
- **Segments** are saved filters: roles, tags, partner type, city or state, attended event X, excluding unsubscribed, do-not-contact, and deceased. They are stored as JSON.
- **Mail compose** gains the audience "Saved segment".

**Tests:** segment filter to SQL conditions (pure).

### WP-34 Secondary emails

`person_emails` (person, email, label), unique per chapter on `lower(email)` across primary and secondary addresses. Duplicate checks, web matching (WP-20), and import (WP-31) look at all of them.

### WP-35 Task assignee and "My tasks"

`tasks.assignee_user_id` (optional). Home shows "My tasks" for the signed-in operator; the hat still shows.

### WP-36 Engagement counts

- **Person page:** "Events attended: N · last: <date>".
- **Partner page:** "People who came through this house: N", counted from participations whose person is affiliated with the partner.

### WP-38 Forget a person

Admin action:

- Clear names, contact details, notes, and dietary to "Removed", and delete relationships and secondary emails.
- Keep participations for counts.
- Write an audit row.
- Ask for the typed name to confirm.

---

## Pages (review §9)

### WP-40 Content model: pages, drafts, revisions, redirects

**Steps:**

1. **Migration.** `site_items` add:
   - `status` (`draft` / `review` / `published` / `archived`)
   - `parent_id`
   - `publish_at`, `unpublish_at`
   - `updated_at`, `updated_by`
   - `seo_description`, `share_image_id`, `noindex`

   **No backfill (Rule 1).** `status` is empty for existing rows, and readers treat an empty status as today's behavior: `published = true` means published, and false means draft. `status` is written only when an editor saves the item, and `published` is kept in step. Add kind `page` to `SITE_KINDS` and to the validator.
2. **Revisions.** Table `site_item_revisions (id, chapter_id, item_id, snapshot jsonb, saved_by, saved_at)`, written on every save. The editor gets "History": list, compare, restore.
3. **Redirects.** Table `site_redirects (chapter_id, from_path, to_path, created_at)`, added automatically when an address changes. `/p/<old>` answers 301 to the new address.
4. **No silent overwrites.** A save sends the `updated_at` it loaded. The server refuses when the row changed since: "Someone else saved this page. Reload to see their changes."
5. **Archive, not delete.** Remove becomes Archive, and Archived items can be restored.
6. **Scheduling.** `publish_at` and `unpublish_at` are honored by the public readers (no background job needed).
7. **Ordering.** Drag-to-reorder within each shelf writes `sort_order`. Events keep date order (WP-11).
8. **Page tree.** Standalone pages (kind `page`, optional `parent_id`) appear at `/p/<slug>` and in the Website desk's "Pages" tab as a tree.

**Done when:** an editor can create an About page as a draft, preview it, schedule it, publish it, change its address without breaking the old one, and restore an earlier version.

**Tests:** the status/schedule visibility function, redirect lookup, and the concurrency check.

### WP-41 Media library with PDFs

**Needs:** H10.

1. **Storage.** Add `@vercel/blob`. Browsers upload **directly** to Blob with a server-issued token; Vercel functions cap a request at about 4.5 MB.
2. **Table.** `site_files (id, chapter_id, url, name, mime, size, alt, uploaded_by, created_at)`. Pictures, and PDFs up to 20 MB.
3. **Media tab** on the Website desk:
   - upload, search, alt text (required for pictures), replace, delete (blocked while a page uses the file)
   - "Copy address" for use in `<section>` HTML
4. **Documents.** A Documents item can point at a library PDF.
5. **Existing pictures.** Keep `site_images` as they are; the picture picker offers library files too.

**Done when:** an editor uploads a 10 MB PDF and a picture with alt text, and uses both inside `<section>` copy.

### WP-42 Menus

1. **Table:** `site_nav (id, chapter_id, menu 'main'|'footer', label, item_id, url, parent_id, sort_order)`.
2. **Menus tab** on the Website desk: add, nest one level, reorder, pick a page or type a URL.
3. **Feed:** `/api/public-site` gains `nav: { main, footer }`.

### WP-43 SEO fields, sitemap, robots

1. **Editor fields:** description (160 characters), share picture, and "Hide from search". `head()` (WP-12) uses them.
2. **Server routes:**
   - `/sitemap.xml`: published, non-hidden pages, events, conference, and talks, with `lastmod` = `updated_at`
   - `/robots.txt`: allow public pages, disallow the leadership desks and `/api/`, and point to the sitemap

### WP-44 Option A: page and menu hooks for GoDaddy

**Needs:** D1 = A. For B, do only step 1, for the homepage, as the interim.

1. **Page hook.** `chapter-site.js`: `data-scs-page="<slug>"` fills the element with that page's `<section>` body from a new feed field. It uses the same `safeSection` check.
2. **Menu hook.** `data-scs-nav="main"` renders the menu as a `<ul>` of links.
3. **Docs.** Update `docs/PUBLISH.md` with the new hooks.

### WP-45 Option B: the book serves the public site

**Needs:** D1 = B and H13. Build it on a branch, and switch DNS only when every GoDaddy page exists in the book.

1. **Split by host.** The public site is served on `PUBLIC_HOST` (for example `scs-wisconsin-usa.org`) and the leadership book on its own host (for example `book.scs-wisconsin-usa.org`), from one deployment, split by the `Host` header in a Nitro middleware.
   - The public root `/` is the public home. Desks are not served on the public host.
   - Update `BETTER_AUTH_URL` and the CORS rules.
2. **Public layout:**
   - a header with the main menu, a footer with the footer menu and contact
   - a chapter theme (the existing parchment, ink, and bronze), not a copy of the GoDaddy design
3. **Home page.** Composed on the Website desk from ordered blocks: hero, upcoming events, announcements, articles, documents, courses, and free `<section>` blocks.
4. **Old addresses.** Import the old GoDaddy addresses (H13) into `site_redirects`, for example `/formsubmitter.html` → the register page.
5. **Content comes over by editors, not code.** Each GoDaddy page is re-created in the book by an editor. Nothing is scraped and rewritten.
6. **Checklist before the switch:**
   - the chapter has compared each GoDaddy page with its book page, side by side, and approved it
   - every old address redirects
   - the sitemap is live
   - forms work
   - the embed script is no longer needed

---

## Mail

### WP-50 Registration mail

Sends registration confirmations and payment messages. `docs/MAIL.md`, "As built", describes it, and "Switching it on" lists the steps for the host and the DNS.

### WP-50b The rest of mail

**Needs:** WP-50 switched on.

- letters and newsletters from the Mail desk, with a real unsubscribe link and a postal address
- the password-reset callback (WP-16) sends email
- "Find my registration" and the reminders in MAIL.md, "After mail is on"

### WP-114 Automatic payments and receipts

Stripe reports each card payment to `/api/stripe/events`, signed with `STRIPE_WEBHOOK_SECRET`. The book finds the registration by the code its pay link carried, checks the amount, records the payment and marks the registration paid. Each event and each payment is handled once. A payment that does not fit changes nothing and becomes a task for the treasurer. "Mark paid" on the desk still works and uses the same steps.

Whoever paid gets one email: a thank-you, the receipt, the registration, and the event's public details (when, where, program, speakers, and cost and logistics) as the page shows them at that moment. It replaces the short "Payment received" message.

A person's page lists their events with the date and how they stand: attended, registered and paid, payment due, cancelled or refunded. Registering already adds the person to the book when they are new. There is no migration.

**Done when:** a signed payment marks its registration paid and sends one email; the same event or payment sent again changes nothing; a wrong signature is refused; a wrong amount, an unknown code, and a payment for a paid, cancelled, refunded or free registration each leave the registration as it was and make one task; an expired registration is put back with its red note; a check or cash payment sends the same email.

### WP-116 Payment messages for automatic payments

What a payer reads no longer suggests that a person must record the payment first. The return page, the thank-you page, the sign-up email and the attendee app now say that a card payment is usually confirmed within a few minutes, or that something happens once the chapter receives the payment, which also holds for a check or cash. They still say not to pay twice, and the two pages shown after a card payment say when to contact the chapter. Only the wording changes.

### WP-117 Closed tickets, transferred tickets and the end of the attendee app

Fixes that must be in before the attendee app is turned on. There is no migration.

- A refunded, cancelled or expired ticket says "Do not admit" on the check-in desk, in the list and when its code is scanned, and has no "Attended" button. The server refuses it too. Staff can still let the person in: by setting them to attending on the guest list, or with Walk-up, which asks first.
- "Rename" on the Registrations desk asks whether it is the same person or a different one. For a different person the ticket and the guest-list row move to the new person's own contact (matched by email, or added), and the earlier holder's guest row goes back to what it was. The earlier holder's email, form answers, emergency contact, app links and people-list entry are deleted from the ticket. It is refused when the new person already has a ticket for the event, or the ticket is already checked in. Forget still finds the name of someone who gave a ticket away.
- The after-event purge turns the event's app off. From 30 days after the event the app cannot be turned on, so no link outlives the purge.

**Done when:** a saved picture of a refunded ticket's code opens a "Do not admit" message; after a ticket is given to someone else the earlier link opens nothing and the people list shows neither person until the new one joins; the check-in desk shows the new person, also after the earlier one registers again; a spelling fix keeps the link; after the purge the purchaser cannot make a link.

### WP-119 The same email for free registrations

Someone whose registration is free gets the email a payer gets, as soon as they register: the thank-you, the receipt with $0.00 as the amount, the registration, and the event's public details. Only the lines about the payment differ. It replaces the short "You're registered" message, which nobody gets any more. There is no migration.

**Done when:** a free sign-up sends one email with every section a payer's has; a sign-up that owes money still gets the request to pay first; a public page that cannot be read leaves the event details out and never stops the registration.

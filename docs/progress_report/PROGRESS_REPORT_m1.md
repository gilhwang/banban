# Banban — M1 Progress Report

> Milestone **M1 (MVP · Core Ledger)**. Tracks work completed against `docs/setup/SETUPGUIDE_M1_banban.md`.
> Status as of **2026-07-01**.

## Status at a glance

| Phase | Scope | Status |
|-------|-------|--------|
| **A** | Backend: invites, RPCs & balances | ✅ Done & verified |
| **B** | Edge Functions (money-write path) | ✅ Done & verified |
| **C** | Regenerate client types | ✅ Done & verified |
| **D** | Client: auth gate + data layer | ✅ Done (typechecked) |
| **E** | Screens | ✅ Done (typechecked) |
| **F** | Wire up, run & self-test | ✅ Done (bundle + backend e2e; on-device pass pending) |
| **G** | Deploy backend & ship to TestFlight | 🟡 Partial — DB + types on cloud; **functions blocked by Supabase incident**; TestFlight not started |

Nothing committed yet (guide commits in Phase G3). Verified locally against the Supabase stack (Docker + `db reset` + `functions serve`).

---

## Phase A — Backend: invites, RPCs & balances ✅

New timestamped migrations under `supabase/migrations/` (M0 files untouched):

- `20260701121826_group_invites.sql` — `group_invites` table (single-use, TTL tokens) + index + members-read RLS policy + revoked client writes.
- `20260701121827_ledger_rpcs.sql` — `SECURITY DEFINER` RPCs: `create_group`, `create_invite`, `accept_invite`, `create_expense` (even split, remainder rotates by expense id); `execute` revoked from `anon`/`authenticated`.
- `20260701121828_balances_view.sql` — `group_balances` view (`security_invoker = on`) = paid − owed; `select` granted to `authenticated`.

**Verified:** `db reset` replays all migrations; `db diff` shows no drift; `$100 ÷ 3 → 3334/3333/3333` (Σ = 10000, deferrable trigger never fires); invite single-use enforced; balances net to 0; creator added as `owner`.

**Deviation:** `balances_view` bumped from `…121827` → `…121828` — the CLI produced two files sharing one timestamp, which collides on the `schema_migrations` primary key.

---

## Phase B — Edge Functions (the only money-write path) ✅

Under `supabase/functions/` (pattern: authenticate caller → re-verify membership → call RPC as `service_role`):

- `_shared/util.ts` — `userClient` (RLS-scoped), `adminClient` (service_role), `cors`, `json` helpers.
- `create-group/index.ts`, `create-invite/index.ts` (membership check), `accept-invite/index.ts`, `create-expense/index.ts` (validation + membership check).

**Verified end-to-end** via `functions serve` + minted test JWTs:

- Happy path: create-group → create-invite → accept-invite → create-expense all succeed.
- Auth gating: no JWT → `401`; non-member → `403`; reused invite → `400`; bad amount → `400`.
- **Negative path:** direct PostgREST insert into `expenses` with a user JWT → **denied** (`42501`).
- Balances net to 0; odd split `$100.01/2 → 5001/5000`.

**Two M0 gaps found & fixed with new migrations** (surfaced only when calling through the functions, not in Phase A's superuser psql test):

- `20260701123631_read_grants.sql` — M0 wrote "members read" RLS policies but never `GRANT SELECT` on base tables to `authenticated`; Postgres requires both, so member reads failed `permission denied`. (Hosted Supabase supplies this via default privileges; local does not.)
- `20260701124433_split_trigger_secdef.sql` — the deferrable `check_split_sum` trigger fires at COMMIT, after the `SECURITY DEFINER` RPC exits and the role reverts to `service_role`, so its reads failed `permission denied for table expenses`. Made it `SECURITY DEFINER` (like M0's `handle_new_user`).

> **Migration count:** M1 now has **5** new migrations, not the 3 the guide's exit checklist mentions — the last two are corrections. Phase G's `db push` applies all five.

---

## Phase C — Regenerate types ✅

- `app/lib/database.types.ts` regenerated from the local schema (`supabase gen types typescript --local`), 424 → 522 lines.

**Verified present & correctly shaped:** `group_invites` table; `group_balances` view (`Row: { group_id, net_cents, user_id }` + FK relationships); RPC signatures `create_group`, `create_invite`, `accept_invite`, `create_expense` (`p_members: string[]`, `p_amount: number`, …). Types match the arg shapes Phase D's `api.ts` will send.

> These are `--local` types; Phase G1 regenerates the cloud-accurate version with `--project-id <ref>` after `db push`.

---

## Phase D — Client: auth gate + data layer ✅

**Lib consolidated under `app/src/lib/`.** The `tsconfig` alias `@/*` → `src/*`, so the guide's dual import hint (`@/lib/supabase` *and* `../../lib/supabase` from the moved sign-in) both resolve to `src/lib`. Moved the existing `supabase.ts` + `database.types.ts` (was `app/lib/`) there via `git mv` so every `@/lib/...` import resolves; deleted the dead top-level `app/_layout.tsx` M0 stub (outside the routes root, no default export).

- **D1 — `src/lib/providers.tsx`:** `AppProviders` = `QueryClientProvider` + a `SessionCtx` seeded from `supabase.auth.getSession()` and kept live by `onAuthStateChange`; `useSession()` exposes `{ session, loading }`.
- **D2 — auth gate:** replaced `src/app/_layout.tsx` with `AppProviders → ThemeProvider → Gate`. `Gate` redirects to `/(auth)/sign-in` when signed-out and to `/` when a signed-in user is still on `(auth)`; kept the M0 `ThemeProvider` + `AnimatedSplashOverlay`. `git mv`'d `sign-in.tsx` into the routes root at `src/app/(auth)/sign-in.tsx`, repointed its import to `@/lib/supabase`, and moved `GoogleSignin.configure({ webClientId })` to read `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` (added to `.env`) instead of a hardcoded placeholder.
- **D3 — data layer:** `src/lib/api.ts` (typed `supabase.functions.invoke` wrappers: `createGroup`/`createInvite`/`acceptInvite`/`createExpense`), `src/lib/queries.ts` (TanStack hooks: `useGroups`, `useGroupMembers`, `useExpenses`, `useBalances`, `useCreateExpense` with expenses+balances invalidation), `src/lib/money.ts` (`toCents`/`fmt`).

**Verified:** column names and embeds in `queries.ts` match the schema (`group_balances` → `group_id/user_id/net_cents`; `profiles` has `email`); `api.ts` bodies match each edge function's `req.json()` shape. `npx tsc --noEmit` reports **0 errors in Phase D files**; the 3 remaining errors are pre-existing M0 type-shim gaps (`global.css`, a `.module.css` import, and the `react-native-url-polyfill/auto` side-effect) that resolve at runtime via metro/nativewind and clear once `expo-env.d.ts` is generated by `expo start`.

> Screen bodies (Groups list, new-group, join, group detail, add-expense) are **Phase E** — the current `src/app/index.tsx`/`explore.tsx` demo screens still render as Stack routes for now.

---

## Phase E — Screens ✅

The five MVP screens are built and typecheck clean, so the full user flow (groups list → create/join → group detail feed+balances → add expense) exists in the UI and is wired to Phase D's query hooks and edge-function wrappers. They live under a new `src/app/(app)/` route group (separated from `(auth)`) and render through the existing root `Stack`; each sets its header title via `<Stack.Screen options={{ title }} />` (no extra `_layout`). Styled with the repo's `ThemedView`/`ThemedText` + `Spacing` and `useTheme()`.

- **Groups list** — `useGroups()`, rows → detail, New-group / Join links.
- **New group** — `api.createGroup` → invalidate `['groups']` → replace to the group.
- **Join** — `api.acceptInvite(token)` → invalidate `['groups']` → replace to the group.
- **Group detail** — Feed/Balances tabs; **Invite** = `api.createInvite` → native `Share`; owed/owes via `fmt`.
- **Add expense** — amount + category + per-member `Switch` (default split-all), `useCreateExpense`/`toCents`.

**Problems & fixes:**

- **Route collision** — the M0 demo `src/app/index.tsx` also maps to `/`, colliding with `(app)/index.tsx`. Deleted both demo screens (`index.tsx`, `explore.tsx`).
- **Typed-route hrefs** — under `experiments.typedRoutes`, template-literal hrefs (`` `/group/${id}` ``) don't satisfy the `Href` type. Used the object form `{ pathname: '/group/[id]', params }` for all dynamic navigation.
- **Embed shape** — Supabase to-one `profiles` embeds can type as object *or* array; read them through a small `displayName` helper that handles both.

**Verified:** `npx tsc --noEmit` → **0 errors in Phase E files** (only the 3 pre-existing M0 css/polyfill type-shim gaps remain, unchanged from Phase D). On-device run + Google-sign-in acceptance pass is **Phase F**.

**Files:**

- Added: `src/app/(app)/index.tsx`, `src/app/(app)/new-group.tsx`, `src/app/(app)/join.tsx`, `src/app/(app)/group/[id].tsx`, `src/app/(app)/group/[id]/add.tsx`
- Deleted: `src/app/index.tsx`, `src/app/explore.tsx` (M0 demo screens)

---

## Phase F — Wire up, run & self-test ✅

Everything automatable without a physical device is done and green. The remaining item — the on-device Google-sign-in tap-through — is left for a real device (it needs a dev build + a real `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, which can't be exercised headlessly).

**Bundle (the real "does it wire up" test):** `npx expo export --platform ios` bundles the whole route tree + lib layer — **1581 modules, iOS Hermes bundle produced, 0 errors**.

- **Bug found & fixed:** the M0 `src/lib/supabase.ts` imports `react-native-url-polyfill/auto`, but the package was never a dependency — Metro failed to resolve it (`Unable to resolve module …`), which would crash the app on first import of the Supabase client. Installed it with `npx expo install react-native-url-polyfill` (SDK-56-compatible). This was also one of the three "pre-existing type-shim" tsc errors from Phase D/E; `tsc --noEmit` is now down to **2** errors, both the nativewind CSS-module shims (`@/global.css`, `animated-icon.module.css`) that Metro resolves at runtime — and the successful native bundle proves they don't break the build.
- **Web load fix (`localhost:8081`):** `app.json` sets `web.output: "static"`, so `expo start` renders every route on Node. The Supabase client used `expo-secure-store` (native-only) as its auth storage, so module load crashed the render with `getValueWithKeyAsync is not a function`. Made the storage adapter platform-aware — `SecureStore` on native, a `localStorage`-backed adapter on web (guarded with `typeof localStorage` for the Node SSR pass). Also gated `GoogleSignin.configure()` behind `Platform.OS !== 'web'` (the lib has no web impl — sponsors only). Web now renders all 14 static routes cleanly; iOS bundle unaffected. (Google sign-in itself is native-only, so the web page loads but its button is a no-op — web is a dev convenience, not a target.)

**Backend end-to-end + security self-test** (`supabase functions serve --no-verify-jwt`, three test users minted via the admin API, driven by `curl`):

| Check | Result |
|-------|--------|
| A `create-group` "Roomies" → A is `owner`, B/C `member` | ✅ |
| A `create-invite` → B `accept-invite`; A invites again → C accepts | ✅ |
| Reused invite (B replays used token) | ✅ `400` "invite invalid, already used, or expired" |
| Non-member (`D`) `create-expense` | ✅ `403` forbidden |
| A posts `$100.00` split across A/B/C | splits **3334 / 3333 / 3333**, Σ = 10000 ✅ (remainder rotated to one member) |
| Deferrable `check_split_sum` trigger | never fired (expense committed) ✅ |
| `group_balances` view | payer **+6667**, others **−3333 / −3334**, Σ = 0 ✅ |
| **Security:** B raw PostgREST `INSERT` into `expenses` with user JWT | ✅ **denied** `42501` permission denied |

**Remaining (manual, on real hardware):** point `app/.env` at the target backend (`EXPO_PUBLIC_SUPABASE_URL` — a **LAN IP**, not `127.0.0.1`, for a physical device — `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`), then run the guide's 6-step tap-through (sign in → create group → invite/join on a 2nd account → add expense → feed/balances). `app/.env` is gitignored (per-operator config), so it was left untouched.

**Files:** Added dep `react-native-url-polyfill` (+ `package.json` / `package-lock.json`).

---

## Phase G — Deploy backend & ship to TestFlight 🟡 (partial)

Cloud target: linked project **Banban** (`kmwztlbecehtyarykgjj`, `us-east-1`, `ACTIVE_HEALTHY`). EAS logged in as `gilhwang`.

### G1 — Push backend to cloud

| Step | Status | Notes |
|------|--------|-------|
| `db push` (5 M1 migrations) | ✅ Done | `supabase migration list` shows **all 7** migrations (2 M0 + 5 M1) applied on remote; `db push` → "Remote database is up to date". |
| `functions deploy` (4 fns) | ❌ **Blocked** | `POST /v1/projects/{ref}/functions` → **500 `Failed to set function store`**. CLI bundles fine (666 kB) and auto-retries 4×; all fail. |
| `gen types` (cloud-accurate) | ✅ Done | Regenerated into **`app/src/lib/database.types.ts`** (not the guide's `app/lib/` — moved in Phase D). 522 → 526 lines; only diff vs local is the added `__InternalSupabase.PostgrestVersion: "14.5"` block → confirms M1 objects (`group_invites`, `group_balances`, RPCs) are live & identically shaped on cloud. |

**Functions-deploy blocker (not our code):** the 500 is server-side. `functions list` (GET, same endpoint) works and returns `[]`; `db push` works; project is `ACTIVE_HEALTHY` and not paused; EAS/Supabase auth are both valid. Supabase status page shows an **active incident** — *"Project status change failures in multiple regions… intermittent capacity related issues… impacting project creation, resizing, branch provisioning, and restarts."* First-time function deploy must provision the "function store," which lines up with this capacity incident. **Fix = retry once the incident clears** (no code/config change needed).

### G2 — iOS build → TestFlight internal ⬜ Not started

Deliberately not started: it's a paid EAS cloud build + Apple upload, and the money-write path depends on the (not-yet-deployed) Edge Functions, so an on-device build now would have a broken backend. `app/eas.json` already has `production` (autoIncrement) + `preview` (internal) profiles ready.

### G3 — Commit ⬜ Not started

No M1 work committed yet (still one `Initial commit`). Intended: branch `m1-core-ledger`, commit `supabase/migrations` + `supabase/functions` + `app/` + `docs/`.

### Incidental finding (pre-existing, not Phase G)

`npx tsc --noEmit` now reports **1 error**: `src/components/app-tabs.web.tsx:27` references `href="/explore"`, a route deleted in Phase E. `AppTabs` (both `app-tabs.tsx` and `.web.tsx`) is **dead M0 starter scaffolding** — defined but imported nowhere. Not caused by the types regen (surfaced when Expo regenerated typed-routes). Left in place; delete both files to clear it.

### ▶️ Actions to resume Phase G (when you're back)

1. **Deploy the Edge Functions** (once the Supabase incident clears — check https://status.supabase.com):
   ```bash
   cd /home/giyuhwang/git/banban
   supabase functions deploy create-group create-invite accept-invite create-expense
   ```
   Then verify in the dashboard (or `supabase functions list`) that all 4 are live. If still 500, it's still the platform incident — wait and retry.
2. **(Optional cleanup)** delete dead `app/src/components/app-tabs.tsx` + `app-tabs.web.tsx` to get a clean `tsc`.
3. **G2 — TestFlight** (after functions are live, so the build has a working backend):
   ```bash
   cd app
   eas build --platform ios --profile production   # cloud Mac build+sign → .ipa
   eas submit --platform ios --latest              # → App Store Connect
   ```
   Then App Store Connect → TestFlight → add internal testers → install & run the Phase F tap-through on a real device. (Ensure `app/.env` points at the cloud backend: `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`.)
4. **G3 — Commit** the M1 work on branch `m1-core-ledger` (decide whether to commit now or after functions/TestFlight succeed).

## Environment notes

- Local dev: WSL2 (Ubuntu) + Docker Desktop on Windows. `docker` is a Windows shim; if it "can't be found," Docker Desktop simply isn't running.
- Stack: `supabase db reset` (DB `…54322`), `supabase functions serve` (`…54321/functions/v1/<name>`, `verify_jwt=false` per function). Test JWTs minted via `/auth/v1/admin/users` + password grant.

## Acceptance criteria (M1 definition of done)

| Criterion | Status |
|-----------|--------|
| Signed-in user creates a group, added as `owner` | ✅ backend proven (UI = Phase D/E) |
| Owner generates invite; second user joins | ✅ backend proven |
| Any member posts expense; even integer-cent split, remainder rotates, Σ = total | ✅ |
| Group detail shows feed + balances (SUM, no stored column) | ✅ view proven (UI pending) |
| Client with writes revoked cannot write money tables directly | ✅ |
| Build runs on device via TestFlight internal | ⬜ Phase G |

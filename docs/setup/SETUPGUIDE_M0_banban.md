# banban · M0 — Setup & Foundations

**Goal of M0 (Weeks 1–2):** stand up the repo, the Expo app, the Supabase backend, the database schema with RLS + the split-sum trigger, working auth, and an EAS + CI pipeline. By the end you should be able to sign in on a device and read an (empty) ledger that is locked down by Row-Level Security.

This guide assumes the stack from `DESIGN_banban`: React Native + Expo → Supabase (Postgres · Auth · RLS · Edge Functions) → Cloudflare R2 → Expo Push.

---

## 0. Prerequisites

Install once, before anything else:

- **Node.js LTS** — verify with `node --version` and `npm --version`. Don't install `expo-cli` globally; `npx` handles it.
- **Docker Desktop** — required by the Supabase CLI to run the local stack.
- **Git** + a GitHub repo.
- **Supabase CLI** — `npm i -g supabase` (or Homebrew/Scoop).
- **EAS CLI** — `npm i -g eas-cli`.
- **Accounts:** Supabase, Expo (EAS), Cloudflare (R2 comes later in M2 — you can skip it for M0). Apple Developer / Play Console are not needed until M4, so defer them.

> You do **not** need a Mac. EAS builds iOS on Expo's cloud Macs.

---

## 1. Repository

A single repo is fine for a solo dev. Suggested top-level layout:

```
banban/
├─ app/                  # Expo app (created in step 2)
├─ supabase/             # migrations, config, edge functions (created in step 3)
├─ .github/workflows/    # CI (step 7)
├─ docs/                 # this guide, the design deck
└─ README.md
```

1. `git init` (or create on GitHub and clone).
2. Add a `.gitignore` that excludes `node_modules/`, `.env*`, `.expo/`, `ios/`, `android/`, and `supabase/.branches/` `supabase/.temp/`.
3. **Never commit secrets.** The only key that ever ships in the client bundle is the Supabase **anon** key. The **service_role** key is server-only (Edge Functions + CI secrets).

---

## 2. Scaffold the Expo app (SDK 56)

From the repo root:

```bash
# Pin SDK 56 explicitly — `@latest` alone still defaults to SDK 54 during the transition.
npx create-expo-app@latest app --template default@sdk-56
cd app
```

This gives you Expo Router (file-based navigation) out of the box.

### Install core libraries

Always use `npx expo install` (not `npm install`) so versions match your SDK:

```bash
npx expo install @supabase/supabase-js
npx expo install @tanstack/react-query
npx expo install react-hook-form zod
npx expo install expo-secure-store          # token storage for Supabase auth
npx expo install expo-image-picker          # receipts (used in M2)
npx expo install expo-notifications         # push (used in M3)
```

### Decide: Expo Go vs development build

For banban, plan on a **development build** from the start. Push notifications and several native modules don't fully work in Expo Go, and you'll want a standalone build anyway. Expo Go is fine for the very first "hello world" smoke test, then switch.

```bash
# After EAS is set up (step 6), build a dev client:
eas build --profile development --platform android
```

### Wire up the Supabase client

Create `app/lib/supabase.ts`:

```ts
import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';

const ExpoSecureStoreAdapter = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

export const supabase = createClient(
  process.env.EXPO_PUBLIC_SUPABASE_URL!,
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!,
  {
    auth: {
      storage: ExpoSecureStoreAdapter,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  }
);
```

Put the values in `app/.env` (and `.env` in `.gitignore`):

```
EXPO_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
```

Wrap your root layout in a `QueryClientProvider` (TanStack Query) so the ledger cache is ready for M1.

---

## 3. Scaffold Supabase (local-first)

Schema-as-code is the professional path: every change is a versioned migration file in git, applied identically to local → production. Never hand-edit the production schema in the dashboard once you're on migrations — it desyncs the history and breaks `db push`.

From the repo root:

```bash
supabase init        # creates supabase/ with config.toml
supabase start       # boots the local stack in Docker (Postgres, Auth, Studio…)
```

`supabase start` prints local URLs (Studio at `http://localhost:54323`) and keys. Use the **local** anon key for local app testing.

Create a remote project in the Supabase dashboard, then link:

```bash
supabase link --project-ref YOUR_PROJECT_REF
```

---

## 4. Schema migration

Generate the first migration:

```bash
supabase migration new init_schema
```

This creates an empty, timestamped SQL file at `supabase/migrations/<timestamp>_init_schema.sql` (e.g. `20260630120000_init_schema.sql`) and does nothing else — no database changes yet. It's just scaffolding a new migration file for you to fill in. The timestamp prefix fixes the order migrations run in, and `init_schema` is a free-text label so the filename is readable. You write your schema SQL into that file, then apply it with `supabase db reset` (local) or `supabase db push` (remote). Keeping schema changes in these versioned files — rather than clicking around the dashboard — is what lets git track every change and lets CI reproduce the exact same database anywhere.

Open the new file and paste the schema below. It follows the `DESIGN_banban` data model: **integer cents (BIGINT)**, soft-deletes on money rows, a UNIQUE `idempotency_key`, and a `pending → confirmed` payment status.

> Naming note: the canonical user identity is `auth.users` (managed by Supabase Auth). We keep a public `profiles` row mirroring it — that's the design's "users" entity.

```sql
-- ============ tables ============

create table public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  email         text,
  display_name  text,
  avatar_url    text,
  created_at    timestamptz not null default now()
);

create table public.groups (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  created_by  uuid not null references public.profiles(id),
  currency    char(3) not null default 'USD',
  created_at  timestamptz not null default now()
);

create table public.group_members (
  id         uuid primary key default gen_random_uuid(),
  group_id   uuid not null references public.groups(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  role       text not null default 'member' check (role in ('owner','member')),
  created_at timestamptz not null default now(),
  unique (group_id, user_id)
);

create table public.expenses (
  id           uuid primary key default gen_random_uuid(),
  group_id     uuid not null references public.groups(id) on delete cascade,
  paid_by      uuid not null references public.profiles(id),
  amount_cents bigint not null check (amount_cents > 0),   -- integer minor units, never floats
  currency     char(3) not null,
  category     text,
  receipt_url  text,                                       -- R2 object key
  created_at   timestamptz not null default now(),
  deleted_at   timestamptz                                 -- soft delete
);

create table public.expense_splits (
  id          uuid primary key default gen_random_uuid(),
  expense_id  uuid not null references public.expenses(id) on delete cascade,
  user_id     uuid not null references public.profiles(id),
  share_cents bigint not null check (share_cents >= 0),
  unique (expense_id, user_id)
);

create table public.payments (
  id              uuid primary key default gen_random_uuid(),
  group_id        uuid not null references public.groups(id) on delete cascade,
  from_user       uuid not null references public.profiles(id),
  to_user         uuid not null references public.profiles(id),
  amount_cents    bigint not null check (amount_cents > 0),
  currency        char(3) not null,
  proof_url       text,                                     -- R2 object key
  idempotency_key uuid not null unique,                     -- stops double-posts
  status          text not null default 'pending' check (status in ('pending','confirmed')),
  created_at      timestamptz not null default now(),
  confirmed_at    timestamptz,
  check (from_user <> to_user)
);

-- helpful indexes for policy/join/filter columns
create index on public.group_members (user_id);
create index on public.expenses (group_id);
create index on public.expense_splits (expense_id);
create index on public.payments (group_id);
```

### Σ splits = total (DEFERRABLE constraint trigger)

This enforces split correctness in the database, checked at commit — so a half-recorded expense is impossible even if app code is wrong.

```sql
create or replace function public.check_split_sum()
returns trigger
language plpgsql
as $$
declare
  v_total bigint;
  v_sum   bigint;
  v_eid   uuid := coalesce(new.expense_id, old.expense_id);
begin
  select amount_cents into v_total
    from public.expenses where id = v_eid and deleted_at is null;

  if v_total is null then
    return null;  -- expense gone/soft-deleted; nothing to verify
  end if;

  select coalesce(sum(share_cents), 0) into v_sum
    from public.expense_splits where expense_id = v_eid;

  if v_sum <> v_total then
    raise exception 'Split sum % != expense total % for expense %', v_sum, v_total, v_eid;
  end if;
  return null;
end;
$$;

create constraint trigger trg_check_split_sum
after insert or update or delete on public.expense_splits
deferrable initially deferred
for each row execute function public.check_split_sum();
```

### Auto-create a profile on signup

```sql
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1))
  );
  return new;
end;
$$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();
```

Apply and test locally — this rebuilds the DB from scratch and runs every migration, which is how you confirm it applies cleanly:

```bash
supabase db reset
```

---

## 5. Row-Level Security

Money is read-only for clients; **all writes go through Edge Functions** (built in M1/M2) running as `service_role`. Here we (a) enable RLS default-deny, (b) grant members SELECT, (c) REVOKE client write grants on the money tables.

Add a second migration:

```bash
supabase migration new rls_policies
```

```sql
-- SECURITY DEFINER helper avoids RLS recursion when policies reference group_members
create or replace function public.is_group_member(g uuid)
returns boolean
language sql security definer set search_path = public stable
as $$
  select exists (
    select 1 from public.group_members
    where group_id = g and user_id = auth.uid()
  );
$$;

-- enable RLS (default-deny) on every table
alter table public.profiles        enable row level security;
alter table public.groups          enable row level security;
alter table public.group_members   enable row level security;
alter table public.expenses        enable row level security;
alter table public.expense_splits  enable row level security;
alter table public.payments        enable row level security;

-- profiles: read/update your own row
create policy "read own profile"   on public.profiles for select using (id = auth.uid());
create policy "update own profile" on public.profiles for update using (id = auth.uid());

-- groups / membership / ledger: members can read
create policy "members read groups"      on public.groups
  for select using (public.is_group_member(id));

create policy "members read membership"  on public.group_members
  for select using (public.is_group_member(group_id));

create policy "members read expenses"    on public.expenses
  for select using (public.is_group_member(group_id));

create policy "members read splits"      on public.expense_splits
  for select using (
    exists (select 1 from public.expenses e
            where e.id = expense_id and public.is_group_member(e.group_id))
  );

create policy "members read payments"    on public.payments
  for select using (public.is_group_member(group_id));

-- lock down all writes: only service_role (Edge Functions) may mutate
revoke insert, update, delete on public.groups         from anon, authenticated;
revoke insert, update, delete on public.group_members  from anon, authenticated;
revoke insert, update, delete on public.expenses       from anon, authenticated;
revoke insert, update, delete on public.expense_splits from anon, authenticated;
revoke insert, update, delete on public.payments       from anon, authenticated;
```

Re-test:

```bash
supabase db reset
```

Then push to the remote project (or let CI do it — step 7):

```bash
supabase db push
```

### Generate types (end-to-end type safety)

```bash
supabase gen types typescript --local > app/lib/database.types.ts
```

Re-run this after every schema change so a breaking query becomes a compile error, not a runtime 500.

---

## 6. Auth

Auth has three parts here: (a) the **email/password** flow, which is the only thing M0 strictly requires; (b) understanding what OAuth **client IDs/secrets** are; and (c) wiring up **Google and Apple** sign-in. You can ship M0 with just (a) and add the social logins once you have a development build and developer accounts — but the concepts and setup are below so you can do them when ready.

### 6.1 Email/password (the M0 must-have)

In the Supabase dashboard: **Authentication → Providers → Email** is enabled by default. One setting to know: by default Supabase requires **email confirmation** before a session is created. While developing locally you can turn that off (Providers → Email → disable "Confirm email") so signups log in immediately; for production you'll re-enable it and handle the confirmation deep link.

In the app, this proves the whole loop end-to-end (your `SecureStore` adapter from step 2 persists the session):

```ts
// sign up — display_name lands in raw_user_meta_data, which your
// handle_new_user() trigger reads to populate the profiles row
await supabase.auth.signUp({
  email,
  password,
  options: { data: { display_name: name } },
});

// sign in
await supabase.auth.signInWithPassword({ email, password });

// current session (the JWT RLS keys off)
const { data: { session } } = await supabase.auth.getSession();

// sign out
await supabase.auth.signOut();
```

### 6.2 What a Client ID and Client Secret actually are

OAuth ("Sign in with Google/Apple") is a handshake between three parties: your app, the identity provider (Google or Apple), and Supabase. For the provider to trust your app, you register the app with them and they hand you two credentials:

- **Client ID** — a *public* identifier for your app, like `812…apps.googleusercontent.com`. It's not secret; it just tells the provider "this login request is coming from the banban app." Safe to ship in your app.
- **Client Secret** — a *confidential* password proving a request genuinely originates from your app's backend, not an impersonator. Treat it like the service_role key: it belongs in Supabase's server config, **never** in the client bundle.

You'll also encounter a **redirect / callback URL** — the address the provider sends the user back to after they approve. For Supabase that's your project's callback (`https://YOUR_REF.supabase.co/auth/v1/callback`), which you register on the provider's side so it will only redirect to somewhere you control.

**One important choice for mobile:** there are two ways to do OAuth. The *web flow* (`signInWithOAuth`) pops open a browser — simple, but a clunky experience. The *native flow* uses the phone's built-in Google/Apple sign-in dialog, then hands the resulting **ID token** to Supabase via `signInWithIdToken()`. For a mobile app the native flow is the recommended approach — it is best practice to use native Sign in with Apple capabilities on those platforms, and the same holds for Google. Everything below uses the native flow.

> Native sign-in does **not** work in Expo Go — you need a development build (step 2). Plan to test OAuth on a real dev-client build.

### 6.3 Google sign-in (native)

Google Cloud Console is free, so you can do this during M0.

**Provider side (Google Cloud Console):**

1. Create a project → **APIs & Services → OAuth consent screen** → fill in app name/support email → **Publish** it (unpublished consent screens only allow whitelisted test users and cause confusing failures).
2. **APIs & Services → Credentials → Create OAuth client ID.** You'll create a few, because Google issues one per platform:
   - a **Web** client ID + secret — this pair goes into Supabase, and its Client ID is also the audience your ID tokens are checked against;
   - an **Android** client ID — requires your app's package name **and its SHA-1 signing fingerprint** (get it from your EAS build credentials);
   - an **iOS** client ID — requires your bundle identifier.

**Supabase side:** Authentication → Providers → **Google** → enable it, paste the **Web** Client ID + Client Secret. Add your Android/iOS client IDs to the "Authorized Client IDs" list so Supabase accepts tokens minted by the native SDK.

**App side:** install the native library (needs a dev build):

```bash
npx expo install @react-native-google-signin/google-signin
```

```ts
import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { supabase } from '../lib/supabase'; // the client from step 2

GoogleSignin.configure({
  webClientId: 'YOUR_WEB_CLIENT_ID.apps.googleusercontent.com',
});

async function signInWithGoogle() {
  await GoogleSignin.hasPlayServices();
  const { data } = await GoogleSignin.signIn();
  if (data?.idToken) {
    await supabase.auth.signInWithIdToken({ provider: 'google', token: data.idToken });
  }
}
```

**Where this goes.** The snippet has two pieces with different homes:

- `GoogleSignin.configure(...)` runs **once**, so put it at module top-level (it executes when the file is first imported) or in a root layout — e.g. `app/_layout.tsx`. Don't call it inside a button handler.
- `signInWithGoogle()` belongs in your **sign-in screen** — with Expo Router that's a route file like `app/(auth)/sign-in.tsx`. Move it inside the screen component and wire it to a button, then let your auth state redirect on success:

```tsx
// app/(auth)/sign-in.tsx
import { View, Button } from 'react-native';
import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { supabase } from '../../lib/supabase';

export default function SignIn() {
  async function signInWithGoogle() {
    await GoogleSignin.hasPlayServices();
    const { data } = await GoogleSignin.signIn();
    if (data?.idToken) {
      await supabase.auth.signInWithIdToken({ provider: 'google', token: data.idToken });
    }
  }

  return (
    <View>
      <Button title="Continue with Google" onPress={signInWithGoogle} />
    </View>
  );
}
```

You don't manually navigate after sign-in: `signInWithIdToken` updates the Supabase session, and a session listener (`supabase.auth.onAuthStateChange`) in your root layout is what flips the user from the auth screens to the app. Adjust the relative import paths (`../lib/supabase`) to match where you placed the file.

**Common gotcha:** a `DEVELOPER_ERROR` on Android almost always means the SHA-1 fingerprint registered in Google Cloud doesn't match the key that signed the build. Double-check you used the fingerprint from your actual EAS build credentials.

### 6.4 Apple sign-in (native)

Two things to know up front: Apple sign-in is **required by the App Store if you offer any other social login** (i.e. if you ship Google, you must also ship Apple), and it's iOS-only. Configuring it needs the **Apple Developer Program** membership — which is one of your deferred long-lead items — so this typically lands nearer M4, not M0.

**Provider side:** in the Apple Developer portal, enable the **Sign in with Apple** capability for your App ID. For the native flow, Supabase's Apple provider config is light — mainly registering your bundle ID / Services ID.

**App side:** Expo has a first-party module:

```bash
npx expo install expo-apple-authentication
```

```ts
import * as AppleAuthentication from 'expo-apple-authentication';

async function signInWithApple() {
  const credential = await AppleAuthentication.signInAsync({
    requestedScopes: [
      AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
      AppleAuthentication.AppleAuthenticationScope.EMAIL,
    ],
  });
  if (credential.identityToken) {
    await supabase.auth.signInWithIdToken({
      provider: 'apple',
      token: credential.identityToken,
    });
  }
}
```

Note that Apple only returns the user's name/email on the **very first** sign-in, so capture it then. For production, generate and verify a **nonce** to prevent token replay (Supabase's Apple docs show the exact pattern).

### 6.5 M0 auth — done-when

- [ ] You can sign up on a device with email/password, a `profiles` row is auto-created by the trigger, and `supabase.auth.getSession()` returns a valid JWT.
- [ ] (Optional for M0) Google sign-in works on a dev build.
- [ ] Apple sign-in and in-app account deletion are noted on the backlog — both are App Store requirements before launch (M4), not M0 blockers.

### 6.6 Verify auth works — step-by-step

You can prove the whole backend auth chain **from the terminal, before you've built any app UI.** These commands exercise the exact three things the done-when checklist asks for:

1. sign-up returns a **JWT** (the token RLS uses),
2. the `handle_new_user` trigger **auto-creates a `profiles` row**, and
3. **RLS** lets that user read their own profile (and nobody else's).

Everything below runs against your **local** stack (the Docker one from `supabase start`). Run each command from your terminal.

#### Step 1 — Start the stack and get your keys

```bash
supabase start
supabase status
```

`supabase status` prints your local values. You need two of them:

- **API URL** — `http://127.0.0.1:54321`
- **anon key** — a long string labeled `anon key`

Keep that anon key handy; you'll paste it into the commands below wherever it says `<ANON_KEY>`.

#### Step 2 — Create a user (proves sign-up + JWT)

This calls the same sign-up endpoint your app's `signUp()` uses. Replace `<ANON_KEY>`:

```bash
curl -X POST 'http://127.0.0.1:54321/auth/v1/signup' \
  -H "apikey: <ANON_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"password123","data":{"display_name":"Test User"}}'
```

You'll get back a block of JSON. Look for **`access_token`** — that long string *is* the JWT. Its presence proves sign-up works. Also note the `user` → `id` value (a UUID); that's this user's `auth.uid()`.

> **If you see a `user` but no `access_token`:** email confirmation is turned on. Locally you can turn it off — in `supabase/config.toml` set `enable_confirmations = false` under `[auth.email]`, then `supabase stop && supabase start` and retry. (Locally, any confirmation emails are also caught by the mail viewer at `http://127.0.0.1:54324`.)

Copy the `access_token` value — you need it in Step 4. To grab it automatically instead (if you have `jq` installed):

```bash
ACCESS_TOKEN=$(curl -s -X POST 'http://127.0.0.1:54321/auth/v1/signup' \
  -H "apikey: <ANON_KEY>" -H "Content-Type: application/json" \
  -d '{"email":"test2@example.com","password":"password123","data":{"display_name":"Test Two"}}' \
  | jq -r .access_token)
echo "$ACCESS_TOKEN"
```

#### Step 3 — Confirm sign-in works too (proves `signInWithPassword`)

Signing *up* and signing *in* are different endpoints. Verify the login path with the same credentials:

```bash
curl -X POST 'http://127.0.0.1:54321/auth/v1/token?grant_type=password' \
  -H "apikey: <ANON_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"password123"}'
```

Another `access_token` in the response means sign-in works.

#### Step 4 — Confirm the profile row + RLS (proves the trigger *and* the policy)

Now use that user's token to read the `profiles` table through the API. Replace `<ANON_KEY>` and `<ACCESS_TOKEN>` (the token from Step 2):

```bash
curl 'http://127.0.0.1:54321/rest/v1/profiles?select=*' \
  -H "apikey: <ANON_KEY>" \
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

A successful result is a JSON array with **exactly one row** — the profile for `test@example.com`, with `display_name` = `Test User`. That single response proves two things at once:

- the row exists at all → your `handle_new_user` **trigger fired** on sign-up;
- you got back only *your own* row → the **RLS "read own profile" policy** is working (default-deny is on, and it's scoped to `auth.uid()`).

If you instead get an empty array `[]`, the token was accepted but no row is visible — check that the trigger migration was applied (`supabase db reset` re-runs it). If you get a `401`, the token/anon key is wrong.

#### Step 5 — Visual double-check in Studio (optional, no commands)

Open the local dashboard at `http://127.0.0.1:54323`:

- **Authentication** → you should see `test@example.com` in the users list.
- **Table Editor → profiles** → you should see the matching row.

This is just a friendlier confirmation of what Step 4 already proved.

#### Step 6 — The real on-device check (later, once you have UI + a dev build)

Steps 1–5 verify the backend. The final done-when item — signing up *on a device* — happens once you've built the sign-in screen and installed a development build (step 7). At that point you repeat the same flow through the app UI, and confirm `supabase.auth.getSession()` returns a token. It's the identical chain, just driven by taps instead of curl.

> **Cleanup:** these test users live in your local database. `supabase db reset` wipes them (and everything else) back to a clean slate. None of this touched your remote project — to verify auth there, run the same curl commands against your project's URL + anon key from the dashboard after `supabase db push`.

---

## 7. EAS + CI pipeline

### EAS

```bash
cd app
eas login
eas init                 # links the project to your Expo account
eas build:configure      # generates eas.json
```

Minimal `eas.json` with a development profile:

```json
{
  "cli": { "version": ">= 12.0.0" },
  "build": {
    "development": {
      "developmentClient": true,
      "distribution": "internal"
    },
    "preview": { "distribution": "internal" },
    "production": {}
  }
}
```

First dev build (Android is fastest to start with; no Apple account needed yet):

```bash
eas build --profile development --platform android
```

### CI: auto-apply DB migrations on merge to main

`.github/workflows/deploy-db.yml`:

```yaml
name: Deploy DB migrations
on:
  push:
    branches: [main]
    paths: ['supabase/migrations/**']

jobs:
  migrate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: supabase/setup-cli@v1
        with: { version: latest }
      - run: supabase link --project-ref "$SUPABASE_PROJECT_ID"
        env:
          SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}
          SUPABASE_PROJECT_ID:  ${{ secrets.SUPABASE_PROJECT_ID }}
      - run: supabase db push
        env:
          SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}
          SUPABASE_DB_PASSWORD:  ${{ secrets.SUPABASE_DB_PASSWORD }}
```

Add `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_ID`, and `SUPABASE_DB_PASSWORD` as encrypted GitHub Actions secrets. (Optional: a second workflow running `supabase gen types` on PRs to keep types fresh.)

---

## M0 — Definition of Done

- [ ] Repo initialized, `.gitignore` excludes secrets, anon key only in client.
- [ ] Expo SDK 56 app scaffolds and runs; Supabase client + TanStack Query wired.
- [ ] `supabase start` runs locally; remote project linked.
- [ ] Schema migration applies cleanly via `supabase db reset` (tables, indexes).
- [ ] Σ-splits DEFERRABLE trigger present; rejects a mismatched split in a quick manual test.
- [ ] RLS enabled default-deny; member-read policies in place; client writes REVOKEd on all money tables.
- [ ] Signup creates a `profiles` row; `getSession()` returns a JWT on-device.
- [ ] TypeScript types generated from schema.
- [ ] `eas init` + `eas.json` done; one successful development build installed on a device.
- [ ] CI applies migrations to the remote project on merge to `main`.

**Next (M1 — Core Ledger):** the first Edge Function that creates a group, then the post-expense + even-split function (the `10000¢ ÷ 3 → 3334/3333/3333` rotation), writing `expenses` + `expense_splits` in one ACID transaction, with derived balances by `SUM`.

---

### Quick reference — commands

```bash
# Expo
npx create-expo-app@latest app --template default@sdk-56
npx expo install <pkg>
npx expo start

# Supabase
supabase init
supabase start
supabase migration new <name>
supabase db reset            # apply all migrations to a fresh local DB
supabase db push             # deploy migrations to remote
supabase gen types typescript --local > app/lib/database.types.ts

# EAS
eas login
eas init
eas build:configure
eas build --profile development --platform android
```

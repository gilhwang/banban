# Banban — M1 Setup Guide (MVP · Core Ledger)

> **Milestone M1 (Weeks 3–6) — the MVP.** Build the core shared ledger:
> **create / join a group → post an expense → server-side even split → derived balances**,
> then dogfood it through **TestFlight internal**.
>
> This guide is a concrete, ordered, copy-pasteable playbook that builds directly on the
> M0 scaffold already in the repo. Follow it top to bottom.

---

## 0. Where we are (M0 recap) & what M1 adds

**Already in place from M0 — do not recreate:**

| Area | What exists | Path |
|------|-------------|------|
| Mobile app | Expo SDK 56 app (Expo Router, typed routes, React Compiler on). Routes root is **`app/src/app/`**. | `app/` |
| Supabase client | `supabase` singleton, SecureStore-backed session, reads `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` | `app/lib/supabase.ts` |
| DB schema | `profiles, groups, group_members, expenses, expense_splits, payments`; `check_split_sum` **DEFERRABLE** trigger; `handle_new_user` trigger; `is_group_member(uuid)` helper | `supabase/migrations/20260701013912_init_schema.sql` |
| RLS | Default-deny; members-can-read policies; **all writes REVOKEd** from `anon`/`authenticated` (money moves through Edge Functions / `service_role` only) | `supabase/migrations/20260701014449_rls_policies.sql` |
| Types | Generated `Database` types | `app/lib/database.types.ts` |
| Auth | Google Sign-In **stub** (not yet gating the app) | `app/(auth)/sign-in.tsx` |
| Deps | `@tanstack/react-query`, `react-hook-form`, `zod`, `expo-secure-store` already installed | `app/package.json` |

**What M1 delivers (the gaps to fill):**

1. **Auth gate** — session provider + redirect so the app has a real signed-in `auth.uid()`.
2. **DB writes** — atomic `SECURITY DEFINER` RPCs for group/expense creation + a **group invites** table.
3. **Balances** — a derived (never stored) `group_balances` view.
4. **Edge Functions** — the only path that mutates money: verify caller → verify membership → call the RPC as `service_role`.
5. **Client data layer** — TanStack Query provider, hooks, `functions.invoke` wrappers.
6. **Screens** — Groups list · Create group · Join group · Group detail (feed + balances) · Add expense.
7. **Dogfood** — EAS build → TestFlight internal.

**Acceptance criteria (definition of done for M1):**

- [ ] A signed-in user can **create a group** and is added as `owner`.
- [ ] The owner can generate an **invite**; a second user can **join** via that invite.
- [ ] Any member can **post an expense**; the server splits it **evenly in integer cents** with the remainder **rotating by expense id**, and `Σ splits = total` (the deferrable trigger never fires).
- [ ] The **group detail** screen shows a live **expense feed** and a **balances tab** (who owes / is owed), computed by SUM — no stored balance column.
- [ ] A client with `INSERT/UPDATE/DELETE` revoked **cannot** write money tables directly — only via Edge Functions.
- [ ] The build runs on a physical device via **TestFlight internal**.

**Conventions to honor everywhere:** integer cents (never floats), all money writes are server-side + atomic, balances are always derived, membership is re-verified server-side even though RLS exists.

---

## Phase A — Backend: invites, RPCs & balances

All new SQL goes in **new timestamped migration files** under `supabase/migrations/` (never edit the two M0 migrations). Create files with the CLI so timestamps are correct:

```bash
cd /home/giyuhwang/git/banban
supabase migration new group_invites
supabase migration new ledger_rpcs
supabase migration new balances_view
```

### A1. Group invites table

Design calls for **single-use, short-TTL, server-validated** invite tokens — never guessable links. Put this in the `..._group_invites.sql` file:

```sql
-- Single-use, expiring invite tokens. The token is a random UUID (unguessable).
create table public.group_invites (
  token       uuid primary key default gen_random_uuid(),
  group_id    uuid not null references public.groups(id) on delete cascade,
  invited_by  uuid not null references public.profiles(id),
  expires_at  timestamptz not null default now() + interval '7 days',
  accepted_by uuid references public.profiles(id),
  accepted_at timestamptz,
  created_at  timestamptz not null default now()
);
create index on public.group_invites (group_id);

alter table public.group_invites enable row level security;

-- Members can list their group's invites (e.g. to re-show a pending link). No client writes.
create policy "members read invites" on public.group_invites
  for select using (public.is_group_member(group_id));

revoke insert, update, delete on public.group_invites from anon, authenticated;
```

> The token itself is only ever handed to the invitee out-of-band (share sheet / link). Reads are restricted to members, so a random person can't enumerate invites — they can only *redeem* a token they were given, and redemption happens through an Edge Function (below), not a client write.

### A2. Ledger RPCs (atomic, `SECURITY DEFINER`)

Because client writes are revoked, and because an expense + its split rows must commit **in one transaction** (so the deferrable `check_split_sum` trigger validates `Σ splits = total` at commit), the multi-row writes live in Postgres functions. Edge Functions call these as `service_role`. Each takes the acting user id **explicitly** (when called by `service_role`, `auth.uid()` is `NULL`).

Put this in the `..._ledger_rpcs.sql` file:

```sql
-- Create a group and add the creator as owner, atomically.
create or replace function public.create_group(
  p_name     text,
  p_currency char(3),
  p_owner    uuid
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_group uuid;
begin
  if coalesce(btrim(p_name), '') = '' then
    raise exception 'group name required';
  end if;

  insert into public.groups (name, currency, created_by)
  values (btrim(p_name), coalesce(p_currency, 'USD'), p_owner)
  returning id into v_group;

  insert into public.group_members (group_id, user_id, role)
  values (v_group, p_owner, 'owner');

  return v_group;
end;
$$;

-- Mint a fresh invite token for a group.
create or replace function public.create_invite(
  p_group   uuid,
  p_inviter uuid
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_token uuid;
begin
  insert into public.group_invites (group_id, invited_by)
  values (p_group, p_inviter)
  returning token into v_token;
  return v_token;
end;
$$;

-- Redeem a token: add the caller as a member. Single-use + TTL enforced here.
create or replace function public.accept_invite(
  p_token uuid,
  p_user  uuid
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_group uuid;
begin
  select group_id into v_group
    from public.group_invites
   where token = p_token
     and accepted_at is null
     and expires_at > now()
   for update;                                  -- lock the row → no double-redeem race

  if v_group is null then
    raise exception 'invite invalid, already used, or expired';
  end if;

  insert into public.group_members (group_id, user_id, role)
  values (v_group, p_user, 'member')
  on conflict (group_id, user_id) do nothing;   -- idempotent re-join

  update public.group_invites
     set accepted_by = p_user, accepted_at = now()
   where token = p_token;

  return v_group;
end;
$$;

-- Post an expense + even-split rows in ONE transaction.
-- Even split: base = total/n, remainder = total%n. The `remainder` extra cents are
-- assigned to a window of members that ROTATES by expense id → fair over many expenses.
-- Σ shares = base*n + remainder = total, so the deferrable trigger always passes.
create or replace function public.create_expense(
  p_group    uuid,
  p_paid_by  uuid,
  p_amount   bigint,
  p_currency char(3),
  p_category text,
  p_receipt  text,
  p_members  uuid[]          -- everyone the cost splits across (equal shares)
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_expense uuid;
  v_n       int := array_length(p_members, 1);
  v_base    bigint;
  v_rem     bigint;
  v_offset  int;
  v_ordered uuid[];
  i         int;
begin
  if v_n is null or v_n = 0 then
    raise exception 'need at least one member to split across';
  end if;
  if p_amount <= 0 then
    raise exception 'amount must be positive';
  end if;

  insert into public.expenses (group_id, paid_by, amount_cents, currency, category, receipt_url)
  values (p_group, p_paid_by, p_amount, p_currency, nullif(p_category, ''), nullif(p_receipt, ''))
  returning id into v_expense;

  v_base := p_amount / v_n;
  v_rem  := p_amount % v_n;

  -- deterministic member order, then a stable per-expense rotation offset
  select array_agg(m order by m) into v_ordered from unnest(p_members) m;
  v_offset := (('x' || substr(md5(v_expense::text), 1, 8))::bit(32)::bigint % v_n)::int;

  for i in 0 .. v_n - 1 loop
    insert into public.expense_splits (expense_id, user_id, share_cents)
    values (
      v_expense,
      v_ordered[i + 1],
      v_base + case when ((i - v_offset + v_n) % v_n) < v_rem then 1 else 0 end
    );
  end loop;

  return v_expense;
end;
$$;

-- service_role (Edge Functions) is the only caller.
revoke execute on function
  public.create_group(text, char, uuid),
  public.create_invite(uuid, uuid),
  public.accept_invite(uuid, uuid),
  public.create_expense(uuid, uuid, bigint, char, text, text, uuid[])
from anon, authenticated;
```

> **Worked example (fidelity check):** `$100.00 ÷ 3` → `10000¢`, `base = 3333`, `rem = 1`. One member gets `3334`, two get `3333`; sum = `10000`. Which member gets the extra cent depends on `v_offset` (derived from the expense id), so it rotates fairly across expenses.

### A3. Derived balances view

Balances are **never stored** — they are a SUM. For M1, payments are M2 scope, so balance = *what you paid* − *what you owe*.

Put this in the `..._balances_view.sql` file:

```sql
-- Net position per member per group, in integer cents.
--   net_cents > 0  → the group owes this member (they fronted money)
--   net_cents < 0  → this member owes the group
-- security_invoker=on → the view runs under the caller's RLS, so members
-- only ever see balances for groups they belong to.
create or replace view public.group_balances
with (security_invoker = on) as
with paid as (
  select group_id, paid_by as user_id, sum(amount_cents) as paid_cents
  from public.expenses
  where deleted_at is null
  group by group_id, paid_by
),
owed as (
  select e.group_id, s.user_id, sum(s.share_cents) as owed_cents
  from public.expense_splits s
  join public.expenses e on e.id = s.expense_id and e.deleted_at is null
  group by e.group_id, s.user_id
)
select
  gm.group_id,
  gm.user_id,
  coalesce(p.paid_cents, 0) - coalesce(o.owed_cents, 0) as net_cents
from public.group_members gm
left join paid p on p.group_id = gm.group_id and p.user_id = gm.user_id
left join owed o on o.group_id = gm.group_id and o.user_id = gm.user_id;

grant select on public.group_balances to authenticated;
```

> A member's `net_cents` across a settled-up group sums to zero over the whole group — every cent is accounted for. (M2 will fold confirmed `payments` into this same view.)

### A4. Apply & verify locally

```bash
# Reset the local DB and replay ALL migrations (M0 + the three new ones)
supabase db reset

# Sanity-check the new objects exist
supabase db diff --schema public         # should show no drift vs migrations
```

Quick psql smoke test (via `supabase db reset` seed or `psql` against the local db URL):

```sql
-- simulate the service_role path
select public.create_group('Test House', 'USD', '<any profile uuid>');       -- returns group id
select public.create_expense('<group>', '<payer>', 10000, 'USD', 'Groceries', null,
                             array['<u1>','<u2>','<u3>']::uuid[]);            -- returns expense id
select user_id, share_cents from public.expense_splits where expense_id = '<expense>';
-- expect shares 3334/3333/3333 summing to 10000
select * from public.group_balances where group_id = '<group>';
```

---

## Phase B — Edge Functions (the only money-write path)

Edge Functions authenticate the caller with their JWT, **re-verify membership** (belt-and-suspenders on top of RLS), then perform the write with a `service_role` client that calls the RPCs above.

### B1. Scaffold

```bash
cd /home/giyuhwang/git/banban
supabase functions new create-group
supabase functions new create-invite
supabase functions new accept-invite
supabase functions new create-expense
```

Create a shared helper `supabase/functions/_shared/util.ts`:

```ts
import { createClient } from 'jsr:@supabase/supabase-js@2';

const URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/** A client scoped to the calling user (RLS applies, auth.uid() works). */
export function userClient(req: Request) {
  return createClient(URL, ANON, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false },
  });
}

/** A service_role client (bypasses RLS) — used only for the actual writes. */
export function adminClient() {
  return createClient(URL, SERVICE, { auth: { persistSession: false } });
}

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'content-type': 'application/json' },
  });
}
```

> `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are **auto-injected** into deployed functions — you do not set them as secrets. For `supabase functions serve` locally they are provided from your local stack.

### B2. `create-group/index.ts`

```ts
import { userClient, adminClient, json, cors } from '../_shared/util.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const { data: { user } } = await userClient(req).auth.getUser();
  if (!user) return json({ error: 'unauthorized' }, 401);

  const { name, currency } = await req.json();

  const { data, error } = await adminClient().rpc('create_group', {
    p_name: name, p_currency: currency ?? 'USD', p_owner: user.id,
  });
  if (error) return json({ error: error.message }, 400);
  return json({ group_id: data });
});
```

### B3. `create-invite/index.ts` — requires membership

```ts
import { userClient, adminClient, json, cors } from '../_shared/util.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const uc = userClient(req);
  const { data: { user } } = await uc.auth.getUser();
  if (!user) return json({ error: 'unauthorized' }, 401);

  const { group_id } = await req.json();

  // RLS-scoped read → succeeds only if caller belongs to the group
  const { data: member } = await uc
    .from('group_members').select('user_id')
    .eq('group_id', group_id).eq('user_id', user.id).maybeSingle();
  if (!member) return json({ error: 'forbidden' }, 403);

  const { data, error } = await adminClient().rpc('create_invite', {
    p_group: group_id, p_inviter: user.id,
  });
  if (error) return json({ error: error.message }, 400);
  return json({ token: data });
});
```

### B4. `accept-invite/index.ts`

```ts
import { userClient, adminClient, json, cors } from '../_shared/util.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const { data: { user } } = await userClient(req).auth.getUser();
  if (!user) return json({ error: 'unauthorized' }, 401);

  const { token } = await req.json();

  // membership check happens inside accept_invite (token validity == authorization)
  const { data, error } = await adminClient().rpc('accept_invite', {
    p_token: token, p_user: user.id,
  });
  if (error) return json({ error: error.message }, 400);
  return json({ group_id: data });
});
```

### B5. `create-expense/index.ts` — requires membership

```ts
import { userClient, adminClient, json, cors } from '../_shared/util.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const uc = userClient(req);
  const { data: { user } } = await uc.auth.getUser();
  if (!user) return json({ error: 'unauthorized' }, 401);

  const { group_id, amount_cents, currency, category, receipt_url, member_ids } = await req.json();

  // basic server-side validation (never trust the client)
  if (!Number.isInteger(amount_cents) || amount_cents <= 0)
    return json({ error: 'amount_cents must be a positive integer' }, 400);
  if (!Array.isArray(member_ids) || member_ids.length === 0)
    return json({ error: 'member_ids required' }, 400);

  const { data: member } = await uc
    .from('group_members').select('user_id')
    .eq('group_id', group_id).eq('user_id', user.id).maybeSingle();
  if (!member) return json({ error: 'forbidden' }, 403);

  const { data, error } = await adminClient().rpc('create_expense', {
    p_group: group_id,
    p_paid_by: user.id,
    p_amount: amount_cents,
    p_currency: currency ?? 'USD',
    p_category: category ?? null,
    p_receipt: receipt_url ?? null,
    p_members: member_ids,
  });
  if (error) return json({ error: error.message }, 400);
  return json({ expense_id: data });
});
```

### B6. Serve & test locally

```bash
supabase functions serve            # serves all functions at http://localhost:54321/functions/v1/<name>

# grab a user access token (sign in on the app pointed at local, or use the CLI/Studio),
# then:
curl -i -X POST http://localhost:54321/functions/v1/create-group \
  -H "Authorization: Bearer <USER_JWT>" -H "content-type: application/json" \
  -d '{"name":"Roomies","currency":"USD"}'
```

Confirm the negative path too: a direct client insert must be rejected —

```bash
# with an authenticated (non-service) JWT this must FAIL with a permissions error
curl -i -X POST "http://localhost:54321/rest/v1/expenses" \
  -H "Authorization: Bearer <USER_JWT>" -H "apikey: <ANON_KEY>" \
  -H "content-type: application/json" -d '{"group_id":"...","amount_cents":100}'
```

---

## Phase C — Regenerate types

New tables/views/functions must be reflected in the client types:

```bash
cd /home/giyuhwang/git/banban
supabase gen types typescript --local > app/lib/database.types.ts
# (or --project-id <ref> once pushed to the cloud)
```

Verify `group_invites`, `group_balances`, and the RPC signatures now appear in `app/lib/database.types.ts`.

---

## Phase D — Client: auth gate + data layer

### D1. Providers & session

Add TanStack Query and a session context. Create `app/lib/providers.tsx`:

```tsx
import { createContext, useContext, useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';

const queryClient = new QueryClient();

const SessionCtx = createContext<{ session: Session | null; loading: boolean }>({
  session: null, loading: true,
});
export const useSession = () => useContext(SessionCtx);

export function AppProviders({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <SessionCtx.Provider value={{ session, loading }}>{children}</SessionCtx.Provider>
    </QueryClientProvider>
  );
}
```

### D2. Route structure & auth gate

> **Note on M0 layout:** the routes root is `app/src/app/`, but the M0 auth stub sits at `app/(auth)/sign-in.tsx` (outside the routes root, so it isn't actually routable). Move it in and wire the gate.

Target route tree under `app/src/app/`:

```
src/app/
  _layout.tsx           # AppProviders + auth-gated Stack
  (auth)/
    sign-in.tsx         # moved from app/(auth)/sign-in.tsx
  (app)/
    _layout.tsx         # (optional) tabs/stack for signed-in area
    index.tsx           # Groups list  (replaces the demo home screen)
    new-group.tsx       # Create group
    join.tsx            # Join via invite token
    group/[id].tsx      # Group detail: feed + balances
    group/[id]/add.tsx  # Add expense
```

Replace `app/src/app/_layout.tsx` with a gate:

```tsx
import { useEffect } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { AppProviders, useSession } from '@/lib/providers';

function Gate() {
  const { session, loading } = useSession();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    const inAuth = segments[0] === '(auth)';
    if (!session && !inAuth) router.replace('/(auth)/sign-in');
    else if (session && inAuth) router.replace('/');
  }, [session, loading, segments]);

  return <Stack screenOptions={{ headerShown: true }} />;
}

export default function RootLayout() {
  return (
    <AppProviders>
      <Gate />
    </AppProviders>
  );
}
```

> The M0 `_layout.tsx` rendered `AppTabs` directly; you're replacing it with a `Stack` + gate. Keep the theme/`ThemedView`/`ThemedText` components — reuse them for styling the new screens. Move the demo `explore.tsx`/tab layout under `(app)` only if you still want a tab shell.

Move the sign-in screen and point its import at the real client (the M0 stub used a placeholder `webClientId`):

```bash
mkdir -p app/src/app/\(auth\)
git mv "app/(auth)/sign-in.tsx" "app/src/app/(auth)/sign-in.tsx"
```

Fix its relative import to `@/lib/supabase` (or `../../lib/supabase`) and set a real Google `webClientId` (from M0 OAuth config). After sign-in, `onAuthStateChange` fires and the gate redirects to `/`.

### D3. API wrappers & query hooks

Create `app/lib/api.ts`:

```ts
import { supabase } from './supabase';

async function invoke<T>(fn: string, body: unknown): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>(fn, { body });
  if (error) throw error;
  return data as T;
}

export const api = {
  createGroup: (name: string, currency = 'USD') =>
    invoke<{ group_id: string }>('create-group', { name, currency }),
  createInvite: (group_id: string) =>
    invoke<{ token: string }>('create-invite', { group_id }),
  acceptInvite: (token: string) =>
    invoke<{ group_id: string }>('accept-invite', { token }),
  createExpense: (input: {
    group_id: string; amount_cents: number; currency?: string;
    category?: string | null; receipt_url?: string | null; member_ids: string[];
  }) => invoke<{ expense_id: string }>('create-expense', input),
};
```

Create `app/lib/queries.ts`:

```ts
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from './supabase';
import { api } from './api';

export function useGroups() {
  return useQuery({
    queryKey: ['groups'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('groups')
        .select('id, name, currency, group_members(user_id)')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

export function useGroupMembers(groupId: string) {
  return useQuery({
    queryKey: ['members', groupId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('group_members')
        .select('user_id, role, profiles(display_name, email, avatar_url)')
        .eq('group_id', groupId);
      if (error) throw error;
      return data;
    },
  });
}

export function useExpenses(groupId: string) {
  return useQuery({
    queryKey: ['expenses', groupId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('expenses')
        .select('id, amount_cents, currency, category, paid_by, created_at, profiles:paid_by(display_name)')
        .eq('group_id', groupId)
        .is('deleted_at', null)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

export function useBalances(groupId: string) {
  return useQuery({
    queryKey: ['balances', groupId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('group_balances')
        .select('user_id, net_cents, profiles:user_id(display_name)')
        .eq('group_id', groupId);
      if (error) throw error;
      return data;
    },
  });
}

export function useCreateExpense(groupId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.createExpense,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['expenses', groupId] });
      qc.invalidateQueries({ queryKey: ['balances', groupId] });
    },
  });
}
```

Add a money helper `app/lib/money.ts`:

```ts
export const toCents = (dollars: string) => Math.round(parseFloat(dollars) * 100);
export const fmt = (cents: number, currency = 'USD') =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100);
```

---

## Phase E — Screens

Keep these functional; style with the existing `ThemedView`/`ThemedText`/`theme` constants. Minimal reference implementations:

### E1. Groups list — `src/app/(app)/index.tsx`

```tsx
import { FlatList, Pressable, Text, View } from 'react-native';
import { Link, useRouter } from 'expo-router';
import { useGroups } from '@/lib/queries';

export default function Groups() {
  const { data, isLoading } = useGroups();
  const router = useRouter();
  if (isLoading) return <Text>Loading…</Text>;
  return (
    <View style={{ flex: 1, padding: 16 }}>
      <FlatList
        data={data ?? []}
        keyExtractor={(g) => g.id}
        ListEmptyComponent={<Text>No groups yet — create one.</Text>}
        renderItem={({ item }) => (
          <Pressable onPress={() => router.push(`/group/${item.id}`)}>
            <Text style={{ paddingVertical: 12 }}>{item.name} · {item.currency}</Text>
          </Pressable>
        )}
      />
      <Link href="/new-group">+ New group</Link>
      <Link href="/join">Join with invite</Link>
    </View>
  );
}
```

### E2. Create group — `src/app/(app)/new-group.tsx`

```tsx
import { useState } from 'react';
import { Button, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export default function NewGroup() {
  const [name, setName] = useState('');
  const router = useRouter();
  const qc = useQueryClient();
  return (
    <View style={{ padding: 16, gap: 12 }}>
      <TextInput placeholder="Household name" value={name} onChangeText={setName}
        style={{ borderWidth: 1, padding: 12, borderRadius: 8 }} />
      <Button title="Create" onPress={async () => {
        const { group_id } = await api.createGroup(name);
        await qc.invalidateQueries({ queryKey: ['groups'] });
        router.replace(`/group/${group_id}`);
      }} />
    </View>
  );
}
```

### E3. Invite (from group detail) & Join — `src/app/(app)/join.tsx`

```tsx
import { useState } from 'react';
import { Button, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export default function Join() {
  const [token, setToken] = useState('');
  const router = useRouter();
  const qc = useQueryClient();
  return (
    <View style={{ padding: 16, gap: 12 }}>
      <TextInput placeholder="Invite code" value={token} onChangeText={setToken}
        autoCapitalize="none" style={{ borderWidth: 1, padding: 12, borderRadius: 8 }} />
      <Button title="Join group" onPress={async () => {
        const { group_id } = await api.acceptInvite(token.trim());
        await qc.invalidateQueries({ queryKey: ['groups'] });
        router.replace(`/group/${group_id}`);
      }} />
    </View>
  );
}
```

To generate an invite, add a "Share invite" button on the group detail screen that calls `api.createInvite(groupId)` and opens the native share sheet (`import { Share } from 'react-native'`) with the returned `token` (or a deep link like `banban://join?token=...` using the `scheme` in `app.json`). Wiring the deep-link handler is optional polish for M1; pasting the code is enough to pass acceptance.

### E4. Group detail — feed + balances tabs — `src/app/(app)/group/[id].tsx`

```tsx
import { useState } from 'react';
import { Button, FlatList, Share, Text, View } from 'react-native';
import { Link, useLocalSearchParams } from 'expo-router';
import { useExpenses, useBalances } from '@/lib/queries';
import { api } from '@/lib/api';
import { fmt } from '@/lib/money';

export default function GroupDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [tab, setTab] = useState<'feed' | 'balances'>('feed');
  const expenses = useExpenses(id);
  const balances = useBalances(id);

  return (
    <View style={{ flex: 1, padding: 16, gap: 8 }}>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Button title="Feed" onPress={() => setTab('feed')} />
        <Button title="Balances" onPress={() => setTab('balances')} />
        <Button title="Invite" onPress={async () => {
          const { token } = await api.createInvite(id);
          await Share.share({ message: `Join my Banban group — code: ${token}` });
        }} />
      </View>

      {tab === 'feed' ? (
        <FlatList
          data={expenses.data ?? []}
          keyExtractor={(e) => e.id}
          ListEmptyComponent={<Text>No expenses yet.</Text>}
          renderItem={({ item }) => (
            <View style={{ paddingVertical: 10 }}>
              <Text>{item.category ?? 'Expense'} · {fmt(item.amount_cents, item.currency)}</Text>
            </View>
          )}
        />
      ) : (
        <FlatList
          data={balances.data ?? []}
          keyExtractor={(b) => b.user_id}
          renderItem={({ item }) => (
            <Text style={{ paddingVertical: 10 }}>
              {item.profiles?.display_name ?? item.user_id}:{' '}
              {item.net_cents >= 0 ? `is owed ${fmt(item.net_cents)}` : `owes ${fmt(-item.net_cents)}`}
            </Text>
          )}
        />
      )}

      <Link href={`/group/${id}/add`}>+ Add expense</Link>
    </View>
  );
}
```

### E5. Add expense — `src/app/(app)/group/[id]/add.tsx`

```tsx
import { useState } from 'react';
import { Button, Switch, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useGroupMembers, useCreateExpense } from '@/lib/queries';
import { toCents } from '@/lib/money';

export default function AddExpense() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const members = useGroupMembers(id);
  const create = useCreateExpense(id);

  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('');
  const [selected, setSelected] = useState<Record<string, boolean>>({});

  const memberIds = (members.data ?? []).map((m) => m.user_id);
  const chosen = memberIds.filter((uid) => selected[uid] ?? true); // default: split across all

  return (
    <View style={{ padding: 16, gap: 12 }}>
      <TextInput placeholder="Amount (e.g. 42.50)" keyboardType="decimal-pad"
        value={amount} onChangeText={setAmount}
        style={{ borderWidth: 1, padding: 12, borderRadius: 8 }} />
      <TextInput placeholder="Category (Groceries…)" value={category} onChangeText={setCategory}
        style={{ borderWidth: 1, padding: 12, borderRadius: 8 }} />

      <Text>Split across:</Text>
      {(members.data ?? []).map((m) => (
        <View key={m.user_id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Switch value={selected[m.user_id] ?? true}
            onValueChange={(v) => setSelected((s) => ({ ...s, [m.user_id]: v }))} />
          <Text>{m.profiles?.display_name ?? m.user_id}</Text>
        </View>
      ))}

      <Button title={create.isPending ? 'Saving…' : 'Save expense'}
        disabled={create.isPending}
        onPress={async () => {
          await create.mutateAsync({
            group_id: id,
            amount_cents: toCents(amount),
            category: category || null,
            member_ids: chosen,
          });
          router.back();
        }} />
    </View>
  );
}
```

> Custom (unequal) splits and receipt upload are **out of M1 scope** (M2/M3). Equal split across the selected members is the MVP behavior. The `paid_by` is the signed-in caller (set server-side).

---

## Phase F — Wire up, run & self-test

```bash
cd app
npx expo start -c        # clear cache; open on a dev build / simulator
```

Manual test pass (matches the acceptance criteria):

1. Sign in with Google → gate redirects to Groups list.
2. Create "Roomies" → lands on group detail; you appear as `owner` in members.
3. Tap **Invite** → copy the code; on a **second account/device**, use **Join** with that code → you're now a member.
4. Add a `$100.00` expense split across 3 → feed shows it; **Balances** tab shows payer `+$66.66/67`, others `−$33.33/34`, summing to zero.
5. Confirm the deferrable trigger never errors (it won't, because `Σ shares = total`).
6. (Security) Try a raw PostgREST insert into `expenses` with a user JWT → **denied**.

---

## Phase G — Deploy backend & ship to TestFlight internal

### G1. Push backend to the linked Supabase project

```bash
cd /home/giyuhwang/git/banban
supabase db push                       # applies the 3 new migrations to the cloud DB
supabase functions deploy create-group create-invite accept-invite create-expense
supabase gen types typescript --project-id <ref> > app/lib/database.types.ts   # cloud-accurate types
```

No function secrets are required (URL / anon / service-role keys are auto-injected). Verify in the Supabase dashboard that the functions are deployed and the tables/view/RPCs exist.

### G2. iOS build → TestFlight internal (no Mac needed — EAS cloud)

The M0 `eas.json` already defines a `preview` profile (`distribution: internal`) and `production` (`autoIncrement`). For TestFlight, submit a store build:

```bash
cd app
eas login
eas build --platform ios --profile production      # cloud Mac builds & signs → .ipa
eas submit --platform ios --latest                 # uploads to App Store Connect
```

Then in **App Store Connect → TestFlight**:

1. Wait for the build to finish processing.
2. Add yourself/teammates to **Internal Testing** (up to 100 internal testers, **no review** needed).
3. Install via the **TestFlight** app on device and run the acceptance pass from Phase F on real hardware.

> Internal TestFlight is the fastest dogffood loop and needs no Apple review. (Android/Play closed testing and external TestFlight are M4 concerns.) For pure JS tweaks after this point, `eas update` ships fixes over-the-air without a rebuild.

### G3. Commit

```bash
git checkout -b m1-core-ledger
git add supabase/migrations supabase/functions app/ docs/setup/SETUPGUIDE_M1_banban.md
git commit   # money-write path, invites, balances, screens
```

---

## M1 exit checklist

- [ ] 3 new migrations applied locally **and** pushed to cloud (`group_invites`, ledger RPCs, `group_balances`).
- [ ] 4 Edge Functions deployed; each verifies the caller and (where relevant) membership.
- [ ] Regenerated `database.types.ts` includes the new objects.
- [ ] Auth gate redirects unauthenticated users to sign-in; signed-in users land on Groups.
- [ ] Create group · invite · join · add expense · feed · balances all work end-to-end.
- [ ] Even split verified (`$100/3 → 3334/3333/3333`, remainder rotates by expense id); trigger never fires.
- [ ] Direct client writes to money tables are rejected.
- [ ] Build installed via **TestFlight internal** and exercised on a real device.

**Next:** M2 — Receipts & Settle-Up (R2 presigned uploads, receipt attach, `PENDING → payee confirm` payments, idempotency). The `group_balances` view is already shaped to fold in confirmed payments then.
```
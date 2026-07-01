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
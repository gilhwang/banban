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

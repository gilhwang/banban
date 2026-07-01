-- Base-table SELECT grants for the client role.
--
-- RLS enforces WHICH rows are visible, but Postgres also requires a table-level
-- privilege before any policy is even consulted. M0 enabled RLS + wrote
-- "members can read" policies and REVOKEd writes, but never GRANTed the base
-- SELECT to `authenticated` — so member reads (feed, balances, membership check
-- inside the Edge Functions) fail with "permission denied for table ...".
--
-- Hosted Supabase often supplies these via default privileges; granting them
-- explicitly makes the schema behave identically locally and in the cloud.
-- Writes remain REVOKEd (money moves only through Edge Functions / service_role),
-- and every SELECT is still gated by the existing RLS policies.
grant select on
  public.profiles,
  public.groups,
  public.group_members,
  public.expenses,
  public.expense_splits,
  public.payments,
  public.group_invites
to authenticated;

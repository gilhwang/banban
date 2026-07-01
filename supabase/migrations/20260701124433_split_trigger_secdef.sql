-- Make the split-sum integrity check run with definer (owner) rights.
--
-- check_split_sum backs a DEFERRABLE INITIALLY DEFERRED constraint trigger, so it
-- fires at COMMIT — after the SECURITY DEFINER ledger RPC (create_expense) has
-- returned and the executing role has reverted to `service_role`. Without SECURITY
-- DEFINER the trigger body then runs as service_role and its SELECTs on
-- expenses / expense_splits fail with "permission denied for table expenses".
--
-- Running it SECURITY DEFINER (owned by postgres, like handle_new_user) lets the
-- check always read the ledger regardless of the committing role, so no table
-- grants to service_role are needed. Body is unchanged from M0 aside from the
-- security context + pinned search_path.
create or replace function public.check_split_sum()
returns trigger
language plpgsql
security definer set search_path = public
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

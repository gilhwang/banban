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

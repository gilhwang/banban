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
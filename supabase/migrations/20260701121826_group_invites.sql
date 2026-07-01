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

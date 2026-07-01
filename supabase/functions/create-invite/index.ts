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

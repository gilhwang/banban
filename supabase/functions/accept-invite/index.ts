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

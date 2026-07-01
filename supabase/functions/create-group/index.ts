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

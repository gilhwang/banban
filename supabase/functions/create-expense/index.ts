import { userClient, adminClient, json, cors } from '../_shared/util.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  const uc = userClient(req);
  const { data: { user } } = await uc.auth.getUser();
  if (!user) return json({ error: 'unauthorized' }, 401);

  const { group_id, amount_cents, currency, category, receipt_url, member_ids } = await req.json();

  // basic server-side validation (never trust the client)
  if (!Number.isInteger(amount_cents) || amount_cents <= 0)
    return json({ error: 'amount_cents must be a positive integer' }, 400);
  if (!Array.isArray(member_ids) || member_ids.length === 0)
    return json({ error: 'member_ids required' }, 400);

  const { data: member } = await uc
    .from('group_members').select('user_id')
    .eq('group_id', group_id).eq('user_id', user.id).maybeSingle();
  if (!member) return json({ error: 'forbidden' }, 403);

  const { data, error } = await adminClient().rpc('create_expense', {
    p_group: group_id,
    p_paid_by: user.id,
    p_amount: amount_cents,
    p_currency: currency ?? 'USD',
    p_category: category ?? null,
    p_receipt: receipt_url ?? null,
    p_members: member_ids,
  });
  if (error) return json({ error: error.message }, 400);
  return json({ expense_id: data });
});

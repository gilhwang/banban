import { supabase } from './supabase';

async function invoke<T>(fn: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>(fn, { body });
  if (error) throw error;
  return data as T;
}

export const api = {
  createGroup: (name: string, currency = 'USD') =>
    invoke<{ group_id: string }>('create-group', { name, currency }),
  createInvite: (group_id: string) =>
    invoke<{ token: string }>('create-invite', { group_id }),
  acceptInvite: (token: string) =>
    invoke<{ group_id: string }>('accept-invite', { token }),
  createExpense: (input: {
    group_id: string;
    amount_cents: number;
    currency?: string;
    category?: string | null;
    receipt_url?: string | null;
    member_ids: string[];
  }) => invoke<{ expense_id: string }>('create-expense', input),
};

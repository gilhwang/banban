import { useState } from 'react';
import { Button, StyleSheet, Switch, TextInput } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { toCents } from '@/lib/money';
import { useCreateExpense, useGroupMembers } from '@/lib/queries';

function memberName(profiles: { display_name: string | null } | { display_name: string | null }[] | null) {
  const p = Array.isArray(profiles) ? profiles[0] : profiles;
  return p?.display_name ?? null;
}

export default function AddExpense() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const members = useGroupMembers(id);
  const create = useCreateExpense(id);
  const theme = useTheme();

  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('');
  const [selected, setSelected] = useState<Record<string, boolean>>({});

  const rows = members.data ?? [];
  // Default: split across all members unless explicitly toggled off.
  const chosen = rows.map((m) => m.user_id).filter((uid) => selected[uid] ?? true);

  const cents = toCents(amount);
  const canSave = !create.isPending && Number.isFinite(cents) && cents > 0 && chosen.length > 0;

  const onSave = async () => {
    if (!canSave) return;
    await create.mutateAsync({
      group_id: id,
      amount_cents: cents,
      category: category.trim() || null,
      member_ids: chosen,
    });
    router.back();
  };

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'Add expense' }} />
      <TextInput
        placeholder="Amount (e.g. 42.50)"
        placeholderTextColor={theme.textSecondary}
        keyboardType="decimal-pad"
        value={amount}
        onChangeText={setAmount}
        style={[styles.input, { color: theme.text, borderColor: theme.backgroundSelected }]}
      />
      <TextInput
        placeholder="Category (Groceries…)"
        placeholderTextColor={theme.textSecondary}
        value={category}
        onChangeText={setCategory}
        style={[styles.input, { color: theme.text, borderColor: theme.backgroundSelected }]}
      />

      <ThemedText type="small" themeColor="textSecondary">
        Split across:
      </ThemedText>
      {rows.map((m) => (
        <ThemedView key={m.user_id} style={styles.memberRow}>
          <Switch
            value={selected[m.user_id] ?? true}
            onValueChange={(v) => setSelected((s) => ({ ...s, [m.user_id]: v }))}
          />
          <ThemedText>{memberName(m.profiles) ?? m.user_id}</ThemedText>
        </ThemedView>
      ))}

      <Button
        title={create.isPending ? 'Saving…' : 'Save expense'}
        disabled={!canSave}
        onPress={onSave}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: Spacing.three, gap: Spacing.three },
  input: {
    borderWidth: 1,
    padding: Spacing.three,
    borderRadius: Spacing.two,
    fontSize: 16,
  },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
});

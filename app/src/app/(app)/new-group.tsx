import { useState } from 'react';
import { Button, StyleSheet, TextInput } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';

import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { api } from '@/lib/api';

export default function NewGroup() {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const router = useRouter();
  const qc = useQueryClient();
  const theme = useTheme();

  const onCreate = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      const { group_id } = await api.createGroup(name.trim());
      await qc.invalidateQueries({ queryKey: ['groups'] });
      router.replace({ pathname: '/group/[id]', params: { id: group_id } });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'New group' }} />
      <TextInput
        placeholder="Household name"
        placeholderTextColor={theme.textSecondary}
        value={name}
        onChangeText={setName}
        autoFocus
        style={[styles.input, { color: theme.text, borderColor: theme.backgroundSelected }]}
      />
      <Button title={saving ? 'Creating…' : 'Create'} disabled={saving} onPress={onCreate} />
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
});

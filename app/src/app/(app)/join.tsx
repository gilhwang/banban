import { useState } from 'react';
import { Button, StyleSheet, TextInput } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';

import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { api } from '@/lib/api';

export default function Join() {
  const [token, setToken] = useState('');
  const [joining, setJoining] = useState(false);
  const router = useRouter();
  const qc = useQueryClient();
  const theme = useTheme();

  const onJoin = async () => {
    if (!token.trim() || joining) return;
    setJoining(true);
    try {
      const { group_id } = await api.acceptInvite(token.trim());
      await qc.invalidateQueries({ queryKey: ['groups'] });
      router.replace({ pathname: '/group/[id]', params: { id: group_id } });
    } finally {
      setJoining(false);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'Join group' }} />
      <TextInput
        placeholder="Invite code"
        placeholderTextColor={theme.textSecondary}
        value={token}
        onChangeText={setToken}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        style={[styles.input, { color: theme.text, borderColor: theme.backgroundSelected }]}
      />
      <Button title={joining ? 'Joining…' : 'Join group'} disabled={joining} onPress={onJoin} />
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

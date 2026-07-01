import { useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, Share, StyleSheet } from 'react-native';
import { Link, Stack, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { api } from '@/lib/api';
import { fmt } from '@/lib/money';
import { useBalances, useExpenses } from '@/lib/queries';

/** Supabase embeds a to-one relation as an object (or array, defensively). */
function displayName(profiles: { display_name: string | null } | { display_name: string | null }[] | null) {
  const p = Array.isArray(profiles) ? profiles[0] : profiles;
  return p?.display_name ?? null;
}

export default function GroupDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [tab, setTab] = useState<'feed' | 'balances'>('feed');
  const expenses = useExpenses(id);
  const balances = useBalances(id);
  const theme = useTheme();

  const onInvite = async () => {
    const { token } = await api.createInvite(id);
    await Share.share({ message: `Join my Banban group — code: ${token}` });
  };

  const TabButton = ({ value, label }: { value: 'feed' | 'balances'; label: string }) => (
    <Pressable
      onPress={() => setTab(value)}
      style={[
        styles.tab,
        { backgroundColor: tab === value ? theme.backgroundSelected : theme.backgroundElement },
      ]}>
      <ThemedText type="small">{label}</ThemedText>
    </Pressable>
  );

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'Group' }} />
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ThemedView style={styles.tabBar}>
          <TabButton value="feed" label="Feed" />
          <TabButton value="balances" label="Balances" />
          <Pressable onPress={onInvite} style={[styles.tab, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="small">Invite</ThemedText>
          </Pressable>
        </ThemedView>

        {tab === 'feed' ? (
          expenses.isLoading ? (
            <ActivityIndicator style={styles.loading} />
          ) : (
            <FlatList
              data={expenses.data ?? []}
              keyExtractor={(e) => e.id}
              contentContainerStyle={styles.list}
              ListEmptyComponent={
                <ThemedText themeColor="textSecondary">No expenses yet.</ThemedText>
              }
              renderItem={({ item }) => (
                <ThemedView style={[styles.item, { borderBottomColor: theme.backgroundElement }]}>
                  <ThemedText>{item.category ?? 'Expense'}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {fmt(item.amount_cents, item.currency)}
                    {displayName(item.profiles) ? ` · paid by ${displayName(item.profiles)}` : ''}
                  </ThemedText>
                </ThemedView>
              )}
            />
          )
        ) : balances.isLoading ? (
          <ActivityIndicator style={styles.loading} />
        ) : (
          <FlatList
            data={balances.data ?? []}
            keyExtractor={(b) => b.user_id ?? ''}
            contentContainerStyle={styles.list}
            ListEmptyComponent={
              <ThemedText themeColor="textSecondary">Nothing to settle.</ThemedText>
            }
            renderItem={({ item }) => {
              const net = item.net_cents ?? 0;
              return (
                <ThemedView style={[styles.item, { borderBottomColor: theme.backgroundElement }]}>
                  <ThemedText>{displayName(item.profiles) ?? item.user_id}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {net >= 0 ? `is owed ${fmt(net)}` : `owes ${fmt(-net)}`}
                  </ThemedText>
                </ThemedView>
              );
            }}
          />
        )}

        <Link href={{ pathname: '/group/[id]/add', params: { id } }} style={styles.addLink}>
          <ThemedText type="linkPrimary">+ Add expense</ThemedText>
        </Link>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safeArea: { flex: 1, paddingHorizontal: Spacing.three },
  tabBar: { flexDirection: 'row', gap: Spacing.two, paddingVertical: Spacing.two },
  tab: {
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.five,
  },
  loading: { marginTop: Spacing.five },
  list: { paddingTop: Spacing.two, flexGrow: 1 },
  item: {
    paddingVertical: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: Spacing.half,
  },
  addLink: { paddingVertical: Spacing.three },
});

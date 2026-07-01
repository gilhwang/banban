import { ActivityIndicator, FlatList, Pressable, StyleSheet } from 'react-native';
import { Link, Stack, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useGroups } from '@/lib/queries';

export default function Groups() {
  const { data, isLoading } = useGroups();
  const router = useRouter();
  const theme = useTheme();

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'Groups' }} />
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        {isLoading ? (
          <ActivityIndicator style={styles.loading} />
        ) : (
          <FlatList
            data={data ?? []}
            keyExtractor={(g) => g.id}
            contentContainerStyle={styles.list}
            ListEmptyComponent={
              <ThemedText themeColor="textSecondary">No groups yet — create one.</ThemedText>
            }
            renderItem={({ item }) => (
              <Pressable
                onPress={() => router.push({ pathname: '/group/[id]', params: { id: item.id } })}
                style={({ pressed }) => [
                  styles.row,
                  { borderBottomColor: theme.backgroundElement },
                  pressed && { opacity: 0.6 },
                ]}>
                <ThemedText type="default">{item.name}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {item.currency}
                </ThemedText>
              </Pressable>
            )}
          />
        )}

        <ThemedView style={styles.actions}>
          <Link href="/new-group" style={styles.action}>
            <ThemedText type="linkPrimary">+ New group</ThemedText>
          </Link>
          <Link href="/join" style={styles.action}>
            <ThemedText type="linkPrimary">Join with invite</ThemedText>
          </Link>
        </ThemedView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safeArea: { flex: 1, paddingHorizontal: Spacing.three },
  loading: { marginTop: Spacing.five },
  list: { paddingTop: Spacing.two, flexGrow: 1 },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  actions: {
    paddingVertical: Spacing.three,
    gap: Spacing.two,
  },
  action: { paddingVertical: Spacing.one },
});

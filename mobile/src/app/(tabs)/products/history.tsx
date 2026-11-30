import { useAuth } from '@/auth/AuthContext';
import { SignInRequired } from '@/components/authentication/SignInRequired';

import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  SectionList,
  StyleSheet,
  TextInput,
  View
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { likeProduct, listProductHistory, unlikeProduct, type HistoryItem } from '@/api/me';
import { ProductCard } from '@/components/product-card';
import { CompareStrip, PICKED_OUTLINE, useComparePicker } from '@/compare/compare-strip';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { SectionLabel } from '@/components/ui/section-label';
import { Brand, MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useTheme } from '@/hooks/use-theme';
import { useStore } from '@/store/StoreContext';

const PAGE_SIZE = 20;

// A navy left edge on cards picked for comparing. Passed as a plain object
// rather than a StyleSheet style, because on web the card's own border color
// would otherwise win over it.

// How each recorded interaction reads in the feed.
const EVENT_LABELS: Record<string, string> = {
  scanned: 'Scanned',
  viewed: 'Viewed',
  'viewed-from-search': 'Viewed from search',
  'viewed-from-recommendation': 'Viewed from recommendations',
  liked: 'Liked',
  unliked: 'Unliked',
};


type HistorySection = {
  title: string;
  data: HistoryItem[];
};

// What one loaded page of History looks like, tagged with the request it answers
// so a slow response can never overwrite a newer search.
type LoadedHistory = {
  key: string;
  items: HistoryItem[];
  nextCursor: string | null;
  error: string | null;
};

// History is an activity feed: the same product can appear many times, each
// entry saying how the user got to it and when.
export default function HistoryScreen() {
  const { user } = useAuth();
  return user ? <HistoryContent /> : <SignInRequired message="Sign in to see your history." />;
}

function HistoryContent() {
  const router = useRouter();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { store } = useStore();

  const [text, setText] = useState('');
  const query = useDebouncedValue(text.trim());
  const [reloadKey, setReloadKey] = useState(0);

  const requestKey = `${query}\u0000${reloadKey}\u0000${store?.store_id ?? ''}`;
  const [page, setPage] = useState<LoadedHistory | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const items = page?.items ?? [];
  const nextCursor = page?.nextCursor ?? null;
  const error = page?.key === requestKey ? page?.error ?? null : null;
  const loading = page?.key !== requestKey;

  // Reloads when the tab comes back into view, so newly recorded events appear
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      setReloadKey((key) => key + 1);
    }, []),
  );

  useEffect(() => {
    let cancelled = false;
    listProductHistory({ query, limit: PAGE_SIZE, storeId: store?.store_id })
      .then((loaded) => {
        if (cancelled) return;
        setPage({
          key: requestKey,
          items: loaded.items,
          nextCursor: loaded.next_cursor,
          error: null,
        });
      })
      .catch((problem: unknown) => {
        if (cancelled) return;
        setPage({ key: requestKey, items: [], nextCursor: null, error: errorMessage(problem) });
      });
    return () => {
      cancelled = true;
    };
  }, [requestKey, query, store?.store_id]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const more = await listProductHistory({ query, limit: PAGE_SIZE, cursor: nextCursor, storeId: store?.store_id });
      setPage((current) =>
        current && current.key === requestKey
          ? {
              ...current,
              items: [...current.items, ...more.items],
              nextCursor: more.next_cursor,
            }
          : current,
      );
    } catch (problem) {
      setPage((current) =>
        current
          ? { ...current, error: errorMessage(problem) }
          : { key: requestKey, items: [], nextCursor: null, error: errorMessage(problem) },
      );
    } finally {
      setLoadingMore(false);
    }
  };

  // Picking products to compare (shared with Likes)
  // Cards are picked by entry, since White and Black of one shoe are two
  // cards, and each is compared in its color/size (its photo and price)
  const picker = useComparePicker((historyId) => {
    const item = items.find((entry) => entry.history_id === historyId);
    return item
      ? { productId: item.product.product_id, category: item.product.category, color: item.color, size: item.size }
      : undefined;
  });
  const { selecting, selectedIds } = picker;

  // Opens the product on the color/size that was viewed
  const openProduct = (item: HistoryItem) =>
    router.push({
      pathname: '/product/[id]',
      params: {
        id: String(item.product.product_id),
        from: '/products/history',
        ...(item.color ? { color: item.color } : {}),
        ...(item.size ? { size: item.size } : {}),
      },
    });

  // The heart is for the color/size shown (like the Likes tab): it likes or
  // unlikes just that one. It shows the current state, not the one at the time.
  const toggleLike = async (item: HistoryItem) => {
    const productId = item.product.product_id;
    const wasLiked = item.product.is_liked;
    setPage((current) =>
      current
        ? { ...current, items: setProductLiked(current.items, item, !wasLiked) }
        : current,
    );
    try {
      if (wasLiked) {
        await unlikeProduct(productId, store?.store_id, item.color, item.size);
      } else {
        await likeProduct(productId, store?.store_id, item.color, item.size);
      }
    } catch (problem) {
      setPage((current) =>
        current
          ? {
              ...current,
              items: setProductLiked(current.items, item, wasLiked),
              error: errorMessage(problem),
            }
          : current,
      );
    }
  };
  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['left', 'right']}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="Search your product history"
          placeholderTextColor={theme.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          style={[
            styles.search,
            { color: theme.text, backgroundColor: theme.card, borderColor: theme.border },
          ]}
        />

        {/* Shown under the search bar, only while loading, so no empty line sits above it */}
        {loading && items.length === 0 && (
          <ThemedText type="small" themeColor="textSecondary">
            Loading your activity
          </ThemedText>
        )}

        {/* Navy strip: Compare starts picking, then opens the comparison */}
        <CompareStrip picker={picker} />

        {error && (
          <ThemedView style={styles.message}>
            <ThemedText themeColor="textSecondary">{error}</ThemedText>
            <Pressable
              onPress={() => setReloadKey((key) => key + 1)}
              style={({ pressed }) => pressed && styles.pressed}>
              <ThemedText type="linkPrimary">Try again</ThemedText>
            </Pressable>
          </ThemedView>
        )}

        {loading && items.length === 0 && <ActivityIndicator />}

        <SectionList
          sections={groupByDay(items)}
          keyExtractor={(item) => String(item.history_id)}
          stickySectionHeadersEnabled={false}
          // Full width, so the scroll bar sits at the screen's edge
          style={styles.edgeToEdge}
          contentContainerStyle={[
            styles.list,
            // Stops just above the tabs, the same as the Shopping List
            { paddingBottom: Platform.OS === 'ios' ? insets.bottom + Spacing.three : Spacing.three },
          ]}
          keyboardShouldPersistTaps="handled"
          renderSectionHeader={({ section }) => (
            <SectionLabel label={section.title} style={styles.sectionTitle} />
          )}
          
          renderItem={({ item }) => {
            const selected = selectedIds.includes(item.history_id);

            return (
              <View style={styles.historyEntry}>
                <View style={styles.productCardWrapper}>
                  <ProductCard
                    product={item.product}
                    isLiked={item.product.is_liked}
                    onToggleLike={() => toggleLike(item)}
                    showDetails={false}
                    // Same layout as Likes: price under the text, one-line store price
                    priceBelow
                    singleLines
                    // A blue outline marks the products picked for comparing
                    style={selected ? PICKED_OUTLINE : undefined}
                    event={`${EVENT_LABELS[item.interaction] ?? item.interaction} · ${formatTime(
                      item.occurred_at,
                    )}`}
                    // No store or past-price line: it made rows very tall, and a
                    // product can be viewed from home, not only at a store
                    // While picking, a tap selects the product instead of opening it
                    onPress={() =>
                      selecting
                        ? picker.toggle(item.history_id)
                        : openProduct(item)
                    }
                  />
                </View>
              </View>
            );
          }}

          ListEmptyComponent={
            !loading && !error ? (
              <EmptyHistory
                query={query}
                onClear={() => setText('')}
                onBrowse={() => router.push('/search')}
              />
            ) : null
          }
          ListFooterComponent={
            nextCursor ? (
              <Pressable
                onPress={loadMore}
                disabled={loadingMore}
                accessibilityRole="button"
                style={({ pressed }) => [styles.loadMore, pressed && styles.pressed]}>
                <ThemedView type="backgroundElement" style={styles.loadMoreButton}>
                  <ThemedText type="smallBold">
                    {loadingMore ? 'Loading…' : 'Load more'}
                  </ThemedText>
                </ThemedView>
              </Pressable>
            ) : null
          }
        />
      </SafeAreaView>
    </ThemedView>
  );
}

function EmptyHistory({
  query,
  onClear,
  onBrowse,
}: {
  query: string;
  onClear: () => void;
  onBrowse: () => void;
}) {
  if (query) {
    return (
      <ThemedView style={styles.message}>
        <ThemedText themeColor="textSecondary">{`No history matches "${query}".`}</ThemedText>
        <Pressable onPress={onClear} style={({ pressed }) => pressed && styles.pressed}>
          <ThemedText type="linkPrimary">Clear search</ThemedText>
        </Pressable>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.message}>
      <ThemedText type="smallBold">No product activity yet</ThemedText>
      <ThemedText themeColor="textSecondary">Scan a product to see activity here.</ThemedText>
      <Pressable onPress={onBrowse} style={({ pressed }) => pressed && styles.pressed}>
        <ThemedText type="linkPrimary">Browse products</ThemedText>
      </Pressable>
    </ThemedView>
  );
}

// Updates the like state of the rows for one product in one color/size
function setProductLiked(
  items: HistoryItem[],
  changed: HistoryItem,
  isLiked: boolean,
): HistoryItem[] {
  const same = (a?: string | null, b?: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
  return items.map((item) =>
    item.product.product_id === changed.product.product_id &&
    same(item.color, changed.color) &&
    same(item.size, changed.size)
      ? { ...item, product: { ...item.product, is_liked: isLiked } }
      : item,
  );
}

// "Today", "Yesterday", then a readable date, keeping newest-first order
function groupByDay(items: HistoryItem[]): HistorySection[] {
  const sections: HistorySection[] = [];
  for (const item of items) {
    const title = dayTitle(item.occurred_at);
    const last = sections[sections.length - 1];
    if (last && last.title === title) {
      last.data.push(item);
    } else {
      sections.push({ title, data: [item] });
    }
  }
  return sections;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function dayTitle(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const today = startOfDay(new Date());
  const day = startOfDay(date);
  if (day === today) return 'Today';
  if (day === today - 24 * 60 * 60 * 1000) return 'Yesterday';
  return date.toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

// The user's own clock; the backend stores UTC
function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function errorMessage(problem: unknown): string {
  if (problem instanceof TypeError) {
    return 'Could not reach the backend. Is it running?';
  }
  if (problem instanceof Error) {
    return problem.message;
  }
  return 'Could not load your history.';
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    flexDirection: 'row',
  },
  safeArea: {
    flex: 1,
    paddingHorizontal: Spacing.four,
    // The segment control above this stack already handles the top inset
    paddingTop: Spacing.two,
    gap: Spacing.two,
    maxWidth: MaxContentWidth,
  },
  search: {
    fontSize: 16,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.medium,
    borderWidth: 1,
  },
  message: {
    gap: Spacing.one,
    paddingVertical: Spacing.two,
  },
  edgeToEdge: {
    marginHorizontal: -Spacing.four,
  },
  list: {
    gap: Spacing.two,
    paddingTop: Spacing.two,
    paddingHorizontal: Spacing.four,
  },
  sectionTitle: {
    paddingTop: Spacing.two,
  },
  historyEntry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  productCardWrapper: {
    flex: 1,
    minWidth: 0,
  },
  loadMore: {
    paddingVertical: Spacing.two,
  },
  loadMoreButton: {
    alignItems: 'center',
    paddingVertical: Spacing.two + Spacing.half,
    borderRadius: Spacing.three,
  },
  pressed: {
    opacity: 0.6,
  },
});
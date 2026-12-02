import { useAuth } from '@/auth/AuthContext';
import { SignInRequired } from '@/components/authentication/SignInRequired';
import { CompareStrip, PICKED_OUTLINE, useComparePicker } from '@/compare/compare-strip';

import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  likeProduct,
  listLikedProducts,
  unlikeProduct,
  type LikedProduct,
  type LikedSort,
} from '@/api/me';
import { ProductCard } from '@/components/product-card';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BottomTabInset, Brand, MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useTheme } from '@/hooks/use-theme';
import { useStore } from '@/store/StoreContext';

const PAGE_SIZE = 20;

// Defines the sort options available to the user. 
const SORTS: { value: LikedSort; label: string }[] = [
  { value: 'recent', label: 'Recently liked' },
  { value: 'name', label: 'Name: A–Z' },
  { value: 'rating', label: 'Rating' },
  { value: 'price', label: 'Price' },
];

// What one loaded page of Likes looks like, tagged with the request it answers
// so a slow response can never overwrite a newer search.
type LoadedLikes = {
  key: string;
  items: LikedProduct[];
  nextCursor: string | null;
  error: string | null;
};

// Likes is the user's current saved collection, so unlike removes the card here
// but leaves the earlier interaction in History.
export default function LikesScreen() {
  const { user } = useAuth();
  return user ? <LikesContent /> : <SignInRequired message="Sign in to see your likes." />;
}

function LikesContent() {
  const router = useRouter();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { store } = useStore();

  // The search text, debounced for the backend request
  const [text, setText] = useState('');
  const query = useDebouncedValue(text.trim());
  const [sort, setSort] = useState<LikedSort>('recent');
  const [reloadKey, setReloadKey] = useState(0);

  // Creates a unique key for this request, so a slow response can't overwrite a newer one.
  const requestKey = `${query}\u0000${sort}\u0000${reloadKey}\u0000${store?.store_id ?? ''}`;
  const [page, setPage] = useState<LoadedLikes | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // What an unlike just removed, so UNDO can put it back
  const [undoItem, setUndoItem] = useState<LikedProduct | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A page for an older request is stale: keep showing it while the new one loads
  const items = page?.items ?? [];
  // Picking liked products to compare (same strip as History). Cards are
  // picked by like, since one shoe can be liked in two colors, and each is
  // compared in its liked color/size (its photo and price).
  const picker = useComparePicker((likeId) => {
    const item = items.find((liked) => liked.like_id === likeId);
    return item
      ? { productId: item.product_id, category: item.category, color: item.liked_color, size: item.liked_size }
      : undefined;
  });
  const nextCursor = page?.nextCursor ?? null;
  const error = page?.key === requestKey ? page?.error ?? null : null;
  const loading = page?.key !== requestKey;

  // Reloads every time the tab comes into view, so a like made on the product
  // page shows up here. (The first view counts too: this screen can be set up
  // before it's shown, so its first load may already be out of date.)
  useFocusEffect(
    useCallback(() => {
      setReloadKey((key) => key + 1);
    }, []),
  );

  // Loads the first page of Likes, or a new search/sort. The backend returns
  // the user's most recent likes first, so we don't need to sort them here.
  useEffect(() => {
    let cancelled = false;
    listLikedProducts({ query, sort, limit: PAGE_SIZE, storeId: store?.store_id })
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
  }, [requestKey, query, sort, store?.store_id]);

  // Switching store changes the prices on every row, and must also cancel any
  // price sort: the backend rejects sort=price with no store and would answer
  // 400 on the next page of a cursor started under another store.
  useEffect(() => {
    if (store === null && sort === 'price') setSort('recent');
  }, [store, sort]);

  // Stops the undo timer if the screen goes away
  useEffect(
    () => () => {
      if (undoTimer.current) clearTimeout(undoTimer.current);
    },
    [],
  );

  // Loads the next page of Likes, if any. 
  // The backend returns the user's most recent likes first, so we don't need to sort them here.
  const loadMore = async () => {
    // Don't load more if there's no next page or if we're already loading more
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const more = await listLikedProducts({
        query,
        sort,
        limit: PAGE_SIZE,
        cursor: nextCursor,
        storeId: store?.store_id,
      });
      // Check the request key to ensure this response is for the current request, not a stale one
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

  // Removes the card straight away, then tells the backend. If that fails the
  // card comes back and the user sees why.
  const removeLike = async (product: LikedProduct) => {
    setPage((current) =>
      current
        ? {
            ...current,
            items: current.items.filter((item) => item.like_id !== product.like_id),
          }
        : current,
    );
    setUndoItem(product);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndoItem(null), 6000);

    try {
      // Only this color/size; a like of the product as a whole removes it all
      await unlikeProduct(product.product_id, store?.store_id, product.liked_color, product.liked_size);
    } catch (problem) {
      setUndoItem(null);
      setPage((current) =>
        current
          ? { ...current, error: errorMessage(problem) }
          : { key: requestKey, items: [], nextCursor: null, error: errorMessage(problem) },
      );
      setReloadKey((key) => key + 1);
    }
  };

  // Undoes the last remove, if any. The undo timer is cleared so the user can't
  // undo twice in a row.
  const undoRemove = async () => {
    const item = undoItem;
    if (!item) return;
    setUndoItem(null);
    setPage((current) =>
      current ? { ...current, items: [item, ...current.items] } : current,
    );
    try {
      await likeProduct(item.product_id, store?.store_id, item.liked_color, item.liked_size);
    } catch (problem) {
      setPage((current) =>
        current
          ? { ...current, error: errorMessage(problem) }
          : { key: requestKey, items: [], nextCursor: null, error: errorMessage(problem) },
      );
      setReloadKey((key) => key + 1);
    }
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['left', 'right']}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="Search liked products"
          placeholderTextColor={theme.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          style={[
            styles.search,
            { color: theme.text, backgroundColor: theme.card, borderColor: theme.border },
          ]}
        />

        {/* Creates sort options. Price sorting needs a store (the backend
            answers 400 without one), so the chip is only offered with one. */}
        {/* One row that scrolls sideways, so every sort fits on one line */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          // flexGrow 0: on Android a sideways list otherwise stretches to fill
          // the screen's height, pushing the products far down
          style={[styles.edgeToEdge, styles.sortRow]}
          contentContainerStyle={styles.sorts}>
          {SORTS.filter((option) => option.value !== 'price' || store !== null).map(
            (option) => (
              <Pressable
                key={option.value}
                onPress={() => setSort(option.value)}
                accessibilityRole="button"
                accessibilityState={{ selected: sort === option.value }}
                style={({ pressed }) => pressed && styles.pressed}>
                {/* The chosen sort is filled navy, the others are outlined */}
                <ThemedView
                  type="card"
                  style={[
                    styles.chip,
                    sort === option.value
                      ? { backgroundColor: Brand.navy, borderColor: Brand.navy }
                      : { borderColor: theme.border },
                  ]}>
                  <ThemedText
                    type="small"
                    style={sort === option.value ? styles.chipSelectedText : undefined}>
                    {option.label}
                  </ThemedText>
                </ThemedView>
              </Pressable>
            ),
          )}
        </ScrollView>

        {/* Comparing needs at least 2 liked products */}
        {(items.length >= 2 || picker.selecting) && <CompareStrip picker={picker} />}

        {/* Shows the error message for the current request, not a stale one */}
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

        <FlatList
          data={items}
          keyExtractor={(product) => String(product.like_id)}
          // Full width, so the scroll bar sits at the screen's edge
          style={styles.edgeToEdge}
          contentContainerStyle={[
            styles.list,
            // Stops just above the tabs, the same as the Shopping List
            { paddingBottom: Platform.OS === 'ios' ? insets.bottom + Spacing.three : Spacing.three },
          ]}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <ProductCard
              product={item}
              isLiked
              onToggleLike={() => removeLike(item)}
              meta={
                item.liked_color ? `Color: ${item.liked_color}` : item.liked_size ? `Size: ${item.liked_size}` : null
              }
              // The price goes under the text, so the name and details get the full width
              priceBelow
              singleLines
              // A blue outline marks the products picked for comparing
              style={picker.selectedIds.includes(item.like_id) ? PICKED_OUTLINE : undefined}
              // While picking, a tap picks the product instead of opening it
              onPress={() =>
                picker.selecting
                  ? picker.toggle(item.like_id)
                  : router.push({
                  pathname: '/product/[id]',
                  // Opens on the color/size it was liked in
                  params: {
                    id: String(item.product_id),
                    from: '/products',
                    ...(item.liked_color ? { color: item.liked_color } : {}),
                    ...(item.liked_size ? { size: item.liked_size } : {}),
                  },
                })
              }
            />
          )}
          ListEmptyComponent={
            !loading && !error ? (
              <EmptyLikes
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

        {undoItem && (
          <ThemedView
            type="backgroundSelected"
            style={[styles.undo, { bottom: insets.bottom + BottomTabInset + Spacing.three }]}>
            <ThemedText type="small">Product removed from Likes.</ThemedText>
            <Pressable
              onPress={undoRemove}
              accessibilityRole="button"
              accessibilityLabel={`Undo removing ${undoItem.name} from Likes`}
              style={({ pressed }) => pressed && styles.pressed}>
              <ThemedText type="linkPrimary">UNDO</ThemedText>
            </Pressable>
          </ThemedView>
        )}
      </SafeAreaView>
    </ThemedView>
  );
}

// Shows a message when there are no liked products, or when a search returns no results.
function EmptyLikes({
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
        <ThemedText themeColor="textSecondary">{`No liked products match "${query}".`}</ThemedText>
        <Pressable onPress={onClear} style={({ pressed }) => pressed && styles.pressed}>
          <ThemedText type="linkPrimary">Clear search</ThemedText>
        </Pressable>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.message}>
      <ThemedText type="smallBold">No saved products yet</ThemedText>
      <ThemedText themeColor="textSecondary">
        Tap the heart on a product to save it here.
      </ThemedText>
      <Pressable onPress={onBrowse} style={({ pressed }) => pressed && styles.pressed}>
        <ThemedText type="linkPrimary">Browse products</ThemedText>
      </Pressable>
    </ThemedView>
  );
}

function errorMessage(problem: unknown): string {
  if (problem instanceof TypeError) {
    return 'Could not reach the backend. Is it running?';
  }
  if (problem instanceof Error) {
    return problem.message;
  }
  return 'Could not load your likes.';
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
  // Its own height only: not stretched (flexGrow) and not squeezed
  // (flexShrink, which on Android cut off the bottom of the chips' text)
  sortRow: {
    flexGrow: 0,
    flexShrink: 0,
  },
  sorts: {
    flexDirection: 'row',
    gap: Spacing.two,
    paddingHorizontal: Spacing.four,
  },
  chip: {
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  chipSelectedText: {
    color: '#ffffff',
    fontWeight: '700',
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
  loadMore: {
    paddingVertical: Spacing.two,
  },
  loadMoreButton: {
    alignItems: 'center',
    paddingVertical: Spacing.two + Spacing.half,
    borderRadius: Spacing.three,
  },
  undo: {
    position: 'absolute',
    left: Spacing.three,
    right: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.three,
  },
  pressed: {
    opacity: 0.6,
  },
});
import { useAuth } from '@/auth/AuthContext';
import { SignInRequired } from '@/components/authentication/SignInRequired';

import { Image } from "expo-image";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { getComparison, type CompareItem, type ComparisonData } from '@/api/compare';
import { fitLabel, productImageUrl, storePriceLine, storePriceValue } from '@/api/products';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SectionLabel } from '@/components/ui/section-label';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Brand, MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { compareHref, readSelection, selectionProblem } from '@/compare/selection';
import { useTheme } from '@/hooks/use-theme';
import { useStore } from '@/store/StoreContext';

// Each product gets a column this wide. More than fit on screen scroll sideways.
const COLUMN_WIDTH = 168;

// Side-by-side comparison, e.g. /compare?ids=3,7
export default function CompareScreen() {
  const { user } = useAuth();
  return user ? <CompareContent /> : <SignInRequired message="Sign in to compare products." title="Compare products" />;
}

function CompareContent() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { ids: idsParam, colors: colorsParam, sizes: sizesParam } = useLocalSearchParams<{
    ids?: string;
    colors?: string;
    sizes?: string;
  }>();
  const selection = useMemo(
    () => readSelection(idsParam, colorsParam, sizesParam),
    [idsParam, colorsParam, sizesParam],
  );
  const { store } = useStore();

  const [data, setData] = useState<ComparisonData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Goes up by one each time "Try again" is pressed, which loads again
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // Don't load anything for a selection that can't be compared
    if (selection.problem) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getComparison(selection.ids, store?.store_id, selection.colors, selection.sizes)
      .then((found) => {
        if (!cancelled) setData(found);
      })
      .catch((problem: unknown) => {
        if (!cancelled) {
          setData(null);
          setError(
            problem instanceof TypeError
              ? "Could not reach the backend. Is it running?"
              : problem instanceof Error && problem.message.startsWith("You can only")
                ? problem.message
                : "Could not load the comparison. Try again.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selection, attempt, store?.store_id]);

  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/" as Href);

  // Some products may have been deleted. Check the size again with what's left.
  const items = data?.items ?? [];
  const problem =
    selection.problem ?? (data ? selectionProblem(items.length) : null);

  const openProduct = (item: CompareItem) => {
    const here = compareHref(selection.ids, selection.colors, selection.sizes);
    // Opens on the color/size it was compared in
    const color = item.color ? `&color=${encodeURIComponent(item.color)}` : '';
    const size = item.size ? `&size=${encodeURIComponent(item.size)}` : '';
    router.push(
      `/product/${item.product.product_id}?from=${encodeURIComponent(here)}${color}${size}` as Href,
    );
  };

  return (
    <ThemedView style={styles.container}>
      {/* Ends just above the home indicator: this screen has no tab bar under it */}
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + Spacing.three }]}>
        <ScreenHeader
          title="Compare products"
          eyebrow="Side by side"
          fallback="/products/history"
        />

        <View style={styles.content}>

          {loading ? (
            <ActivityIndicator />
          ) : error ? (
            <View style={styles.message}>
              <ThemedText themeColor="textSecondary">{error}</ThemedText>
              <Pressable
                onPress={() => setAttempt((count) => count + 1)}
                style={({ pressed }) => pressed && styles.pressed}
              >
                <ThemedText type="linkPrimary">Try again</ThemedText>
              </Pressable>
            </View>
          ) : problem ? (
            <View style={styles.message}>
              <ThemedText>{problem}</ThemedText>
              {data && data.missing.length > 0 && (
                <MissingNote count={data.missing.length} />
              )}
              <ThemedText type="small" themeColor="textSecondary">
                Select products from your History to compare them.
              </ThemedText>
              <Pressable
                onPress={goBack}
                style={({ pressed }) => pressed && styles.pressed}
              >
                <ThemedText type="linkPrimary">Go back</ThemedText>
              </Pressable>
            </View>
          ) : data ? (
            <>
              {data.missing.length > 0 && <MissingNote count={data.missing.length} />}
              {data.best_for_you !== null && (
                <View style={styles.bestForYou}>
                  <Text style={styles.bestForYouLabel}>BEST FOR YOU</Text>
                  <Text style={styles.bestForYouName}>
                    {items.find((item) => item.product.product_id === data.best_for_you)
                      ?.product.name ?? 'Selected product'}
                  </Text>
                </View>
              )}
              <ComparisonTable items={items} onOpen={openProduct} />
            </>
          ) : null}
        </View>
      </ScrollView>
    </ThemedView>
  );
}

function MissingNote({ count }: { count: number }) {
  return (
    <ThemedText type="small" themeColor="textSecondary">
      {count === 1
        ? "1 product is no longer available and was left out."
        : `${count} products are no longer available and were left out.`}
    </ThemedText>
  );
}

// One column per product and one row per detail, so the same detail lines up across products
function ComparisonTable({ items, onOpen }: { items: CompareItem[]; onOpen: (item: CompareItem) => void }) {
  const { store } = useStore();
  const theme = useTheme();
  // Prices at the shopper's chosen store. storePriceValue already returns null
  // rather than NaN for a missing or non-finite price.
  const prices = items.map(({ product }) => {
    const price = storePriceValue(product);
    return price === null ? null : Math.round(price * 100) / 100;
  });
  const ratings = items.map(({ product }) =>
    product.rating === null ? null : Math.round(product.rating * 10) / 10,
  );

  const lowestPrice = bestIndexes(prices, "lowest");
  const highestRating = bestIndexes(ratings, "highest");

  return (
    // Full screen width, so columns slide off the screen's edges instead of
    // being cut off inside the margins. No scroll bar: the cut-off column
    // already shows there's more to the side.
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.tableScroll}
      contentContainerStyle={styles.table}
    >
      <View style={styles.tableBody}>
        <Row>
          {items.map((item, index) => {
            const imageUrl = productImageUrl(item.product);
            return (
              <Pressable
                key={index}
                onPress={() => onOpen(item)}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.cell,
                  styles.productCell,
                  { backgroundColor: theme.card, borderColor: theme.border },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.productNumber}>{`PRODUCT ${index + 1}`}</Text>
                {imageUrl ? (
                  <Image
                    source={{ uri: imageUrl }}
                    style={styles.image}
                    contentFit="contain"
                  />
                ) : (
                  <ThemedView type="backgroundSelected" style={styles.image} />
                )}
                <ThemedText type="smallBold" numberOfLines={3} style={styles.productName}>
                  {item.product.name}
                </ThemedText>
                {/* The color/size compared, so White and Black of one shoe tell apart */}
                {(item.color || item.size) && (
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} style={styles.productName}>
                    {item.color ?? item.size}
                  </ThemedText>
                )}
              </Pressable>
            );
          })}
        </Row>

        <Row label="Price">
          {items.map((item, index) => {
            const line = storePriceLine(
              item.product,
              store?.store_id ?? null,
              store?.name ?? null,
            );
            return (
              <Cell
                key={index}
                value={line.price ?? line.label}
                strong={line.price !== null}
                badge={lowestPrice.has(index) ? 'Lowest price' : null}
              />
            );
          })}
        </Row>

        <Row label="Rating">
          {items.map((item, index) => (
            <Cell
              key={index}
              value={
                item.product.rating === null
                  ? "No rating"
                  : `${item.product.rating.toFixed(1)} / 5`
              }
              badge={highestRating.has(index) ? "Highest rated" : null}
            />
          ))}
        </Row>

        <Row label="Reviews">
          {items.map((item, index) => (
            <Cell
              key={index}
              value={
                item.review_count === null
                  ? "Not available"
                  : String(item.review_count)
              }
            />
          ))}
        </Row>

        <Row label="Brand">
          {items.map((item, index) => (
            <Cell
              key={index}
              value={item.product.brand ?? "Unknown"}
            />
          ))}
        </Row>

        {/* Shoes only: who each pair is sized for */}
        {items.some((item) => item.product.fit) && (
          <Row label="Fit">
            {items.map((item, index) => (
              <Cell
                key={index}
                value={fitLabel(item.product.fit) ?? "—"}
              />
            ))}
          </Row>
        )}

        <Row label="Type">
          {items.map((item, index) => (
            <Cell
              key={index}
              value={item.product.product_type}
            />
          ))}
        </Row>

        <Row label="About">
          {items.map((item, index) => (
            <Cell
              key={index}
              value={item.product.description ?? "No description"}
              small
              lines={6}
            />
          ))}
        </Row>

        <Row label="Pros">
          {items.map((item, index) => (
            <Cell
              key={index}
              value={
                item.pros.length > 0
                  ? item.pros.map((pro) => `✓ ${pro}`).join('\n\n')
                  : 'No notable advantages'
              }
              small
            />
          ))}
        </Row>

        <Row label="Cons">
          {items.map((item, index) => (
            <Cell
              key={index}
              value={
                item.cons.length > 0
                  ? item.cons.map((con) => `− ${con}`).join('\n\n')
                  : 'No notable disadvantages'
              }
              small
            />
          ))}
        </Row>

        {/* Missing review information */}
        <Row label="Notes">
          {items.map((item, index) => (
            <Cell
              key={index}
              value={
                item.notes.length > 0
                  ? item.notes.join('\n\n')
                  : 'No additional notes'
              }
              small
            />
          ))}
        </Row>

        <Row>
          {items.map((item, index) => (
            <Pressable
              key={index}
              onPress={() => onOpen(item)}
              style={({ pressed }) => [styles.cell, pressed && styles.pressed]}
            >
              <ThemedText type="linkPrimary">View product ›</ThemedText>
            </Pressable>
          ))}
        </Row>
      </View>
    </ScrollView>
  );
}

function Row({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <View style={styles.rowGroup}>
      {label && <SectionLabel label={label} />}
      <View style={styles.row}>{children}</View>
    </View>
  );
}

function Cell({
  value,
  badge = null,
  small = false,
  strong = false,
  lines,
}: {
  value: string;
  badge?: string | null;
  small?: boolean;
  // Bold navy, used for prices
  strong?: boolean;
  lines?: number;
}) {
  const theme = useTheme();
  return (
    <ThemedView
      type="card"
      style={[styles.cell, styles.valueCell, { borderColor: theme.border }]}
    >
      <ThemedText
        type={small ? "small" : "default"}
        themeColor={strong ? "link" : undefined}
        style={strong && styles.strong}
        numberOfLines={lines}
      >
        {value}
      </ThemedText>
      {badge && <Text style={styles.badge}>{badge.toUpperCase()}</Text>}
    </ThemedView>
  );
}

// Which products have the best value. Ties all count. Only marked when at least
// two products have a value and they aren't all the same, so the badge means something.
// Non-finite values are dropped too: a NaN survives a null-only filter and would
// poison Math.min/Math.max, silently removing every badge.
function bestIndexes(values: (number | null)[], want: 'lowest' | 'highest'): Set<number> {
  const known = values.filter(
    (value): value is number => value !== null && Number.isFinite(value),
  );
  if (known.length < 2 || Math.min(...known) === Math.max(...known)) return new Set();
  const best = want === 'lowest' ? Math.min(...known) : Math.max(...known);
  return new Set(values.flatMap((value, index) => (value === best ? [index] : [])));
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scroll: {},
  content: {
    width: "100%",
    maxWidth: MaxContentWidth,
    alignSelf: "center",
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    gap: Spacing.three,
  },
  message: {
    gap: Spacing.two,
  },
  tableScroll: {
    marginHorizontal: -Spacing.four,
  },
  table: {
    paddingHorizontal: Spacing.four,
  },
  tableBody: {
    gap: Spacing.three,
  },
  rowGroup: {
    gap: Spacing.one,
  },
  row: {
    flexDirection: "row",
    gap: Spacing.two,
  },
  cell: {
    width: COLUMN_WIDTH,
    gap: Spacing.two,
  },
  // The top card of each column: a navy "PRODUCT 1" strip, the photo and the name
  productCell: {
    borderWidth: 1,
    borderRadius: Radius.medium,
    overflow: "hidden",
    alignItems: "center",
    paddingBottom: Spacing.three,
  },
  productNumber: {
    alignSelf: "stretch",
    textAlign: "center",
    backgroundColor: Brand.navy,
    color: "#ffffff",
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "800",
    letterSpacing: 1.4,
    paddingVertical: Spacing.one + 1,
  },
  productName: {
    textAlign: "center",
    paddingHorizontal: Spacing.two,
  },
  valueCell: {
    padding: Spacing.two + Spacing.one,
    borderRadius: Radius.medium,
    borderWidth: 1,
    gap: Spacing.one,
  },
  image: {
    width: COLUMN_WIDTH - Spacing.four,
    height: 100,
    borderRadius: Radius.small,
    backgroundColor: "#ffffff",
  },
  strong: {
    fontWeight: "800",
  },
  // Red pill, e.g. LOWEST PRICE
  badge: {
    alignSelf: "flex-start",
    backgroundColor: Brand.red,
    color: "#ffffff",
    fontSize: 10,
    lineHeight: 14,
    fontWeight: "800",
    letterSpacing: 0.6,
    paddingHorizontal: Spacing.two,
    paddingVertical: 2,
    borderRadius: Radius.pill,
    overflow: "hidden",
  },
  bestForYou: {
    backgroundColor: Brand.navy,
    borderLeftWidth: 5,
    borderLeftColor: Brand.red,
    borderRadius: Radius.medium,
    paddingVertical: Spacing.two + Spacing.one,
    paddingHorizontal: Spacing.three,
    gap: Spacing.half,
  },
  bestForYouLabel: {
    color: "rgba(255,255,255,0.7)",
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "800",
    letterSpacing: 1.5,
  },
  bestForYouName: {
    color: "#ffffff",
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "700",
  },
  pressed: {
    opacity: 0.6,
  },
});
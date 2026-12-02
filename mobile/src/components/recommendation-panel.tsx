import { useRouter, type Href } from 'expo-router';
import { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';

import type { Product } from '@/api/products';
import {
  getRecommendations,
  type MatchedOption,
  type Recommendation,
  type RecommendationResult,
} from '@/api/recommendations';
import { useAuth } from '@/auth/AuthContext';
import { compareHref, MAX_COMPARE } from '@/compare/selection';
import { ProductCard } from '@/components/product-card';
import { RankPicker } from '@/components/rank-picker';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Brand, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { criteriaFor, DEFAULT_PREFERENCES, rankedCount, type Preferences } from '@/preferences/criteria';
import { useStore } from '@/store/StoreContext';

// The main action and the For You highlight use MCCS red (see UI_STANDARDS.md)
const ACCENT = Brand.red;

type Props = {
  // The product on screen. Leave out for Advanced Search.
  productId?: number;
  // The product's category, which decides the criteria offered (no comfort for coffee)
  category?: string | null;
  // Advanced Search has no product, so the text is what it searches for
  textRequired?: boolean;
  onOpenProduct: (product: Product, option?: MatchedOption) => void;
  // Called when the questions or results appear, so the page can scroll to them
  onStepChange?: () => void;
  // The color/size shown on the product page, so Compare uses the same one
  current?: MatchedOption;
  // Typing in "What are you looking for?": where that question sits in the
  // panel, so the page can scroll it above the keyboard
  onTextFocus?: (y: number) => void;
};

// Asks the two questions, then shows Best Matches and Recommended for You.
// Used at the bottom of product details, and on its own for Advanced Search.
export function RecommendationPanel({
  productId,
  category,
  textRequired = false,
  onOpenProduct,
  onStepChange,
  current,
  onTextFocus,
}: Props) {
  const theme = useTheme();
  const router = useRouter();
  const { store } = useStore();
  const { user } = useAuth();
  const [ranking, setRanking] = useState<Preferences>(DEFAULT_PREFERENCES);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RecommendationResult | null>(null);
  // Results carry the prices of the store they were fetched under, so switching
  // store makes them stale. Tagging them with the store they belong to means a
  // stale set is never shown, without an effect that clears state.
  const [resultStoreId, setResultStoreId] = useState<number | null>(null);
  const storeId = store?.store_id ?? null;

  // Where "What are you looking for?" sits in the panel
  const textQuestionY = useRef(0);

  const ready = rankedCount(ranking) > 0 && (!textRequired || text.trim() !== '');

  const recommend = async () => {
    if (!ready || loading) return;
    setLoading(true);
    setError(null);
    try {
      const trimmed = text.trim();
      const loaded = await getRecommendations({
        product_id: productId,
        text: trimmed === '' ? undefined : trimmed,
        ranking,
      }, { signedIn: !!user, storeId: store?.store_id });
      setResult(loaded);
      setResultStoreId(storeId);
      onStepChange?.();
    } catch (problem) {
      setError(
        problem instanceof TypeError
          ? 'Could not reach the backend. Is it running?'
          : problem instanceof Error
            ? problem.message
            : 'Could not get recommendations.',
      );
    } finally {
      setLoading(false);
    }
  };

  // Results: the answers stay saved, so "Change answers" brings them back as they were.
  // A set fetched under a different store is stale, so it is treated as absent.
  if (result && resultStoreId === storeId) {
    // Compare: the product on screen, the best matches, then Recommended for You
    // when it isn't already one of them. Product page only (Advanced Search has
    // no product of its own).
    const compared: { id: number; color?: string | null; size?: string | null }[] = [];
    if (productId != null) {
      compared.push({ id: productId, color: current?.color, size: current?.size });
      for (const item of [...result.best_matches, ...(result.for_you ? [result.for_you] : [])]) {
        if (compared.some((c) => c.id === item.product.product_id)) continue;
        if (category && item.product.category && item.product.category !== category) continue;
        compared.push({ id: item.product.product_id, color: item.color, size: item.size });
      }
    }
    const toCompare = compared.slice(0, MAX_COMPARE);

    return (
      <View style={styles.panel}>
        <ThemedView style={styles.headerRow}>
          <ThemedText type="subtitle">Best Matches</ThemedText>
          <Pressable
            onPress={() => {
              setResult(null);
              onStepChange?.();
            }}
            hitSlop={12}
            style={({ pressed }) => pressed && styles.pressed}>
            <ThemedText type="linkPrimary">Change answers</ThemedText>
          </Pressable>
        </ThemedView>

        {result.best_matches.length === 0 ? (
          <ThemedText themeColor="textSecondary">No matches found. Try different answers.</ThemedText>
        ) : (
          result.best_matches.map((item, index) => (
            <ResultCard key={item.product.product_id} item={item} label={`#${index + 1}`} onOpen={onOpenProduct} />
          ))
        )}

        {result.for_you && (
          <View style={styles.forYou}>
            <ThemedText type="subtitle">Recommended for You</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Also based on your saved preferences and likes
            </ThemedText>
            <ResultCard item={result.for_you} onOpen={onOpenProduct} />
          </View>
        )}

        {toCompare.length >= 2 && (
          <Pressable
            onPress={() =>
              router.push(
                compareHref(
                  toCompare.map((c) => c.id),
                  toCompare.map((c) => c.color),
                  toCompare.map((c) => c.size),
                ) as Href,
              )
            }
            accessibilityRole="button"
            style={({ pressed }) => [styles.button, { backgroundColor: Brand.navy }, pressed && styles.pressed]}>
            <ThemedText type="smallBold" style={styles.buttonText}>
              Compare
            </ThemedText>
          </Pressable>
        )}
      </View>
    );
  }

  // Questions
  return (
    <View style={styles.panel}>
      <ThemedView style={styles.question}>
        <ThemedText style={styles.questionTitle}>What matters most right now?</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Tap in order. Pick at least one; the rest count equally.
        </ThemedText>
      </ThemedView>
      <RankPicker value={ranking} onChange={setRanking} compact criteria={criteriaFor(category)} />

      <ThemedView
        style={styles.question}
        onLayout={(event) => (textQuestionY.current = event.nativeEvent.layout.y)}>
        <ThemedText style={styles.questionTitle}>What are you looking for?</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {textRequired ? 'Describe what you need.' : 'Optional, like "for a wedding" or "something waterproof".'}
        </ThemedText>
      </ThemedView>
      <TextInput
        value={text}
        onChangeText={setText}
        onSubmitEditing={recommend}
        onFocus={() => onTextFocus?.(textQuestionY.current)}
        placeholder={textRequired ? 'e.g. warm boots for snow' : 'Optional'}
        placeholderTextColor={theme.textSecondary}
        returnKeyType="search"
        maxLength={200}
        style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
      />

      {error && <ThemedText themeColor="textSecondary">{error}</ThemedText>}

      <Pressable
        onPress={recommend}
        disabled={!ready || loading}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: ACCENT },
          (!ready || loading) && styles.disabled,
          pressed && styles.pressed,
        ]}>
        {loading ? (
          <ActivityIndicator color="#ffffff" />
        ) : (
          <ThemedText type="smallBold" style={styles.buttonText}>
            Recommend
          </ThemedText>
        )}
      </Pressable>
    </View>
  );
}

function ResultCard({
  item,
  label,
  onOpen,
  highlight = false,
}: {
  item: Recommendation;
  label?: string;
  onOpen: (product: Product, option?: MatchedOption) => void;
  highlight?: boolean;
}) {
  return (
    <ProductCard
      product={item.product}
      onPress={() => onOpen(item.product, { color: item.color, size: item.size })}
      event={label}
      meta={item.reasons.join(' · ')}
      style={highlight ? styles.highlight : undefined}
    />
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: Spacing.three,
  },
  question: {
    gap: Spacing.half,
    paddingTop: Spacing.one,
  },
  questionTitle: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: 700,
  },
  headerRow: {
    flexDirection: 'row',
    // Lined up on the text's bottom line: centering a small link next to a big
    // title puts it level with the title's middle, which looks too high
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  input: {
    fontSize: 16,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.three,
  },
  button: {
    alignItems: 'center',
    paddingVertical: Spacing.three,
    borderRadius: Spacing.three,
  },
  buttonText: {
    color: '#ffffff',
  },
  forYou: {
    gap: Spacing.two,
    paddingTop: Spacing.two,
  },
  highlight: {
    borderWidth: 2,
    borderColor: ACCENT,
  },
  pressed: {
    opacity: 0.6,
  },
  disabled: {
    opacity: 0.4,
  },
});
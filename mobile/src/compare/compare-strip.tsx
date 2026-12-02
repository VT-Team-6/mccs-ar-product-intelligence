import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { MAX_COMPARE, compareHref, selectionProblem } from '@/compare/selection';
import { ThemedText } from '@/components/themed-text';
import { Brand, Radius, Spacing } from '@/constants/theme';

// The blue outline on a product picked for comparing
export const PICKED_OUTLINE = { borderWidth: 2, borderColor: '#2F80ED' };

export type ComparePicker = ReturnType<typeof useComparePicker>;

// What a picked card stands for: the product, its category (only one kind can
// be compared) and the color/size to compare it in (the liked or viewed one)
export type ComparePick = {
  productId: number;
  category: string | null | undefined;
  color?: string | null;
  size?: string | null;
};

// Picking products to compare, shared by History and Likes: after tapping
// Compare, tapping a card picks it (blue outline) instead of opening it.
// Cards are picked by a key (the product in History, the like in Likes, where
// one shoe can be listed in two colors); pickOf says what each key stands for.
export function useComparePicker(pickOf: (key: number) => ComparePick | undefined) {
  const router = useRouter();
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const categories = new Set(selectedIds.map((key) => pickOf(key)?.category).filter(Boolean));
  const mixed = categories.size > 1;
  const problem = mixed
    ? 'These products are not in the same category, so they can’t be compared.'
    : selectionProblem(selectedIds.length);

  const toggle = (productId: number) => {
    if (selectedIds.includes(productId)) {
      setSelectedIds((current) => current.filter((id) => id !== productId));
      setMessage(null);
    } else if (selectedIds.length >= MAX_COMPARE) {
      setMessage(`You can compare up to ${MAX_COMPARE} products at a time.`);
    } else {
      setSelectedIds((current) => [...current, productId]);
      setMessage(null);
    }
  };

  const stop = () => {
    setSelecting(false);
    setSelectedIds([]);
    setMessage(null);
  };

  // Starts picking; once 2–4 of one kind are picked, opens the comparison. The
  // picks stay, so coming back lets them swap one out and compare again.
  const press = () => {
    if (!selecting) {
      setSelecting(true);
      setMessage(null);
      return;
    }
    if (problem !== null) {
      setMessage(mixed ? problem : 'Pick at least 2 products to compare.');
      return;
    }
    const picks = selectedIds.map(pickOf).filter((pick): pick is ComparePick => !!pick);
    router.push(
      compareHref(
        picks.map((pick) => pick.productId),
        picks.map((pick) => pick.color),
        picks.map((pick) => pick.size),
      ) as Href,
    );
  };

  return { selecting, selectedIds, message, mixed, problem, toggle, stop, press };
}

// The navy "Compare products" strip: Compare starts picking, then becomes
// "Compare 2 ›"; "Cancel" stops.
export function CompareStrip({ picker }: { picker: ComparePicker }) {
  const { selecting, selectedIds, message, mixed, problem, stop, press } = picker;
  return (
    <>
      <View style={styles.strip}>
        <View style={styles.row}>
          <View style={styles.text}>
            <ThemedText type="smallBold" style={styles.onNavy}>
              Compare products
            </ThemedText>
            {!selecting ? (
              <ThemedText type="small" style={styles.onNavyMuted}>
                See 2–4 products side by side
              </ThemedText>
            ) : (
              <View style={styles.pickingLine}>
                <ThemedText type="small" style={styles.onNavyMuted}>
                  {selectedIds.length >= 2 ? `${selectedIds.length} selected` : 'Tap 2–4 products'}
                </ThemedText>
                <ThemedText type="small" style={styles.onNavyMuted}>
                  ·
                </ThemedText>
                <Pressable onPress={stop} accessibilityRole="button" accessibilityLabel="Stop comparing" hitSlop={10}>
                  <ThemedText type="smallBold" style={styles.cancel}>
                    Cancel
                  </ThemedText>
                </Pressable>
              </View>
            )}
          </View>

          <Pressable
            onPress={press}
            accessibilityRole="button"
            accessibilityState={{ disabled: selecting && problem !== null }}
            style={({ pressed }) => [
              styles.button,
              // Grayed out while picking until it can compare (a tap says why)
              selecting && problem !== null && styles.buttonDisabled,
              pressed && styles.pressed,
            ]}>
            <ThemedText style={styles.buttonText}>
              {selecting && selectedIds.length >= 2 ? `Compare ${selectedIds.length} ›` : 'Compare'}
            </ThemedText>
          </Pressable>
        </View>

        {/* Mixed categories (e.g. coffee and shoes) can't be compared */}
        {mixed && (
          <ThemedText type="small" style={styles.warning}>
            {problem}
          </ThemedText>
        )}
      </View>

      {message && (
        <ThemedText type="small" themeColor="textSecondary">
          {message}
        </ThemedText>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  strip: {
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
    borderRadius: Radius.medium,
    backgroundColor: Brand.navy,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  text: {
    flex: 1,
    gap: Spacing.half,
  },
  onNavy: {
    color: '#ffffff',
  },
  onNavyMuted: {
    color: 'rgba(255,255,255,0.7)',
  },
  // Light reds that read clearly on the navy strip
  warning: {
    color: '#FF8A8A',
  },
  cancel: {
    color: '#FF6B6B',
  },
  pickingLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  button: {
    backgroundColor: Brand.red,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.small,
  },
  buttonDisabled: {
    opacity: 0.4,
  },
  buttonText: {
    color: '#ffffff',
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.6,
  },
});

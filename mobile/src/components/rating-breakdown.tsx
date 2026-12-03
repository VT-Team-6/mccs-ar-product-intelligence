import { useId } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { ClipPath, Defs, Path, Rect } from 'react-native-svg';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';

// A star filled from the left by `fill` (0–1), for averages like 4.6
function PartialStar({ fill, size = 22 }: { fill: number; size?: number }) {
  const clipId = useId();
  const percentage = Math.max(0, Math.min(1, fill));
  const path = 'M12 2.2 15.1 8.4 22 9.4 17 14.3 18.2 21.2 12 18 5.8 21.2 7 14.3 2 9.4 8.9 8.4Z';
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Defs>
        <ClipPath id={clipId}>
          <Rect x="0" y="0" width={percentage * 24} height={24} />
        </ClipPath>
      </Defs>
      <Path d={path} fill="#E5E5E5" />
      <Path d={path} fill="#D9A441" clipPath={`url(#${clipId})`} />
    </Svg>
  );
}

// The average rating with stars, and a bar for each star level (5 to 1).
// Used by the AI Product Analysis panel and Ask Chesty's rating answers.
// distribution is reviews per star: { "5": 120, "4": 30, ... }
export function RatingBreakdown({
  average,
  total,
  distribution,
  compact = false,
}: {
  average: number | null;
  total: number;
  distribution: Record<string, number>;
  // Smaller number and stars, for inside a chat bubble
  compact?: boolean;
}) {
  const rated = Object.values(distribution).reduce((sum, count) => sum + count, 0);
  return (
    <View style={styles.section}>
      <View style={styles.ratingHeader}>
        <ThemedText style={[styles.averageRating, compact && styles.compactAverage]}>
          {average?.toFixed(1) ?? 'N/A'}
        </ThemedText>
        <View style={styles.ratingInfo}>
          <View style={styles.stars}>
            {[0, 1, 2, 3, 4].map((index) => (
              <PartialStar key={index} fill={(average ?? 0) - index} size={compact ? 18 : 22} />
            ))}
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            {`Based on ${total} customer review${total === 1 ? '' : 's'}`}
          </ThemedText>
        </View>
      </View>

      {[5, 4, 3, 2, 1].map((star) => {
        const count = distribution[String(star)] ?? 0;
        const percentage = rated > 0 ? Math.round((count / rated) * 100) : 0;
        return (
          <View key={star} style={styles.ratingRow}>
            <ThemedText style={styles.starNumber}>{star}</ThemedText>
            <ThemedText style={styles.smallStar}>★</ThemedText>
            <View style={styles.barBackground}>
              <View style={[styles.barFill, { width: `${percentage}%` }]} />
            </View>
            <ThemedText style={styles.percentage}>{percentage}%</ThemedText>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  ratingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    marginBottom: Spacing.two,
  },
  averageRating: {
    fontSize: 35,
    // Without its own line height it kept the regular text's (24), which
    // cut off the top and bottom of the big number
    lineHeight: 42,
    fontWeight: '700',
  },
  compactAverage: {
    fontSize: 28,
    lineHeight: 34,
  },
  ratingInfo: {
    gap: 3,
    flex: 1,
  },
  stars: {
    flexDirection: 'row',
    gap: 3,
  },
  ratingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  starNumber: {
    width: 12,
    fontSize: 12,
  },
  smallStar: {
    fontSize: 12,
    color: '#999999',
  },
  barBackground: {
    flex: 1,
    height: 8,
    backgroundColor: '#E5E5E5',
    borderRadius: 8,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    backgroundColor: '#D9A441',
    borderRadius: 8,
  },
  percentage: {
    width: 38,
    textAlign: 'right',
    fontSize: 12,
  },
});

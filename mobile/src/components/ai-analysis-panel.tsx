import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { getProductAnalysis, type ProductAnalysis } from '@/api/analysis';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { RatingBreakdown } from '@/components/rating-breakdown';
import { Spacing } from '@/constants/theme';

type Props = {
  productId: number;
};

export function AIAnalysisPanel({ productId }: Props) {
  const [analysis, setAnalysis] = useState<ProductAnalysis | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    let cancelled = false;

    setLoading(true);
    setError(null);
    setAnalysis(null);

    getProductAnalysis(productId)
      .then((result) => {
        if (!cancelled) setAnalysis(result);
      })
      .catch((problem: unknown) => {
        if (!cancelled) {
          setError(
            problem instanceof Error
              ? problem.message
              : 'Could not load AI analysis.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [productId, retryCount]);

  const totalReviews = analysis?.total_review_count ?? analysis?.review_count ?? 0;
  const analyzedReviews = analysis?.review_count ?? 0;
  const distribution = analysis?.rating_distribution ?? {};

  return (
    <ThemedView type="backgroundElement" style={styles.container}>
      <View style={styles.header}>
        <ThemedText type="subtitle">AI Product Analysis</ThemedText>
      </View>

      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator />
          <ThemedText themeColor="textSecondary">
            Analyzing customer reviews...
          </ThemedText>
        </View>
      ) : error ? (
        <View style={styles.section}>
          <ThemedText themeColor="textSecondary">
            {error}
          </ThemedText>
          <Pressable
            onPress={() => setRetryCount((count) => count + 1)}
            accessibilityRole="button"
          >
            <ThemedText type="linkPrimary">Try again</ThemedText>
          </Pressable>
        </View>
      ) : !analysis || !totalReviews ? (
        <ThemedText themeColor="textSecondary">
          {analysis?.message ?? 'No customer reviews are available for analysis.'}
        </ThemedText>
      ) : (
        <View style={styles.content}>

          {/* Rating Overview */}
          <View style={styles.section}>
            <RatingBreakdown
              average={analysis.average_rating}
              total={totalReviews}
              distribution={distribution}
            />

            <ThemedText
              type="small"
              themeColor="textSecondary"
            >
              {analyzedReviews} reviews analyzed
            </ThemedText>
          </View>

          <View style={styles.divider} />

          <View style={styles.section}>
            <ThemedText type="smallBold">Overall Summary</ThemedText>
            <ThemedText>
              {analysis.summary || 'Not enough information to generate a summary.'}
            </ThemedText>
          </View>

          <View style={styles.section}>
            <ThemedText type="smallBold">Pros</ThemedText>
            {analysis.pros.length > 0 ? (
              analysis.pros.map((pro, index) => (
                <ThemedText key={`pro-${index}`}>
                  {'✓  '}{pro}
                </ThemedText>
              ))
            ) : (
              <ThemedText themeColor="textSecondary">
                No clear positive themes identified.
              </ThemedText>
            )}
          </View>

          <View style={styles.section}>
            <ThemedText type="smallBold">Cons</ThemedText>
            {analysis.cons.length > 0 ? (
              analysis.cons.map((con, index) => (
                <ThemedText key={`con-${index}`}>
                  {'•  '}{con}
                </ThemedText>
              ))
            ) : (
              <ThemedText themeColor="textSecondary">
                No clear negative themes identified.
              </ThemedText>
            )}
          </View>

          <View style={styles.divider} />

          <View style={styles.footer}>
            <View style={styles.footerRow}>
              <ThemedText style={styles.footerIcon}>▤</ThemedText>
              <ThemedText
                type="small"
                themeColor="textSecondary"
                style={styles.footerText}
              >
                These insights are based on available customer
                reviews{analysis.sources.length > 0
                  ? ` from ${analysis.sources.join(', ')}`
                  : ''}.
              </ThemedText>
            </View>

            <View style={styles.footerRow}>
              <ThemedText style={styles.footerIcon}>ⓘ</ThemedText>
              <ThemedText
                type="small"
                themeColor="textSecondary"
                style={styles.footerText}
              >
                AI-generated analysis. Summaries may contain
                inaccuracies. Refer to original reviews for details.
              </ThemedText>
            </View>
          </View>
        </View>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  content: {
    gap: Spacing.three,
  },
  loading: {
    alignItems: 'center',
    paddingVertical: Spacing.four,
    gap: Spacing.two,
  },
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
    fontWeight: '700',
  },
  ratingInfo: {
    gap: 3,
    flex: 1,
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
  divider: {
    height: 1,
    backgroundColor: '#D9D9D9',
    marginVertical: Spacing.one,
  },
  prosCard: {
    backgroundColor: '#EDF7F0',
    borderColor: '#C8E5D0',
    borderWidth: 1,
    borderRadius: 12,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  consCard: {
    backgroundColor: '#FBEFEE',
    borderColor: '#F0D2CE',
    borderWidth: 1,
    borderRadius: 12,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginBottom: Spacing.one,
  },
  proIcon: {
    fontSize: 17,
  },
  conIcon: {
    fontSize: 17,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  bulletText: {
    flex: 1,
    color: '#303030',
  },
  proCheck: {
    fontSize: 18,
    fontWeight: '700',
    color: '#27864D',
    width: 20,
  },
  conMinus: {
    fontSize: 20,
    fontWeight: '700',
    color: '#C34D45',
    width: 20,
  },
  footer: {
    gap: Spacing.three,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  footerIcon: {
    fontSize: 16,
    color: '#777777',
    width: 20,
  },
  footerText: {
    flex: 1,
    lineHeight: 18,
  },
});


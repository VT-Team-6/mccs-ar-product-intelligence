import { Image } from "expo-image";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";

import { useAuth } from "@/auth/AuthContext";
import {
  canEditProduct,
  deleteProduct,
  fitLabel,
  getProduct,
  productImageUrl,
  type Product,
} from "@/api/products";
import {
  generateProductAnalysis,
  getReviewSources,
  importProductReviews,
  type SavedReviewSource,
} from "@/api/reviews";
import { ReviewSourceSelector } from "@/components/review-source-selector";
import { QrCodeModal } from "@/components/qr-code-modal";
import { SendToStoresModal } from "@/components/send-to-stores-modal";
import { ThemedText } from "@/components/themed-text";
import { ThemedView } from "@/components/themed-view";
import { useTheme } from "@/hooks/use-theme";
import { ScreenHeader } from "@/components/ui/screen-header";
import { MaxContentWidth, Spacing } from "@/constants/theme";
import { optionsFor } from "@/constants/variants";
import { confirmAction } from "@/utils/confirm";

export default function ProductScreen() {
  // The [id] in this file's name: /admin/2 gives id = "2"
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { profile, hasPermission } = useAuth();

  const [product, setProduct] = useState<Product | null>(null);
  const [qrVisible, setQrVisible] = useState(false);
  const [sendVisible, setSendVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reviewSources, setReviewSources] = useState<
    SavedReviewSource[] | null
  >(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);
  const [sourceSelectorVisible, setSourceSelectorVisible] = useState(false);
  const [refreshingReviews, setRefreshingReviews] = useState(false);
  const [generatingAnalysis, setGeneratingAnalysis] = useState(false);

  // Loads this product from the backend every time the page comes into view,
  // so it shows the new values after an edit
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      setError(null);
      getProduct(Number(id))
        .then((loaded) => {
          if (!cancelled) setProduct(loaded);
        })
        .catch((problem: Error) => {
          if (!cancelled) setError(problem.message);
        });
      return () => {
        cancelled = true;
      };
    }, [id]),
  );

  // The app admin can change any product; a store admin only their store's.
  // Deleting removes it from every store, so only the app admin can.
  const canEdit = product !== null && canEditProduct(profile, product);
  const canDelete = hasPermission("manage_products");
  const canManageReviews = hasPermission("aggregate_reviews");

  // Load selected review listings when this product page comes into view.
  useFocusEffect(
    useCallback(() => {
      if (!canManageReviews) return;
      let cancelled = false;
      setReviewError(null);
      getReviewSources(Number(id))
        .then((sources) => {
          if (!cancelled) setReviewSources(sources);
        })
        .catch((problem: Error) => {
          if (!cancelled) setReviewError(problem.message);
        });
      return () => {
        cancelled = true;
      };
    }, [id, canManageReviews]),
  );

  async function reloadReviewSources() {
    if (!product) return;
    try {
      setReviewSources(await getReviewSources(product.product_id));
      setReviewError(null);
    } catch (problem) {
      setReviewError(
        problem instanceof Error
          ? problem.message
          : "Could not load review sources.",
      );
    }
  }

  async function refreshReviews() {
    if (!product || refreshingReviews) return;
    setRefreshingReviews(true);
    setReviewError(null);
    setReviewMessage(null);
    try {
      const result = await importProductReviews(product.product_id);
      setReviewMessage(
        `Imported ${result.imported_reviews} reviews from ${result.source_count} listing(s).`,
      );
      await reloadReviewSources();
    } catch (problem) {
      setReviewError(
        problem instanceof Error
          ? problem.message
          : "Could not refresh reviews.",
      );
    } finally {
      setRefreshingReviews(false);
    }
  }

  async function handleGenerateAnalysis() {
    if (!product || generatingAnalysis || refreshingReviews) return;

    const confirmed = await confirmAction(
      "Generate AI Analysis?",
      "This will use VT ARC to regenerate the product's AI summary, pros, and cons from its current reviews.",
      "Generate",
    );

    if (!confirmed) return;

    setGeneratingAnalysis(true);
    setReviewError(null);
    setReviewMessage(null);

    try {
      await generateProductAnalysis(product.product_id);

      setReviewMessage(
        "AI Product Analysis generated and saved successfully.",
      );
    } catch (problem) {
      setReviewError(
        problem instanceof Error
          ? problem.message
          : "Could not generate AI Analysis.",
      );
    } finally {
      setGeneratingAnalysis(false);
    }
  }

  // Goes back to the list. If there's nothing to go back to, opens the list directly.
  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace("/admin/products");

  // Asks for confirmation, deletes the product, then returns to the list
  async function handleDelete() {
    if (!product) return;
    const confirmed = await confirmAction(
      `Delete ${product.name}?`,
      "This can't be undone.",
      "Delete",
    );
    if (!confirmed) return;

    setDeleting(true);
    setError(null);
    try {
      await deleteProduct(product.product_id);
      goBack();
    } catch {
      setError("Could not delete the product. Try again.");
      setDeleting(false);
    }
  }

  const imageUrl = product ? productImageUrl(product) : null;

  return (
    <ThemedView style={styles.container}>
      {/* The product's name is shown below, so the header stays short */}
      <ScreenHeader title="Product details" eyebrow="Manage Products" fallback="/admin/products" />
      <View style={styles.safeArea}>

        {error && <ThemedText themeColor="textSecondary">{error}</ThemedText>}
        {!product && !error && <ActivityIndicator />}

        {product && (
          <ScrollView style={styles.edgeToEdge} contentContainerStyle={[styles.content, styles.edgePadding]}>
            {imageUrl ? (
              <Image
                source={{ uri: imageUrl }}
                style={[styles.image, styles.whiteBackground]}
                contentFit="contain"
              />
            ) : (
              <ThemedView type="backgroundSelected" style={styles.image} />
            )}

            <ThemedView style={styles.section}>
              <ThemedText type="subtitle" style={styles.name}>
                {product.name}
              </ThemedText>
              <ThemedText themeColor="textSecondary">
                {/* e.g. "Nike · Sneaker · Men's" */}
                {[product.brand, product.product_type, fitLabel(product.fit)]
                  .filter(Boolean)
                  .join(" · ")}
              </ThemedText>
            </ThemedView>

            <ThemedView type="backgroundElement" style={styles.facts}>
              {/* Not "No price": the price isn't missing, it belongs to each
                  store's inventory row. */}
              <Fact label="Price" value="Price set per store" />
              <Fact
                label="Rating"
                value={
                  product.rating === null
                    ? "No rating"
                    : product.rating.toFixed(1)
                }
              />
              <Fact label="Product ID" value={String(product.product_id)} />
            </ThemedView>

            {product.description && (
              <ThemedText>{product.description}</ThemedText>
            )}

            {canManageReviews && (
            <ThemedView type="backgroundElement" style={styles.reviewSection}>
              <ThemedText type="smallBold">Review sources</ThemedText>
              {reviewSources === null && !reviewError ? (
                <ActivityIndicator />
              ) : (
                <ThemedText type="small" themeColor="textSecondary">
                  {reviewSources === null
                    ? "Review sources unavailable"
                    : reviewSources.length === 0
                      ? "No verified review listings yet."
                      : `${reviewSources.length} approved listing(s)`}
                </ThemedText>
              )}
              {reviewError && (
                <ThemedText type="small" themeColor="danger" style={styles.reviewError}>
                  {reviewError}
                </ThemedText>
              )}
              {reviewMessage && (
                <ThemedText type="small">{reviewMessage}</ThemedText>
              )}
              <ThemedView style={styles.reviewActions}>
                <ActionButton
                  label={
                    reviewSources?.length ? "Change sources" : "Choose sources"
                  }
                  onPress={() => {
                    setReviewMessage(null);
                    setSourceSelectorVisible(true);
                  }}
                  disabled={generatingAnalysis || refreshingReviews}
                  onCard
                />
                {!!reviewSources?.length && (
                  <ActionButton
                    label={
                      refreshingReviews ? "Refreshing…" : "Refresh reviews"
                    }
                    onPress={refreshReviews}
                    disabled={refreshingReviews || generatingAnalysis}
                    onCard
                  />
                )}
              </ThemedView>

              <ThemedView style={styles.reviewActions}>
                <ActionButton
                  label={
                    generatingAnalysis
                      ? "Generating…"
                      : "Generate AI Analysis"
                  }
                  onPress={handleGenerateAnalysis}
                  disabled={generatingAnalysis || refreshingReviews}
                  onCard
                />
              </ThemedView>

              {generatingAnalysis && (
                <ActivityIndicator />
              )}
            </ThemedView>
            )}

            <ThemedView style={styles.actions}>
              {/* The store that added it edits them for every store; another store's
                  managers can add their own (the screen says which) */}
              {(canEdit || hasPermission("manage_inventory")) && optionsFor(product.category).length > 0 && (
                <ActionButton
                  label="Colors & Sizes"
                  onPress={() =>
                    router.push({
                      pathname: "/admin/products/options/[id]",
                      params: { id: String(product.product_id) },
                    })
                  }
                />
              )}
              {canEdit && (
                <ActionButton
                  label="Manage images"
                  onPress={() =>
                    router.push({
                      pathname: "/admin/product-images/[id]",
                      params: { id: String(product.product_id) },
                    })
                  }
                />
              )}
              {canEdit && (
                <ActionButton
                  label="Edit"
                  onPress={() =>
                    router.push({
                      pathname: "/admin/products/edit/[id]",
                      params: { id: String(product.product_id) },
                    })
                  }
                />
              )}
              <ActionButton
                label="QR & Barcode"
                onPress={() => setQrVisible(true)}
              />
              <ActionButton
                label="Send to stores"
                onPress={() => setSendVisible(true)}
              />
              {canDelete && (
                <ActionButton
                  label={deleting ? "Deleting…" : "Delete"}
                  onPress={handleDelete}
                  disabled={deleting}
                  destructive
                />
              )}
            </ThemedView>
          </ScrollView>
        )}
      </View>

      {product && (
        <QrCodeModal
          product={product}
          visible={qrVisible}
          onClose={() => setQrVisible(false)}
          canEdit={canEdit}
        />
      )}
      {product && (
        <SendToStoresModal
          product={product}
          visible={sendVisible}
          onClose={() => setSendVisible(false)}
        />
      )}
      {product && canManageReviews && (
        <ReviewSourceSelector
          visible={sourceSelectorVisible}
          productId={product.product_id}
          productName={product.name}
          onClose={() => {
            setSourceSelectorVisible(false);
            void reloadReviewSources();
          }}
        />
      )}
    </ThemedView>
  );
}

function ActionButton({
  label,
  onPress,
  disabled = false,
  destructive = false,
  onCard = false,
}: {
  label: string;
  onPress?: () => void;
  disabled?: boolean;
  destructive?: boolean;
  // For buttons inside a grey card, where the usual grey fill blends in: one
  // shade lighter than the card, so they read as buttons without standing out
  onCard?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.action,
        (pressed || disabled) && styles.pressed,
      ]}
    >
      <ThemedView
        type="backgroundElement"
        style={[
          styles.actionView,
          onCard && { backgroundColor: theme.backgroundSelected },
        ]}
      >
        <ThemedText
          type="smallBold"
          themeColor={destructive ? "danger" : undefined}
        >
          {label}
        </ThemedText>
      </ThemedView>
    </Pressable>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <ThemedView type="backgroundElement" style={styles.fact}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText type="smallBold">{value}</ThemedText>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
    width: "100%",
    alignSelf: "center",
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    // No tab bar underneath: admin is pushed over the tabs
    paddingBottom: Spacing.three,
    gap: Spacing.two,
    maxWidth: MaxContentWidth,
  },
  pressed: {
    opacity: 0.4,
  },
  reviewSection: {
    padding: Spacing.three,
    borderRadius: Spacing.three,
    gap: Spacing.two,
  },
  reviewActions: {
    flexDirection: "row",
    gap: Spacing.two,
    // Not the page background: it showed in the rounded buttons' corners
    backgroundColor: "transparent",
  },
  reviewError: {
  },
  // The row of buttons under the description. It scrolls with the rest of the page.
  // Wraps to two rows when there are more buttons than fit
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: Spacing.two,
  },
  action: {
    flexGrow: 1,
    flexBasis: "40%",
  },
  actionView: {
    alignItems: "center",
    paddingVertical: Spacing.two + Spacing.half,
    borderRadius: Spacing.three,
  },
  // Red text for buttons that remove something
  content: {
    gap: Spacing.three,
    paddingBottom: Spacing.four,
  },
  // The list reaches the screen edges so the scroll bar sits at the edge,
  // while its content keeps the page's side margins
  edgeToEdge: {
    marginHorizontal: -Spacing.four,
  },
  edgePadding: {
    paddingHorizontal: Spacing.four,
  },
  image: {
    width: "100%",
    borderRadius: Spacing.three,
    // On a phone the image keeps its shape. In a browser the window is much wider,
    // so the image gets a fixed height there to leave room for the details below.
    ...Platform.select({
      web: { height: 300 },
      default: { aspectRatio: 1.4 },
    }),
  },
  // Product photos have see-through backgrounds, so they sit on white in both light and dark mode
  whiteBackground: {
    backgroundColor: "#ffffff",
  },
  section: {
    gap: Spacing.one,
  },
  name: {
    fontSize: 26,
    lineHeight: 32,
  },
  facts: {
    flexDirection: "row",
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  fact: {
    flex: 1,
    gap: Spacing.half,
  },
});

import { useAuth } from '@/auth/AuthContext';
import { SignInRequired } from '@/components/authentication/SignInRequired';

import { CameraView, useCameraPermissions } from 'expo-camera';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import {
  SafeAreaView,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import { publicFetch, withStore } from '@/api/client';
import {
  addShoppingListItem,
  checkOffScanned,
  getShoppingList,
  listShoppingLists,
  setShoppingListItemCompleted,
  type ShoppingList,
  type ShoppingListItem,
} from '@/api/shopping-lists';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { AppButton } from '@/components/ui/app-button';
import { SectionLabel } from '@/components/ui/section-label';
import {
  BottomTabInset,
  Brand,
  MaxContentWidth,
  Radius,
  Spacing,
} from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useStore } from '@/store/StoreContext';
import { VariantLines } from '@/components/variant-lines';
import { makeMissCounter, SCAN_TYPES } from '@/utils/scanned-product';

// What the last scan did, shown as a banner above the list
type ScanNotice = {
  tone: 'success' | 'info' | 'problem';
  text: string;
  // Set when the scanned product isn't on the list, so it can be added
  addProduct?: { id: number; name: string };
};

// The scan message's color for each tone, from the theme so it stays readable in dark mode
const NOTICE_TONE = {
  success: 'success',
  info: 'link',
  problem: 'danger',
} as const;

// In-store shopping mode: the active list, with a scanner. Scanning a product
// that is on the list checks it off right here, without leaving the list.
export default function InStoreShoppingScreen() {
  const { user } = useAuth();
  return user ? <InStoreShoppingContent /> : <SignInRequired message="Sign in to use your shopping list in store." />;
}

function InStoreShoppingContent() {
  const router = useRouter();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { store } = useStore();

  const [list, setList] = useState<ShoppingList | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Scanner state
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState<ScanNotice | null>(null);
  // The camera reports the same code many times a second. This stops a
  // second scan from starting while the first one is still being handled.
  const handlingScan = useRef(false);
  // Quiet about passing misreads (see makeMissCounter)
  const keepsMissing = useRef(makeMissCounter());

  const loadActiveList = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const lists = await listShoppingLists();
      const activeList = lists.find((item) => item.is_active);

      if (!activeList) {
        setList(null);
        return;
      }

      const details = await getShoppingList(
        activeList.shopping_list_id,
      );

      setList(details);
    } catch (problem) {
      setError(
        problem instanceof Error
          ? problem.message
          : 'Could not load your shopping list.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  // Reload whenever this screen comes into focus.
  useFocusEffect(
    useCallback(() => {
      void loadActiveList();
    }, [loadActiveList]),
  );

  // Manual check-off is shared with the normal shopping-list screen.
  const toggleCompleted = async (item: ShoppingListItem) => {
    if (!list || busy) return;

    setBusy(true);
    setError(null);

    try {
      const updated = await setShoppingListItemCompleted(
        list.shopping_list_id,
        item.shopping_list_item_id,
        !item.is_completed,
      );

      setList(updated);
    } catch (problem) {
      setError(
        problem instanceof Error
          ? problem.message
          : 'Could not update the item.',
      );
    } finally {
      setBusy(false);
    }
  };

  const startScanning = async () => {
    setNotice(null);
    if (!permission?.granted) {
      const answer = await requestPermission();
      if (!answer.granted) {
        setNotice({
          tone: 'problem',
          text: 'Camera access is off. Allow it to scan, or check items off by tapping them.',
        });
        return;
      }
    }
    handlingScan.current = false;
    setScanning(true);
  };

  // A QR code or barcode was read: find the product, then check it off the
  // active list. A passing misread (a barcode caught at an angle) stays quiet
  // and the camera keeps scanning; only a code read again and again gets a
  // message (see makeMissCounter).
  const handleScanned = async ({ data }: { data: string }) => {
    if (handlingScan.current) return;
    handlingScan.current = true;

    try {
      // The same lookup the Home scanner uses
      const response = await publicFetch(
        withStore(`/api/scan?code=${encodeURIComponent(data)}`, store?.store_id),
      );
      const product = await response.json();
      if (!response.ok) {
        if (keepsMissing.current(data)) {
          setScanning(false);
          setNotice({
            tone: 'problem',
            text: product.detail ?? 'That code is not an MCCS product.',
          });
        }
        return;
      }

      setScanning(false);
      setBusy(true);
      const result = await checkOffScanned(product.product_id);
      if (result.list) setList(result.list);
      setNotice(scanNotice(result.status, product.product_id, product.name));
    } catch {
      setScanning(false);
      setNotice({
        tone: 'problem',
        text: 'Could not reach the server. Try again, or tap the item to check it off.',
      });
    } finally {
      setBusy(false);
      // A short pause after a quiet miss, so the camera isn't flooded with lookups
      setTimeout(() => {
        handlingScan.current = false;
      }, 250);
    }
  };

  // A scanned product that wasn't on the list: add it, and since it's already
  // in the shopper's hand, check it off straight away.
  const addScanned = async (productId: number, productName: string) => {
    if (!list || busy) return;
    setBusy(true);
    try {
      const added = await addShoppingListItem(list.shopping_list_id, productId);
      // The row just added: this product with no color or size picked
      const row = added.items.find((i) => i.product_id === productId && !i.variant_id && !i.variant_color);
      const updated = row
        ? await setShoppingListItemCompleted(list.shopping_list_id, row.shopping_list_item_id, true)
        : added;
      setList(updated);
      setNotice({ tone: 'success', text: `✓ Added ${productName} and checked it off` });
    } catch (problem) {
      setNotice({
        tone: 'problem',
        text: problem instanceof Error ? problem.message : 'Could not add it to the list.',
      });
    } finally {
      setBusy(false);
    }
  };

  const remaining =
    list?.items.filter((item) => !item.is_completed) ?? [];

  const completed =
    list?.items.filter((item) => item.is_completed) ?? [];

  const total = list?.total_items ?? 0;
  const completedCount = list?.completed_items ?? 0;

  const progress = total > 0
    ? completedCount / total
    : 0;

  const renderItem = (item: ShoppingListItem) => (
    <Pressable
      key={item.shopping_list_item_id}
      disabled={busy}
      onPress={() => void toggleCompleted(item)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: item.is_completed }}
      accessibilityLabel={`${item.is_completed ? 'Uncheck' : 'Complete'} ${item.name}`}
      style={({ pressed }) => [
        styles.item,
        { backgroundColor: theme.card, borderColor: theme.border },
        pressed && styles.pressed,
      ]}
    >
      <View
        style={[
          styles.checkbox,
          {
            borderColor: item.is_completed
              ? Brand.success
              : theme.textSecondary,
            backgroundColor: item.is_completed
              ? Brand.success
              : 'transparent',
          },
        ]}
      >
        {item.is_completed && (
          <ThemedText style={styles.checkmark}>✓</ThemedText>
        )}
      </View>

      <View style={styles.itemInformation}>
        <ThemedText
          type="smallBold"
          style={
            item.is_completed
              ? styles.completedText
              : undefined
          }
        >
          {/* "2 × Nike Air Force 1 Low" when more than one */}
          {(item.quantity ?? 1) > 1 ? `${item.quantity} × ${item.name}` : item.name}
        </ThemedText>

        <ThemedText
          type="small"
          themeColor="textSecondary"
        >
          {[item.brand ?? item.product_type].filter(Boolean).join(' · ')}
        </ThemedText>
        <VariantLines color={item.variant_color} size={item.variant_size} />
      </View>
    </Pressable>
  );

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView
        edges={['left', 'right']}
        style={styles.safeArea}
      >
        <ScrollView
          contentContainerStyle={[
            styles.content,
            {
              paddingBottom:
                insets.bottom + BottomTabInset + Spacing.four,
            },
          ]}
        >
          {loading && !list && <ActivityIndicator />}

          {error && (
            <ThemedView
              type="card"
              style={[styles.message, { borderColor: theme.border }]}
            >
              <ThemedText>{error}</ThemedText>
              <Pressable onPress={() => void loadActiveList()}>
                <ThemedText type="linkPrimary">
                  Try again
                </ThemedText>
              </Pressable>
            </ThemedView>
          )}

          {!loading && !list && !error && (
            <ThemedView style={styles.message}>
              <ThemedText type="smallBold">
                No active shopping list
              </ThemedText>
              <ThemedText themeColor="textSecondary">
                Create or select a list from Shopping List
                before entering shopping mode.
              </ThemedText>
            </ThemedView>
          )}

          {list && (
            <>
              {/* Progress card */}
              <ThemedView
                type="card"
                style={[styles.progressCard, { borderColor: theme.border }]}
              >
                <SectionLabel label={`${list.name} · Active list`} />
                <ThemedText type="subtitle">
                  {remaining.length === 0 && total > 0
                    ? 'All done!'
                    : `${remaining.length} ${remaining.length === 1 ? 'item' : 'items'} left`}
                </ThemedText>

                <View
                  style={[
                    styles.progressTrack,
                    { backgroundColor: theme.backgroundElement },
                  ]}
                >
                  <View
                    style={[
                      styles.progressFill,
                      { width: `${progress * 100}%` },
                    ]}
                  />
                </View>

                <ThemedText
                  type="small"
                  themeColor="textSecondary"
                >
                  {completedCount} of {total} checked off · Scan items as you pick them up, or tap to check them off.
                </ThemedText>
              </ThemedView>

              {/* Scanner */}
              {scanning ? (
                <View style={styles.cameraBox}>
                  <CameraView
                    style={styles.camera}
                    facing="back"
                    barcodeScannerSettings={{ barcodeTypes: [...SCAN_TYPES] }}
                    onBarcodeScanned={handleScanned}
                  />
                  <ThemedText type="small" themeColor="textSecondary" style={styles.cameraHint}>
                    Point the camera at the product's QR tag or barcode.
                  </ThemedText>
                  <AppButton
                    label="Cancel"
                    variant="danger"
                    onPress={() => setScanning(false)}
                  />
                </View>
              ) : (
                <AppButton
                  label="Scan Product"
                  variant="go"
                  onPress={() => void startScanning()}
                  loading={busy}
                />
              )}

              {permission && !permission.granted && !permission.canAskAgain && Platform.OS !== 'web' && (
                <Pressable onPress={() => void Linking.openSettings()}>
                  <ThemedText type="linkPrimary">Open settings to allow the camera</ThemedText>
                </Pressable>
              )}

              {/* What the last scan did */}
              {notice && (
                <View
                  style={[
                    styles.notice,
                    // borderColor first, so the colored left edge wins over it
                    { borderColor: theme.border },
                    { borderLeftColor: theme[NOTICE_TONE[notice.tone]], backgroundColor: theme.card },
                  ]}
                  accessibilityLiveRegion="polite"
                >
                  <ThemedText type="smallBold" style={{ color: theme[NOTICE_TONE[notice.tone]] }}>
                    {notice.text}
                  </ThemedText>
                  {notice.addProduct && (
                    <Pressable
                      onPress={() =>
                        notice.addProduct &&
                        void addScanned(notice.addProduct.id, notice.addProduct.name)
                      }
                      disabled={busy}
                      accessibilityRole="button"
                      hitSlop={8}>
                      <ThemedText type="linkPrimary">＋ Add it to this list</ThemedText>
                    </Pressable>
                  )}
                </View>
              )}

              {/* Remaining products */}
              <View style={styles.section}>
                <SectionLabel label="Still needed" />

                {remaining.length > 0 ? (
                  remaining.map(renderItem)
                ) : (
                  <ThemedText themeColor="textSecondary">
                    {total > 0
                      ? 'All items completed!'
                      : 'No items in this shopping list yet.'}
                  </ThemedText>
                )}
              </View>

              {/* Completed products */}
              <View style={styles.section}>
                <SectionLabel label={`Checked off (${completed.length})`} />

                {completed.length > 0 ? (
                  completed.map(renderItem)
                ) : (
                  <ThemedText themeColor="textSecondary">
                    No completed items yet.
                  </ThemedText>
                )}
              </View>
            </>
          )}

          {/* Leave mode without resetting completion statuses. */}
          <AppButton
            label="Exit Shopping Mode"
            variant="danger"
            onPress={() => router.replace('/products/shopping-list')}
          />
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

// The banner text for each scan result
function scanNotice(status: string, productId: number, productName: string): ScanNotice {
  switch (status) {
    case 'checked_off':
      return { tone: 'success', text: `✓ Checked off ${productName}` };
    case 'already_checked':
      return { tone: 'info', text: `${productName} is already checked off.` };
    case 'not_on_list':
      return {
        tone: 'info',
        text: `${productName} isn't on this list.`,
        addProduct: { id: productId, name: productName },
      };
    default:
      return { tone: 'problem', text: 'You have no active list. Pick one from Shopping List.' };
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
  },
  safeArea: {
    flex: 1,
    width: '100%',
    maxWidth: MaxContentWidth,
  },
  content: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    gap: Spacing.three,
  },
  progressCard: {
    padding: Spacing.three,
    borderRadius: Radius.medium,
    borderWidth: 1,
    gap: Spacing.two,
  },
  progressTrack: {
    height: 8,
    borderRadius: Radius.pill,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: Radius.pill,
    backgroundColor: Brand.success,
  },
  cameraBox: {
    gap: Spacing.two,
  },
  camera: {
    width: '100%',
    height: 260,
    borderRadius: Radius.medium,
    overflow: 'hidden',
  },
  cameraHint: {
    textAlign: 'center',
  },
  notice: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Radius.medium,
    borderWidth: 1,
    borderLeftWidth: 5,
  },
  section: {
    gap: Spacing.two,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.medium,
    borderWidth: 1,
  },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkmark: {
    color: '#fff',
    fontWeight: '700',
  },
  itemInformation: {
    flex: 1,
    gap: Spacing.half,
  },
  completedText: {
    textDecorationLine: 'line-through',
    opacity: 0.65,
  },
  message: {
    padding: Spacing.three,
    borderRadius: Radius.medium,
    gap: Spacing.two,
  },
  pressed: {
    opacity: 0.6,
  },
});
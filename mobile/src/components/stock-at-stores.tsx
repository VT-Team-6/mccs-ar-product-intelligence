import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, View } from 'react-native';

import { getProductStock, type ProductStockEntry } from '@/api/inventory';
import { orderRows, type Origin } from '@/components/nearby-stores';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { locationProblem } from '@/store/device-location';
import { formatMiles } from '@/store/distance';
import { useStore } from '@/store/StoreContext';

// Ask Chesty's stock box: the product's stock at the shopper's store and at the
// nearest other store that has it, with how many and how far, plus "Use my
// location" and "Check another store". Uses the same stock lookup as the
// product page's Nearby stores.
export function StockAtStores({ productId }: { productId: number }) {
  const theme = useTheme();
  const {
    store,
    stores,
    setStore,
    openStoreSelector,
    deviceOrigin,
    locating,
    locationRefusal,
    useDeviceLocation,
    clearDeviceOrigin,
  } = useStore();
  const [entries, setEntries] = useState<ProductStockEntry[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getProductStock(productId)
      .then((stock) => !cancelled && setEntries(stock.stores))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [productId]);

  if (failed) return null;
  if (entries === null) {
    return (
      <ThemedView type="card" style={[styles.box, { borderColor: theme.border }]}>
        <ActivityIndicator />
      </ThemedView>
    );
  }

  // Distances from the shopper's location when it's on, else from their store
  const origin: Origin | null = deviceOrigin
    ? { latitude: deviceOrigin.latitude, longitude: deviceOrigin.longitude, name: 'you' }
    : store
      ? { latitude: store.latitude, longitude: store.longitude, name: store.name }
      : null;
  const mine = entries.find((entry) => entry.store_id === store?.store_id) ?? null;
  const nearest = orderRows(
    entries.filter((entry) => entry.store_id !== store?.store_id && entry.in_stock),
    origin,
  )[0];

  const shopAt = (storeId: number) => {
    const picked = stores.find((item) => item.store_id === storeId);
    if (picked) void setStore(picked);
  };

  return (
    <ThemedView type="card" style={[styles.box, { borderColor: theme.border }]}>
      {store && (
        <StoreRow
          label="Your store"
          name={store.name}
          address={store.address}
          status={mine ? (mine.in_stock ? `In stock (${mine.quantity})` : 'Out of stock') : 'Not sold here'}
          good={!!mine?.in_stock}
        />
      )}

      {/* Nothing to show when no other store has it: Chesty's reply already says so */}
      {nearest && (
        <Pressable
          onPress={() => shopAt(nearest.entry.store_id)}
          accessibilityRole="button"
          accessibilityLabel={`Shop at ${nearest.entry.store_name}`}
          style={({ pressed }) => pressed && styles.pressed}>
          <StoreRow
            label={nearest.miles !== null ? `Nearest with stock · ${formatMiles(nearest.miles)}` : 'Also in stock at'}
            name={nearest.entry.store_name}
            address={nearest.entry.address}
            status={`In stock (${nearest.entry.quantity})`}
            good
            action="Shop here"
          />
        </Pressable>
      )}

      {/* One line: "Use your location" (with a red "Stop" once it's on), then
          "Check another store" */}
      <View style={styles.actions}>
        <View style={styles.locationOn}>
          <Pressable
            // Pressed again while it's on: same as Stop
            onPress={deviceOrigin ? clearDeviceOrigin : useDeviceLocation}
            disabled={locating}
            accessibilityRole="button"
            accessibilityState={{ selected: !!deviceOrigin }}
            hitSlop={8}
            style={({ pressed }) => (pressed || locating) && styles.pressed}>
            <ThemedText type="small" themeColor="link" style={styles.actionText} numberOfLines={1}>
              {locating ? 'Finding you…' : 'Use your location'}
            </ThemedText>
          </Pressable>
          {deviceOrigin && (
            <ThemedText themeColor="textSecondary" style={styles.dot}>
              ·
            </ThemedText>
          )}
          {deviceOrigin && (
            <Pressable
              onPress={clearDeviceOrigin}
              accessibilityRole="button"
              accessibilityLabel="Stop using your location"
              hitSlop={10}
              style={({ pressed }) => pressed && styles.pressed}>
              <ThemedText type="small" themeColor="danger" style={styles.actionText}>
                Stop
              </ThemedText>
            </Pressable>
          )}
        </View>
        <Pressable
          onPress={() => openStoreSelector()}
          accessibilityRole="button"
          hitSlop={8}
          style={styles.shrink}>
          {/* Shrinks a little rather than run off the edge on narrow phones */}
          <ThemedText
            type="small"
            themeColor="link"
            style={styles.actionText}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.8}>
            Check another store
          </ThemedText>
        </Pressable>
      </View>
      {locationRefusal && (
        <ThemedText type="small" themeColor="textSecondary">
          {locationProblem(locationRefusal)}
        </ThemedText>
      )}
      {locationRefusal?.status === 'denied' && !locationRefusal.canAskAgain && (
        <Pressable onPress={() => Linking.openSettings()} accessibilityRole="button" hitSlop={8}>
          <ThemedText type="linkPrimary">Open settings</ThemedText>
        </Pressable>
      )}
    </ThemedView>
  );
}

function StoreRow({
  label,
  name,
  address,
  status,
  good,
  action,
}: {
  label: string;
  name: string;
  address: string;
  status: string;
  good: boolean;
  action?: string;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.label}>
          {label.toUpperCase()}
        </ThemedText>
        <ThemedText type="smallBold">{name}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {address}
        </ThemedText>
      </View>
      <View style={styles.rowRight}>
        <ThemedText type="smallBold" themeColor={good ? 'success' : 'danger'}>
          {status}
        </ThemedText>
        {action && <ThemedText type="linkPrimary">{`${action} ›`}</ThemedText>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    borderWidth: 1,
    borderRadius: Radius.medium,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowRight: {
    alignItems: 'flex-end',
    gap: Spacing.half,
  },
  label: {
    fontSize: 11,
    letterSpacing: 0.8,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  locationOn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  // A bigger dot, so "Use your location · Stop" reads as one control
  dot: {
    fontSize: 22,
    lineHeight: 22,
    fontWeight: '900',
  },
  shrink: {
    flexShrink: 1,
  },
  actionText: {
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.6,
  },
});

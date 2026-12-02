import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { Image } from "expo-image";

import {
  approveEntry,
  listStoreBuyers,
  removeEntry,
  updateLowStockSettings,
  updateStock,
  type InventoryStatus,
  type LowStockChange,
  type StoreBuyer,
} from "@/api/inventory";
import {
  getStoreVariants,
  setVariantStatus,
  updateVariantStock,
  variantPrice,
  type StoreVariant,
} from "@/api/variants";
import { useAuth } from "@/auth/AuthContext";
import { canAccessStore } from "@/auth/store-access";
import { BuyerPicker, type BuyerChoice } from "@/components/buyer-picker";
import { KeyboardDoneBar } from "@/components/keyboard-done-bar";
import { ThemedText } from "@/components/themed-text";
import { ThemedView } from "@/components/themed-view";
import { AppButton } from "@/components/ui/app-button";
import { ColorSwatch } from "@/components/ui/color-swatch";
import { ScreenHeader } from "@/components/ui/screen-header";
import { Brand, MaxContentWidth, Radius, Spacing } from "@/constants/theme";
import { useTheme } from "@/hooks/use-theme";

// A price like 89 or 89.99: no negatives, at most two decimals
const PRICE = /^\d+(\.\d{1,2})?$/;
const WHOLE_NUMBER = /^\d+$/;

// Edit one product's price, stock and status at one store, e.g.
// /admin/inventory/12?storeId=3. Pending products are approved or declined here.
type StockRouteParams = {
  productId: string;
  storeId: string;
  storeName?: string;
  name?: string;
  image?: string;
  price?: string;
  quantity?: string;
  status?: InventoryStatus;
  lowStockAt?: string;
  buyerId?: string;
  category?: string;
};

type ColorGroup = { color: string | null; hex: string | null; hex2: string | null; sizes: StoreVariant[] };

// Sizes grouped under their color, in display order
function colorGroups(variants: StoreVariant[]): ColorGroup[] {
  const groups: ColorGroup[] = [];
  for (const variant of variants) {
    let group = groups.find((g) => g.color === variant.color);
    if (!group) {
      group = { color: variant.color, hex: variant.color_hex, hex2: variant.color_hex_2 ?? null, sizes: [] };
      groups.push(group);
    }
    group.sizes.push(variant);
  }
  return groups;
}

export default function EditStockScreen() {
  const params = useLocalSearchParams<StockRouteParams>();
  const { profile } = useAuth();
  if (!canAccessStore(profile, Number(params.storeId))) return <Redirect href="/admin/inventory" />;
  return <EditStockForm params={params} />;
}

function EditStockForm({ params }: { params: StockRouteParams }) {
  const { hasPermission } = useAuth();
  const router = useRouter();
  const theme = useTheme();

  const productId = Number(params.productId);
  const storeId = Number(params.storeId);
  const pending = params.status === "pending";
  const canManageInventory = hasPermission("manage_inventory");
  const canEditStock = hasPermission("manage_stock") && (canManageInventory || params.status === "active");

  const [price, setPrice] = useState(params.price ?? "");
  const [quantity, setQuantity] = useState(params.quantity ?? "0");
  const [status, setStatus] = useState<InventoryStatus>(
    params.status === "discontinued" ? "discontinued" : "active",
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // The number field being typed in, for the bar above the keyboard
  const [typing, setTyping] = useState<"price" | "quantity" | "lowStock" | null>(null);
  const priceField = useRef<TextInput>(null);
  const [barShowing, setBarShowing] = useState(false);
  const quantityField = useRef<TextInput>(null);
  const lowStockField = useRef<TextInput>(null);
  const [error, setError] = useState<string | null>(null);

  // Low-stock level and buyer: only managers and app admins set these
  const canSetLowStock = canManageInventory && !pending;
  // What's saved right now, so Save only sends the level or buyer when they changed
  const [savedLevel, setSavedLevel] = useState(params.lowStockAt || "10");
  const [savedBuyer, setSavedBuyer] = useState<number | null>(params.buyerId ? Number(params.buyerId) : null);
  const [lowStockAt, setLowStockAt] = useState(savedLevel);
  const [buyer, setBuyer] = useState<BuyerChoice>(savedBuyer);
  const [buyers, setBuyers] = useState<StoreBuyer[]>([]);

  // Colors and sizes: each has its own stock (and price) at this store. A
  // product without options has one, and keeps the single quantity field.
  const [variants, setVariants] = useState<StoreVariant[]>([]);
  const [rows, setRows] = useState<Record<number, { quantity: string; price: string }>>({});
  const multi = variants.length > 1 || variants.some((v) => v.color || v.size);
  const loadVariants = () =>
    getStoreVariants(storeId, productId)
      .then((loaded) => {
        setVariants(loaded);
        setRows(
          Object.fromEntries(
            loaded.map((v) => [
              v.variant_id,
              { quantity: String(v.quantity ?? 0), price: variantPrice(v)?.toFixed(2) ?? "" },
            ]),
          ),
        );
      })
      .catch(() => setVariants([]));
  useEffect(() => {
    void loadVariants();
    // Loads once per product and store
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, productId]);
  const pricesDiffer = new Set(variants.map((v) => variantPrice(v))).size > 1;

  // Selling / discontinued for a color (all its sizes) or, for products whose
  // sizes are different products (coffee, shampoo), one size. A shoe size is
  // the same shoe, so a shoe without colors only has the product's own Status.
  // Saved right away, not with Save.
  const canSetStatus = canManageInventory && !pending;
  const hasColors = variants.some((v) => v.color);
  // Every size can be sold or not at this store (a shared size this store
  // doesn't carry), on a small switch next to it
  const sizeStatus = canSetStatus;
  // New colors/sizes added for every store, waiting for this store
  const waiting = variants.filter((v) => v.status === "pending");
  const [statusBusy, setStatusBusy] = useState<string | null>(null);
  const changeStatus = async (key: string, sizes: StoreVariant[], status: "active" | "discontinued") => {
    setStatusBusy(key);
    setError(null);
    try {
      const loaded = await setVariantStatus(
        storeId,
        productId,
        sizes.map((v) => v.variant_id),
        status,
      );
      setVariants(loaded);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not change the status.");
    } finally {
      setStatusBusy(null);
    }
  };
  const isDiscontinued = (sizes: StoreVariant[]) => sizes.every((v) => v.status === "discontinued");
  const isWaiting = (sizes: StoreVariant[]) => sizes.every((v) => v.status === "pending");

  // The "stock for all" box for each color, and filling it into that color's sizes
  const [colorStock, setColorStock] = useState<Record<string, string>>({});
  const setStockForColor = (group: ColorGroup) => {
    const key = group.color ?? "";
    const value = (colorStock[key] ?? "").trim();
    if (!value) return;
    if (!WHOLE_NUMBER.test(value)) {
      setError("Stock must be a whole number, 0 or more.");
      return;
    }
    setError(null);
    setRows((current) => {
      const next = { ...current };
      for (const size of group.sizes) next[size.variant_id] = { ...next[size.variant_id], quantity: value };
      return next;
    });
    setColorStock((current) => ({ ...current, [key]: "" }));
  };

  // The "price for all" box for each color, and filling it into that color's sizes
  const [colorPrice, setColorPrice] = useState<Record<string, string>>({});
  const setPriceForColor = (group: ColorGroup) => {
    const key = group.color ?? "";
    const value = (colorPrice[key] ?? "").trim();
    if (!value) return;
    if (!PRICE.test(value)) {
      setError("Enter a price like 89 or 89.99.");
      return;
    }
    setError(null);
    setRows((current) => {
      const next = { ...current };
      for (const size of group.sizes) next[size.variant_id] = { ...next[size.variant_id], price: value };
      return next;
    });
    setColorPrice((current) => ({ ...current, [key]: "" }));
  };

  // "Changes saved" fades after a few seconds
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 3000);
    return () => clearTimeout(timer);
  }, [saved]);

  useEffect(() => {
    if (!canSetLowStock) return;
    listStoreBuyers(storeId).then(setBuyers).catch(() => setBuyers([]));
  }, [canSetLowStock, storeId]);

  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/admin/inventory"));

  // The typed values as numbers, or null (with a message) when one isn't valid
  const readValues = (): { price: number; quantity: number } | null => {
    if (canManageInventory && !PRICE.test(price.trim())) {
      setError("Enter a price like 89 or 89.99.");
      return null;
    }
    if (multi) {
      for (const variant of variants) {
        const row = rows[variant.variant_id];
        if (!row || !WHOLE_NUMBER.test(row.quantity.trim())) {
          setError(`${variant.label}: stock must be a whole number, 0 or more.`);
          return null;
        }
        if (canManageInventory && row.price.trim() && !PRICE.test(row.price.trim())) {
          setError(`${variant.label}: enter a price like 89 or 89.99.`);
          return null;
        }
      }
      return { price: Number(price.trim()), quantity: 0 };
    }
    if (!WHOLE_NUMBER.test(quantity.trim())) {
      setError("Quantity must be a whole number, 0 or more.");
      return null;
    }
    return { price: Number(price.trim()), quantity: Number(quantity.trim()) };
  };

  // Sends a change. Approve and Decline go back to the list (which reloads
  // itself); Save stays here so several changes can be made in a row.
  const run = async (action: () => Promise<unknown>, after: "back" | "stay" = "back") => {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      await action();
      if (after === "back") {
        goBack();
        return;
      }
      setSaved(true);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Something went wrong. Try again.");
    }
    setSaving(false);
  };

  const save = () => {
    const values = readValues();
    if (!values) return;
    const lowStock: LowStockChange = {};
    if (canSetLowStock) {
      if (!WHOLE_NUMBER.test(lowStockAt.trim())) {
        setError("Low stock at must be a whole number, 0 or more.");
        return;
      }
      if (lowStockAt.trim() !== savedLevel) lowStock.low_stock_threshold = Number(lowStockAt.trim());
      if (buyer !== savedBuyer) {
        if (buyer === null) lowStock.clear_buyer = true;
        else if (buyer !== "keep") lowStock.buyer_user_id = buyer;
      }
    }
    run(async () => {
      if (multi) {
        // The product's status, and its price when it was changed here ("same
        // price for all"); then each size/color whose stock or price changed
        if (canManageInventory) {
          const priceChanged = price.trim() !== (params.price ?? "") && !!price.trim();
          await updateStock(productId, storeId, priceChanged ? { price: values.price, status } : { status });
        }
        for (const variant of variants) {
          const row = rows[variant.variant_id];
          const change: { quantity?: number; price?: number } = {};
          if (Number(row.quantity) !== (variant.quantity ?? 0)) change.quantity = Number(row.quantity);
          if (canManageInventory && row.price.trim() && Number(row.price) !== variantPrice(variant)) {
            change.price = Number(row.price);
          }
          if (Object.keys(change).length > 0) await updateVariantStock(variant.variant_id, storeId, change);
        }
        await loadVariants();
      } else {
        await updateStock(productId, storeId, canManageInventory ? { ...values, status } : { quantity: values.quantity });
      }
      if (Object.keys(lowStock).length > 0) {
        await updateLowStockSettings(storeId, [productId], lowStock);
        setSavedLevel(lowStockAt.trim());
        if (buyer !== "keep") setSavedBuyer(buyer);
      }
    }, "stay");
  };

  const approve = () => {
    const values = readValues();
    // A product with sizes/colors is approved at a price; stock is counted per size after
    if (values) run(() => approveEntry(productId, storeId, multi ? { price: values.price } : values));
  };

  const decline = () =>
    Alert.alert(
      "Decline this product?",
      `${params.name || "It"} will be removed from this store's pending list.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Decline", style: "destructive", onPress: () => run(() => removeEntry(productId, storeId)) },
      ],
    );

  const inputStyle = [styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }];

  return (
    <ThemedView style={styles.container}>
      {/* Product names are long, so the name goes under the photo, like Product details */}
      <ScreenHeader
        title={params.storeName || "Inventory"}
        eyebrow={canManageInventory ? "Inventory" : canEditStock ? "Stock count" : "Read-only inventory"}
        fallback="/admin/inventory"
        backLabel="Inventory"
        compact
      />
      <View style={styles.body}>
        <ScrollView
          style={styles.edgeToEdge}
          contentContainerStyle={[styles.content, styles.edgePadding]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >

          {params.image ? (
            <Image source={{ uri: params.image }} style={styles.image} contentFit="contain" />
          ) : (
            <ThemedView type="backgroundSelected" style={styles.image} />
          )}

          <ThemedText type="subtitle" style={styles.name}>
            {params.name || `Product ${productId}`}
          </ThemedText>
          {pending && (
            <ThemedText themeColor="textSecondary">
              {canManageInventory
                ? "Set the price and stock count to approve this product."
                : "Waiting for manager approval."}
            </ThemedText>
          )}
        
          <View style={styles.field}>
            <ThemedText type="smallBold">{multi ? "Price for every size/color ($)" : "Price ($)"}</ThemedText>
            {multi && pricesDiffer && (
              <ThemedText type="small" themeColor="textSecondary">
                Prices differ by size/color (set them below). Changing this sets them all to one price.
              </ThemedText>
            )}
            {canManageInventory ? (
              <TextInput
                value={price}
                onChangeText={setPrice}
                placeholder="89.99"
                placeholderTextColor={theme.textSecondary}
                keyboardType="decimal-pad"
                ref={priceField}
                onFocus={() => setTyping("price")}
                onBlur={() => setTyping(null)}
                caretHidden={barShowing}
                style={inputStyle}
              />
            ) : (
              <ThemedText>{price ? `$${price}` : "Price not set"}</ThemedText>
            )}
          </View>

          {multi && !pending && (
            <View style={styles.field}>
              <ThemedText type="smallBold">Stock by size/color</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {`${variants.reduce((total, v) => total + Number(rows[v.variant_id]?.quantity || 0), 0)} in stock across ${variants.length}`}
              </ThemedText>
              {/* New ones for every store: approve to start selling them here */}
              {canSetStatus && waiting.length > 0 && (
                <ThemedView type="backgroundElement" style={styles.waitingCard}>
                  <ThemedText type="smallBold">
                    {`${waiting.length} new ${waiting.length === 1 ? "size/color" : "sizes/colors"} to approve`}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {`Added for every store: ${[...new Set(waiting.map((v) => v.color ?? v.size).filter(Boolean))].join(", ")}. Shoppers here don't see them until you approve.`}
                  </ThemedText>
                  <Pressable
                    onPress={() => changeStatus("waiting", waiting, "active")}
                    disabled={statusBusy !== null}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.approveAll, { backgroundColor: theme.background }, pressed && styles.dim]}
                  >
                    <ThemedText type="smallBold" style={{ color: Brand.blue }}>
                      {statusBusy === "waiting" ? "Approving…" : "Approve all"}
                    </ThemedText>
                  </Pressable>
                </ThemedView>
              )}

              {/* Grouped by color, like the reorder screen: the color, a price
                  for all its sizes, then each size's stock and price */}
              {colorGroups(variants).map((group) => {
                const key = group.color ?? "";
                const colorOff = hasColors && isDiscontinued(group.sizes);
                const colorNew = hasColors && isWaiting(group.sizes);
                return (
                  <ThemedView key={key || "sizes"} type="backgroundElement" style={styles.colorCard}>
                    <View style={styles.colorHeader}>
                      {group.color && group.hex && <ColorSwatch hex={group.hex} hex2={group.hex2} size={20} />}
                      <ThemedText type="smallBold" style={styles.variantName}>
                        {group.color ?? "Sizes"}
                      </ThemedText>
                      {colorNew && (
                        <ThemedText type="small" style={{ color: Brand.blue }}>New</ThemedText>
                      )}
                      {canSetStatus && hasColors && (
                        <StatusSwitch
                          discontinued={colorOff}
                          waiting={colorNew}
                          busy={statusBusy === `color-${key}`}
                          onChange={(status) => changeStatus(`color-${key}`, group.sizes, status)}
                        />
                      )}
                    </View>
                    {colorOff && (
                      <ThemedText type="small" themeColor="textSecondary">
                        {`Discontinued here: shoppers don't see ${group.color}, and it isn't reordered.`}
                      </ThemedText>
                    )}

                    {canEditStock && group.sizes.length > 1 && (
                      <View style={styles.colorAllRow}>
                        <ThemedText type="small" themeColor="textSecondary" style={styles.variantName}>
                          {`Stock for all ${group.color ?? "sizes"}`}
                        </ThemedText>
                        <TextInput
                          value={colorStock[key] ?? ""}
                          onChangeText={(text) => setColorStock((current) => ({ ...current, [key]: text }))}
                          onSubmitEditing={() => setStockForColor(group)}
                          keyboardType="number-pad"
                          returnKeyType="done"
                          placeholder="Qty"
                          placeholderTextColor={theme.textSecondary}
                          accessibilityLabel={`Stock for every ${group.color ?? ""} size`}
                          style={[inputStyle, styles.variantPrice, { backgroundColor: theme.background }]}
                        />
                        <Pressable
                          onPress={() => setStockForColor(group)}
                          disabled={!colorStock[key]?.trim()}
                          hitSlop={8}
                          style={({ pressed }) => [!colorStock[key]?.trim() && styles.dim, pressed && styles.pressed]}
                        >
                          <ThemedText type="linkPrimary">Set all</ThemedText>
                        </Pressable>
                      </View>
                    )}

                    {canManageInventory && group.sizes.length > 1 && (
                      <View style={styles.colorAllRow}>
                        <ThemedText type="small" themeColor="textSecondary" style={styles.variantName}>
                          {`Price for all ${group.color ?? "sizes"}`}
                        </ThemedText>
                        <TextInput
                          value={colorPrice[key] ?? ""}
                          onChangeText={(text) => setColorPrice((current) => ({ ...current, [key]: text }))}
                          onSubmitEditing={() => setPriceForColor(group)}
                          keyboardType="decimal-pad"
                          returnKeyType="done"
                          placeholder="$"
                          placeholderTextColor={theme.textSecondary}
                          accessibilityLabel={`Price for every ${group.color ?? ""} size`}
                          style={[inputStyle, styles.variantPrice, { backgroundColor: theme.background }]}
                        />
                        <Pressable
                          onPress={() => setPriceForColor(group)}
                          disabled={!colorPrice[key]?.trim()}
                          hitSlop={8}
                          style={({ pressed }) => [!colorPrice[key]?.trim() && styles.dim, pressed && styles.pressed]}
                        >
                          <ThemedText type="linkPrimary">Set all</ThemedText>
                        </Pressable>
                      </View>
                    )}

                    <View style={styles.columnLabels}>
                      <ThemedText type="small" themeColor="textSecondary" style={styles.variantName}>
                        {group.sizes.some((v) => v.size) ? "Size" : "Option"}
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary" style={styles.variantQuantityLabel}>
                        Stock
                      </ThemedText>
                      {canManageInventory && (
                        <ThemedText type="small" themeColor="textSecondary" style={styles.variantPriceLabel}>
                          Price ($)
                        </ThemedText>
                      )}
                    </View>

                    {group.sizes.map((variant) => {
                      const row = rows[variant.variant_id] ?? { quantity: "0", price: "" };
                      const setRow = (change: Partial<typeof row>) =>
                        setRows((current) => ({ ...current, [variant.variant_id]: { ...row, ...change } }));
                      return (
                        <View
                          key={variant.variant_id}
                          style={[styles.variantRow, { borderColor: theme.border }]}
                        >
                          <View style={[styles.variantLine, variant.status === "discontinued" && styles.dim]}>
                            <View style={styles.variantName}>
                              <ThemedText type="smallBold" numberOfLines={1}>
                                {variant.size ?? variant.label ?? "Standard"}
                              </ThemedText>
                              {variant.status === "pending" ? (
                                <ThemedText type="small" style={{ color: Brand.blue }} numberOfLines={1}>
                                  New · approve to sell
                                </ThemedText>
                              ) : (
                                variant.low_stock && (
                                  <ThemedText type="small" themeColor="danger" numberOfLines={1}>
                                    Low stock
                                  </ThemedText>
                                )
                              )}
                            </View>
                            {canEditStock ? (
                              <TextInput
                                value={row.quantity}
                                onChangeText={(text) => setRow({ quantity: text })}
                                keyboardType="number-pad"
                                accessibilityLabel={`${variant.label} stock`}
                                style={[inputStyle, styles.variantQuantity, { backgroundColor: theme.background }]}
                              />
                            ) : (
                              <ThemedText style={styles.variantQuantityLabel}>{row.quantity}</ThemedText>
                            )}
                            {canManageInventory && (
                              <TextInput
                                value={row.price}
                                onChangeText={(text) => setRow({ price: text })}
                                keyboardType="decimal-pad"
                                placeholder="Price"
                                placeholderTextColor={theme.textSecondary}
                                accessibilityLabel={`${variant.label} price`}
                                style={[inputStyle, styles.variantPrice, { backgroundColor: theme.background }]}
                              />
                            )}
                          </View>
                          {/* Sold or not at this store, under the size, as wide as the row */}
                          {sizeStatus && (
                            <StatusSwitch
                              compact
                              discontinued={variant.status === "discontinued"}
                              waiting={variant.status === "pending"}
                              busy={statusBusy === `size-${variant.variant_id}`}
                              onChange={(status) => changeStatus(`size-${variant.variant_id}`, [variant], status)}
                            />
                          )}
                        </View>
                      );
                    })}
                  </ThemedView>
                );
              })}
            </View>
          )}

          {!multi && (
          <View style={styles.field}>
            <ThemedText type="smallBold">Quantity in stock</ThemedText>
            {canEditStock ? (
              <TextInput
                value={quantity}
                onChangeText={setQuantity}
                placeholder="0"
                placeholderTextColor={theme.textSecondary}
                keyboardType="number-pad"
                ref={quantityField}
                onFocus={() => setTyping("quantity")}
                onBlur={() => setTyping(null)}
                caretHidden={barShowing}
                style={inputStyle}
              />
            ) : (
              <ThemedText>{quantity}</ThemedText>
            )}
          </View>
          )}

          {!pending && canManageInventory && (
            <View style={styles.field}>
              <ThemedText type="smallBold">Status</ThemedText>
              <View style={styles.choices}>
                {(["active", "discontinued"] as const).map((choice) => (
                  <Pressable
                    key={choice}
                    onPress={() => setStatus(choice)}
                    style={({ pressed }) => [styles.choicePress, pressed && styles.pressed]}
                  >
                    <ThemedView
                      type={choice === status ? "backgroundSelected" : "backgroundElement"}
                      style={styles.choice}
                    >
                      <ThemedText type={choice === status ? "smallBold" : "small"}>
                        {choice === "active" ? "Selling" : "Discontinued"}
                      </ThemedText>
                    </ThemedView>
                  </Pressable>
                ))}
              </View>
              {status === "discontinued" && (
                <ThemedText type="small" themeColor="textSecondary">
                  This product is hidden in search. Scanning it shows that it is discontinued here.
                </ThemedText>
              )}
            </View>
          )}

          {canSetLowStock && (
            <>
              <View style={styles.field}>
                <ThemedText type="smallBold">Low stock at</ThemedText>
                <TextInput
                  value={lowStockAt}
                  onChangeText={setLowStockAt}
                  placeholder="10"
                  placeholderTextColor={theme.textSecondary}
                  keyboardType="number-pad"
              ref={lowStockField}
              onFocus={() => setTyping("lowStock")}
              onBlur={() => setTyping(null)}
              caretHidden={barShowing}
                  style={inputStyle}
                />
                <ThemedText type="small" themeColor="textSecondary">
                  Managers are alerted when the stock drops to this number or below.
                </ThemedText>
              </View>
              <View style={styles.field}>
                <ThemedText type="smallBold">Buyer</ThemedText>
                <BuyerPicker buyers={buyers} value={buyer} onChange={setBuyer} />
              </View>
            </>
          )}

          {error && <ThemedText themeColor="textSecondary">{error}</ThemedText>}
          {saved && <ThemedText type="smallBold">Changes saved ✓</ThemedText>}

          {canEditStock && (saving ? (
            <ActivityIndicator />
          ) : pending ? (
            <View style={styles.actions}>
              <Button label="Approve" onPress={approve} />
              <Button label="Decline" onPress={decline} quiet />
            </View>
          ) : (
            // Blue: saving, not a warning
            <Button label={canManageInventory ? "Save Changes" : "Save Stock Count"} onPress={save} go />
          ))}
        </ScrollView>
      </View>
      <KeyboardDoneBar
        label={
          typing === "price"
            ? "Price ($)"
            : typing === "quantity"
              ? "Quantity in stock"
              : typing === "lowStock"
                ? "Low stock at"
                : null
        }
        value={typing === "price" ? price : typing === "quantity" ? quantity : lowStockAt}
        field={
          typing === "price"
            ? priceField
            : typing === "quantity"
              ? quantityField
              : typing === "lowStock"
                ? lowStockField
                : null
        }
        onShowingChange={setBarShowing}
      />
    </ThemedView>
  );
}

// The screen's buttons: the main action in red, the others outlined
function Button({
  label,
  onPress,
  quiet = false,
  go = false,
}: {
  label: string;
  onPress: () => void;
  quiet?: boolean;
  // Blue, for saving
  go?: boolean;
}) {
  return <AppButton label={label} onPress={onPress} variant={quiet ? "secondary" : go ? "go" : "primary"} />;
}

// Selling / Discontinued: the picked side is filled navy
// waiting: new and not approved yet, so neither side is picked; Selling approves it.
// compact: the thin one under each size, stretched across the row
function StatusSwitch({
  discontinued,
  waiting = false,
  compact = false,
  busy,
  onChange,
}: {
  discontinued: boolean;
  waiting?: boolean;
  compact?: boolean;
  busy: boolean;
  onChange: (status: "active" | "discontinued") => void;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.statusSwitch, compact && styles.statusSwitchWide, { borderColor: theme.border }, busy && styles.dim]}>
      {(["active", "discontinued"] as const).map((status) => {
        const on = !waiting && (status === "discontinued") === discontinued;
        return (
          <Pressable
            key={status}
            onPress={() => !on && !busy && onChange(status)}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            style={[styles.statusSide, compact && styles.statusSideCompact, on && { backgroundColor: Brand.navy }]}
          >
            <ThemedText
              type="small"
              style={[on ? styles.statusOn : { color: theme.textSecondary }, compact && styles.statusTextCompact]}
            >
              {status === "active" ? "Selling" : "Discontinued"}
            </ThemedText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  // Lists reach the screen edges so the scroll bar sits at the edge, while
  // their content keeps the page's side margins
  colorCard: {
    padding: Spacing.three,
    borderRadius: Radius.medium,
    gap: Spacing.two,
  },
  statusSwitch: {
    flexDirection: "row",
    alignSelf: "flex-start",
    borderWidth: 1,
    borderRadius: Radius.small,
    overflow: "hidden",
  },
  statusSide: {
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
  },
  statusOn: {
    color: "#ffffff",
    fontWeight: "700",
  },
  colorHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.two,
  },
  colorAllRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.two,
  },
  columnLabels: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.two,
    marginTop: Spacing.one,
  },
  variantQuantityLabel: {
    width: 72,
    textAlign: "center",
  },
  variantPriceLabel: {
    width: 92,
  },
  dim: {
    opacity: 0.4,
  },
  variantRow: {
    gap: Spacing.two,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  variantLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.two,
  },
  statusSwitchWide: {
    alignSelf: "stretch",
  },
  statusSideCompact: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 4,
  },
  statusTextCompact: {
    fontSize: 12,
    lineHeight: 16,
  },
  waitingCard: {
    padding: Spacing.three,
    borderRadius: Radius.medium,
    gap: Spacing.two,
  },
  approveAll: {
    alignItems: "center",
    paddingVertical: Spacing.two,
    borderRadius: Radius.small,
  },
  variantName: {
    flex: 1,
    minWidth: 0,
  },
  variantQuantity: {
    width: 72,
    textAlign: "center",
  },
  variantPrice: {
    width: 92,
  },
  edgeToEdge: {
    marginHorizontal: -Spacing.four,
  },
  edgePadding: {
    paddingHorizontal: Spacing.four,
  },
  container: {
    flex: 1,
  },
  // The page content under the navy band, centered on wide screens
  body: {
    flex: 1,
    width: "100%",
    maxWidth: MaxContentWidth,
    alignSelf: "center",
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    gap: Spacing.two,
  },
  content: {
    gap: Spacing.three,
    paddingBottom: Spacing.six,
  },
  section: {
    gap: Spacing.one,
  },
  field: {
    gap: Spacing.one,
  },
  input: {
    fontSize: 16,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.three,
  },
  choices: {
    flexDirection: "row",
    gap: Spacing.two,
  },
  choicePress: {
    flex: 1,
  },
  choice: {
    alignItems: "center",
    paddingVertical: Spacing.two,
    borderRadius: Spacing.three,
  },
  actions: {
    gap: Spacing.two,
  },
  button: {
    alignItems: "center",
    paddingVertical: Spacing.three,
    borderRadius: Spacing.three,
  },
  pressed: {
    opacity: 0.6,
  },
  // Product photos have see-through backgrounds, so they sit on white in both light and dark mode
  // Same size as the product name on Product details
  name: {
    fontSize: 26,
    lineHeight: 32,
  },
  image: {
    width: "100%",
    height: 180,
    borderRadius: Spacing.three,
    backgroundColor: "#ffffff",
  },
});

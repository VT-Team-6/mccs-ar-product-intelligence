import { authenticatedFetch, publicFetch } from "./client";
import type { User } from "./general";

// Where a product is in a store's lifecycle: pushed and waiting for approval,
// on sale, or no longer sold there
export type InventoryStatus = "pending" | "active" | "discontinued";

// A location the shopper can pick. Mirrors the backend `Store` schema, so the
// coordinates are here even where a screen only shows the name and address.
export type Store = {
  store_id: number;
  name: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
};

// One product's stock at one store, as the inventory screen lists it
export type StoreStockEntry = {
  product_id: number;
  store_id: number;
  product_name: string;
  brand: string | null;
  image_url: string | null;
  quantity: number;
  price: number | null;
  in_stock: boolean;
  status: InventoryStatus;
  updated_at: string;
  // Only in the staff inventory list
  category?: string | null;
  low_stock_threshold?: number;
  low_stock?: boolean;
  buyer_user_id?: number | null;
  buyer_email?: string | null;
  // How many colors/sizes it comes in, and how many are low
  variant_count?: number;
  low_variant_count?: number;
  // How many colors/sizes have their own low-stock level
  custom_level_count?: number;
  // New colors/sizes for every store, waiting for this store to approve
  pending_options?: number;
};

type StoreStockPage = {
  store_id: number;
  name: string;
  items: StoreStockEntry[];
  next_cursor: string | null;
};

// Uses the backend's message ("You don't have access...") when it sends one
async function problem(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    if (typeof body?.detail === "string") return new Error(body.detail);
  } catch {
    // Not JSON: fall through to the general message
  }
  return new Error(`${fallback} (error ${response.status})`);
}

// Every store. The screen narrows this to the ones the user manages.
export async function listStores(signal?: AbortSignal): Promise<Store[]> {
  const response = await publicFetch("/api/stores", { signal });
  if (!response.ok) throw await problem(response, "Could not load stores");
  return response.json();
}

// One store that actively sells a product, with its own price and stock.
export type ProductStockEntry = {
  product_id: number;
  store_id: number;
  store_name: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  quantity: number;
  price: number | null;
  in_stock: boolean;
  status: InventoryStatus;
  updated_at: string;
};

export type ProductStock = {
  product_id: number;
  name: string;
  // Every store with an active entry, including ones at quantity 0: those are
  // exactly the "available elsewhere" rows this is used for.
  stores: ProductStockEntry[];
};

// Where a product can be bought. Public: no token needed, and an unknown
// product is a 404 while a product sold nowhere is a 200 with no stores.
export async function getProductStock(productId: number): Promise<ProductStock> {
  const response = await publicFetch(`/api/products/${productId}/stock`);
  if (!response.ok) {
    throw await problem(response, "Could not load nearby stores");
  }
  return response.json();
}

// All of one store's entries with this status, following every page
export async function getStoreInventory(
  storeId: number,
  status: InventoryStatus,
): Promise<StoreStockEntry[]> {
  const items: StoreStockEntry[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({
      store_id: String(storeId),
      entry_status: status,
      limit: "200",
    });
    if (cursor) params.set("cursor", cursor);
    const response = await authenticatedFetch(`/api/admin/inventory?${params}`);
    if (!response.ok) throw await problem(response, "Could not load inventory");
    const page: StoreStockPage = await response.json();
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

export type StockChange = {
  quantity?: number;
  price?: number;
  status?: InventoryStatus;
};

// Changes price, quantity and/or status of a product at a store
export async function updateStock(productId: number, storeId: number, change: StockChange) {
  const response = await authenticatedFetch(`/api/admin/inventory/${productId}/${storeId}`, {
    method: "PUT",
    body: JSON.stringify(change),
  });
  if (!response.ok) throw await problem(response, "Could not save the changes");
  return response.json();
}

// Approves a pushed product so shoppers can see it, with the store's price
export async function approveEntry(
  productId: number,
  storeId: number,
  values: { price: number; quantity?: number },
) {
  const response = await authenticatedFetch(
    `/api/admin/inventory/${productId}/${storeId}/approve`,
    { method: "POST", body: JSON.stringify(values) },
  );
  if (!response.ok) throw await problem(response, "Could not approve the product");
  return response.json();
}

// The stores this user manages: every store for the app admin, otherwise the
// ones they're assigned to
export function manageableStores(stores: Store[], profile: User | null): Store[] {
  if (!profile) return [];
  if (profile.permissions.includes("manage_all_stores")) return stores;
  return stores.filter((store) => profile.store_ids.includes(store.store_id));
}

export type PushedEntry = {
  product_id: number;
  store_id: number;
  status: InventoryStatus;
  // True when the store already had it, so nothing changed there
  already_present: boolean;
};

// Sends products to stores. Each one lands in that store's Pending tab.
export async function pushToStores(
  productIds: number[],
  storeIds: number[],
): Promise<PushedEntry[]> {
  const response = await authenticatedFetch("/api/admin/inventory/push", {
    method: "POST",
    body: JSON.stringify({ product_ids: productIds, store_ids: storeIds }),
  });
  if (!response.ok) throw await problem(response, "Could not send the product");
  return response.json();
}

// Removes a product from a store. Declining a pushed product is exactly this.
export async function removeEntry(productId: number, storeId: number) {
  const response = await authenticatedFetch(`/api/admin/inventory/${productId}/${storeId}`, {
    method: "DELETE",
  });
  if (!response.ok) throw await problem(response, "Could not remove the product");
  return response.json();
}
// --- End-of-day stock CSV ----------------------------------------------------

// The store's products and current stock as CSV text, ready to fill in
export async function exportStockCsv(storeId: number): Promise<string> {
  const response = await authenticatedFetch(`/api/admin/inventory/stock.csv?store_id=${storeId}`);
  if (!response.ok) throw await problem(response, "Could not export the stock");
  return response.text();
}

export type StockImportChange = {
  product_id: number;
  variant_id?: number | null;
  name: string;
  color?: string | null;
  size?: string | null;
  brand: string | null;
  old_quantity: number;
  new_quantity: number;
};

export type StockImportResult = {
  store_id: number;
  changes: StockImportChange[];
  unchanged: number;
  errors: { row: number; message: string }[];
  // Products this import takes to their low-stock level or below
  low_after: number;
};

// What importing the file would change. Nothing is saved.
export async function previewStockImport(storeId: number, csv: string): Promise<StockImportResult> {
  const response = await authenticatedFetch("/api/admin/inventory/stock-import/preview", {
    method: "POST",
    body: JSON.stringify({ store_id: storeId, csv }),
  });
  if (!response.ok) throw await problem(response, "Could not read the file");
  return response.json();
}

// Saves every change in the file, or nothing if any row has a problem
export async function applyStockImport(storeId: number, csv: string): Promise<StockImportResult> {
  const response = await authenticatedFetch("/api/admin/inventory/stock-import", {
    method: "POST",
    body: JSON.stringify({ store_id: storeId, csv }),
  });
  if (!response.ok) throw await problem(response, "Could not import the stock");
  return response.json();
}

// --- Low-stock levels and buyers ---------------------------------------------

export type StoreBuyer = { user_id: number; email: string };

// The store buyers who can be picked as a product's buyer at this store
export async function listStoreBuyers(storeId: number): Promise<StoreBuyer[]> {
  const response = await authenticatedFetch(`/api/admin/inventory/buyers?store_id=${storeId}`);
  if (!response.ok) throw await problem(response, "Could not load the buyers");
  return response.json();
}

export type LowStockChange = {
  low_stock_threshold?: number;
  buyer_user_id?: number;
  clear_buyer?: boolean;
};

// Sets the low-stock level and/or buyer on one or many products at a store
export async function updateLowStockSettings(
  storeId: number,
  productIds: number[],
  change: LowStockChange,
): Promise<number> {
  const response = await authenticatedFetch("/api/admin/inventory/low-stock-settings", {
    method: "PUT",
    body: JSON.stringify({ store_id: storeId, product_ids: productIds, ...change }),
  });
  if (!response.ok) throw await problem(response, "Could not save the changes");
  return (await response.json()).updated;
}

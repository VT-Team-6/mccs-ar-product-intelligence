import { publicFetch, withStore } from "@/api/client";
import { recordInteraction } from "@/api/me";
import { checkOffScanned } from "@/api/shopping-lists";

// The barcode types the scanners read: our QR codes and the store barcodes
// printed on products (UPC/EAN)
export const SCAN_TYPES = ["qr", "ean13", "upc_a", "upc_e", "ean8"] as const;

// What a scanned QR code or barcode turned out to be. A barcode belongs to one
// color (shoes) or size (coffee, shampoo), so the product page can open on it.
export type ScanLookup =
  | { ok: true; productId: number; color: string | null; size: string | null }
  | { ok: false; message: string };

// "/product/12?from=/&size=13%20fl%20oz": opens on the scanned color/size, if any
export function scannedProductHref(
  result: { productId: number; color: string | null; size: string | null },
  from: string,
): string {
  const option = [
    result.color ? `&color=${encodeURIComponent(result.color)}` : "",
    result.size ? `&size=${encodeURIComponent(result.size)}` : "",
  ].join("");
  return `/product/${result.productId}?from=${encodeURIComponent(from)}${option}`;
}

// Signed-in shoppers also get the scan in History and their active list updated.
export async function lookUpScannedCode(
  code: string,
  { signedIn, storeId }: { signedIn: boolean; storeId?: number },
): Promise<ScanLookup> {
  let response: Response;
  try {
    response = await publicFetch(withStore(`/api/scan?code=${encodeURIComponent(code)}`, storeId));
  } catch {
    return { ok: false, message: "Couldn't reach the product server. Check your connection and try again." };
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    return {
      ok: false,
      message: typeof result.detail === "string" ? result.detail : "That code isn't a product we know.",
    };
  }

  const color = typeof result.scanned_color === "string" ? result.scanned_color : null;
  const size = typeof result.scanned_size === "string" ? result.scanned_size : null;
  if (signedIn) {
    recordInteraction(result.product_id, "scanned", storeId, color, size).catch(() => undefined);
    await checkOffScanned(result.product_id).catch(() => null);
  }
  return { ok: true, productId: result.product_id, color, size };
}

// The camera reads codes on its own many times a second, so a barcode caught
// at an angle can be misread for a moment before the real one is read. Those
// misses stay quiet; only a code read again and again (a real product that just
// isn't in the catalog) is worth a message. Returns true when it is.
export function makeMissCounter(times = 3, withinMs = 2500): (code: string) => boolean {
  let last: { code: string; count: number; since: number } | null = null;
  return (code: string) => {
    const now = Date.now();
    if (last && last.code === code && now - last.since <= withinMs) {
      last.count += 1;
    } else {
      last = { code, count: 1, since: now };
    }
    if (last.count >= times) {
      last = null;
      return true;
    }
    return false;
  };
}

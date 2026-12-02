import { authenticatedFetch, publicFetch, withStore } from "./client";
import type { Recommendation, UnderstoodRequest } from "./recommendations";
import type { Preferences } from "@/preferences/criteria";

// The search so far, built up over the conversation
export type ChestySearch = {
  text: string;
  colors: string[];
  size: string | null;
  fit: string | null;
  brands: string[];
  min_price: number | null;
  max_price: number | null;
};

// What Chesty needs to remember between messages; sent back each time as-is
export type ChestyContext = {
  search: ChestySearch;
  shown_ids: number[];
  cheapest: number | null;
  priciest: number | null;
  // The latest answer's products in order, for "the second one"
  last_ids: number[];
  // The product last asked about, for "it"
  focus_id: number | null;
  ranking: Preferences;
};

export type ChestyAnswer = {
  intent: string;
  reply: string;
  best_matches: Recommendation[];
  for_you: Recommendation | null;
  understood: UnderstoodRequest | null;
  // Quick replies to tap, e.g. "Show more", "Show cheaper ones"
  suggestions: string[];
  // Whether "What matters most?" can re-rank this answer (it has products)
  can_rank: boolean;
  // Rating and review answers: the stars-and-bars breakdown to draw
  rating: { average: number | null; total: number; distribution: Record<string, number> } | null;
  // Buttons that open a screen ("View list", "See full comparison"); href
  // "sign-in" shows the sign-in prompt
  links: { label: string; href: string }[];
  // Compare answers: each product's pros and cons, the best pick first
  comparison: { product_id: number; name: string; best: boolean; pros: string[]; cons: string[] }[];
  // Stock answers: show the stock box for this product
  stock_product_id: number | null;
  context: ChestyContext;
};

// One message to Chesty, with the context from his last answer. rerun runs the
// last search again (after "What matters most?" changes) instead of a message.
export async function askChesty(
  message: string,
  context: ChestyContext | null,
  { signedIn, storeId, rerun = false }: { signedIn: boolean; storeId?: number; rerun?: boolean },
): Promise<ChestyAnswer> {
  const send = signedIn ? authenticatedFetch : publicFetch;
  const response = await send(withStore("/api/chesty/message", storeId), {
    method: "POST",
    body: JSON.stringify({ message, rerun, ...(context ? { context } : {}) }),
  });
  if (!response.ok) {
    throw new Error(`Chesty couldn't answer (error ${response.status})`);
  }
  return response.json();
}

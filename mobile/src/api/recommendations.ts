import { authenticatedFetch, publicFetch, withStore } from "./client";
import type { Product } from "./products";
import type { Preferences } from "@/preferences/criteria";

// What the shopper asked for. Give a product, some text, or both.
export type RecommendationRequest = {
  product_id?: number;
  text?: string;
  // What matters right now (same ranks as Preferences: 1 = most, 0 = not ranked)
  ranking: Preferences;
};

// One recommended product and why it was picked
export type Recommendation = {
  product: Product;
  score: number;
  reasons: string[];
  // The color/size that matched what was asked ("blue", "size 10")
  color?: string | null;
  size?: string | null;
};

// The matched color/size of a card, for opening the product on it
export type MatchedOption = { color?: string | null; size?: string | null };

// "&color=Navy&size=10" for a product link, or "" when nothing matched
export function optionParams(option?: MatchedOption): string {
  if (!option) return "";
  return (
    (option.color ? `&color=${encodeURIComponent(option.color)}` : "") +
    (option.size ? `&size=${encodeURIComponent(option.size)}` : "")
  );
}

// How typed text was read: the limits and requirements the results follow
export type UnderstoodRequest = {
  min_price: number | null;
  max_price: number | null;
  brands: string[];
  product_types: string[];
  requirements: string[];
  colors?: string[];
  size?: string | null;
  fit?: string | null;
};

export type RecommendationResult = {
  best_matches: Recommendation[];
  // Uses saved preferences and likes too; null when the user has neither
  for_you: Recommendation | null;
  // Only when text was sent
  understood?: UnderstoodRequest | null;
};
export async function getRecommendations(
  request: RecommendationRequest,
  { signedIn, storeId }: { signedIn: boolean; storeId?: number },
): Promise<RecommendationResult> {
  const fetchRecommendations = signedIn ? authenticatedFetch : publicFetch;
  const response = await fetchRecommendations(withStore("/api/recommendations", storeId), {
    method: "POST",
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new Error(`Could not get recommendations (error ${response.status})`);
  }
  return response.json();
}
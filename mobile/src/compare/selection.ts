// Rules for which products can be compared (task 18).
// Kept apart from the screen so they are easy to test and reuse when
// History gets its "select to compare" controls.

export const MIN_COMPARE = 2;
export const MAX_COMPARE = 5;

export type CompareSelection = {
  // Valid product ids, in the order they were picked, with repeats removed
  ids: number[];
  // Each product's color (e.g. the liked Black one) and size (the 24 oz coffee),
  // in the same order; null for its main look
  colors: (string | null)[];
  sizes: (string | null)[];
  // Why the comparison can't be shown, or null when it can
  problem: string | null;
};

// Reads "3,7,12" from the page address, with optional colors "Black,,White"
// and sizes in the same order. Anything that isn't a whole positive number is
// ignored. The same product counts twice only in two colors/sizes (White and
// Black Air Force 1); the same product in the same one only counts once.
export function readSelection(
  param: string | undefined,
  colorsParam?: string,
  sizesParam?: string,
): CompareSelection {
  const colorParts = (colorsParam ?? '').split(',');
  const sizeParts = (sizesParam ?? '').split(',');
  const ids: number[] = [];
  const colors: (string | null)[] = [];
  const sizes: (string | null)[] = [];
  const seen = new Set<string>();
  (param ?? '').split(',').forEach((part, index) => {
    const text = part.trim();
    if (!/^\d+$/.test(text)) return;
    const id = Number(text);
    const color = decodeColor(colorParts[index]);
    const size = decodeColor(sizeParts[index]);
    const key = `${id}|${(color ?? '').toLowerCase()}|${(size ?? '').toLowerCase()}`;
    if (id > 0 && !seen.has(key)) {
      seen.add(key);
      ids.push(id);
      colors.push(color);
      sizes.push(size);
    }
  });
  return { ids, colors, sizes, problem: selectionProblem(ids.length) };
}

function decodeColor(part: string | undefined): string | null {
  const text = (part ?? '').trim();
  if (!text) return null;
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// The message to show for a selection of this size, or null if it's fine
export function selectionProblem(count: number): string | null {
  if (count === 0) return `Pick at least ${MIN_COMPARE} products to compare.`;
  if (count < MIN_COMPARE) return `Pick at least one more product to compare.`;
  if (count > MAX_COMPARE) return `You can compare up to ${MAX_COMPARE} products at a time.`;
  return null;
}

// Builds the address of the comparison page for these products, each in its
// color/size when one is given (so the Black one shows the Black photo and price)
export function compareHref(
  ids: number[],
  colors: (string | null | undefined)[] = [],
  sizes: (string | null | undefined)[] = [],
): string {
  const list = (values: (string | null | undefined)[]) =>
    ids.map((_, index) => encodeURIComponent(values[index] ?? '')).join(',');
  let href = `/compare?ids=${ids.join(',')}`;
  if (colors.some(Boolean)) href += `&colors=${list(colors)}`;
  if (sizes.some(Boolean)) href += `&sizes=${list(sizes)}`;
  return href;
}
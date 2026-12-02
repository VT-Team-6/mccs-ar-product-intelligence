import { Image } from 'expo-image';
import * as Print from 'expo-print';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { productQrUrl, type Product } from '@/api/products';
import { getProductBarcodes, saveProductBarcode, type ProductBarcode } from '@/api/variants';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Brand, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Props = {
  product: Product;
  visible: boolean;
  onClose: () => void;
  // Whether this staff member can change the barcodes (the same people who
  // can edit the product); everyone else sees them read-only
  canEdit?: boolean;
};

type Page = 'qr' | 'barcode';

// The QR & Barcode popup. The switch at the top only picks which page shows:
// the product's QR code (to print), or the store barcodes printed on it, one
// per color (shoes) or size (coffee, shampoo). Both kinds of code work when
// scanned.
export function QrCodeModal({ product, visible, onClose, canEdit = false }: Props) {
  const [page, setPage] = useState<Page>('qr');
  const theme = useTheme();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.backdrop} onPress={onClose}>
          {/* The empty onPress stops taps on the card from closing the popup */}
          <Pressable onPress={() => {}} style={styles.cardWrap}>
            <ThemedView style={styles.card}>
              <ThemedText type="smallBold" style={styles.centered}>
                {product.name}
              </ThemedText>

              {/* Which page to show; both codes stay in use */}
              <View style={[styles.switch, { backgroundColor: theme.backgroundElement }]}>
                {(['qr', 'barcode'] as const).map((option) => (
                  <Pressable
                    key={option}
                    onPress={() => setPage(option)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: page === option }}
                    style={[styles.switchOption, page === option && { backgroundColor: theme.background }]}>
                    <ThemedText
                      type="smallBold"
                      themeColor={page === option ? 'text' : 'textSecondary'}>
                      {option === 'qr' ? 'QR Code' : 'Barcode'}
                    </ThemedText>
                  </Pressable>
                ))}
              </View>

              {page === 'qr' ? (
                <QrPage product={product} />
              ) : (
                <BarcodePage product={product} canEdit={canEdit} visible={visible} />
              )}

              <Pressable
                onPress={onClose}
                style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
                {/* Red marks it as the way out */}
                <ThemedView type="backgroundElement" style={styles.buttonView}>
                  <ThemedText type="smallBold" style={{ color: theme.danger }}>
                    Close
                  </ThemedText>
                </ThemedView>
              </Pressable>
            </ThemedView>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// The product's QR code and a Print button
function QrPage({ product }: { product: Product }) {
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qrUrl = productQrUrl(product.product_id);

  async function printLabel() {
    setPrinting(true);
    setError(null);
    try {
      const html = labelHtml(product, await imageAsDataUrl(qrUrl));
      if (Platform.OS === 'web') {
        printInBrowser(html);
      } else {
        await Print.printAsync({ html });
      }
    } catch {
      setError('Could not print the QR code.');
    } finally {
      setPrinting(false);
    }
  }

  return (
    <>
      <Image source={{ uri: qrUrl }} style={styles.qr} contentFit="contain" />
      <ThemedText type="small" themeColor="textSecondary">
        Product ID {product.product_id}
      </ThemedText>

      {error && <ThemedText type="small">{error}</ThemedText>}

      <Pressable
        onPress={printLabel}
        disabled={printing}
        style={({ pressed }) => [styles.button, (pressed || printing) && styles.pressed]}>
        <ThemedView type="backgroundElement" style={styles.buttonView}>
          <ThemedText type="smallBold" style={styles.blueText}>
            {printing ? 'Preparing…' : 'Print'}
          </ThemedText>
        </ThemedView>
      </Pressable>
    </>
  );
}

// The store barcode(s) of each color/size (or of the product), typed from the
// numbers printed under the bars. One Save at the bottom saves every row that
// changed.
function BarcodePage({ product, canEdit, visible }: { product: Product; canEdit: boolean; visible: boolean }) {
  const theme = useTheme();
  const [rows, setRows] = useState<ProductBarcode[] | null>(null);
  // What's typed in each row, by rowKey
  const [texts, setTexts] = useState<Record<string, string>>({});
  // A problem with one row, by rowKey
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const fill = (loaded: ProductBarcode[]) => {
    setRows(loaded);
    setTexts(Object.fromEntries(loaded.map((row) => [rowKey(row), shownBarcodes(row.barcodes)])));
  };

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoadError(null);
    setSaved(false);
    setRowErrors({});
    getProductBarcodes(product.product_id)
      .then((loaded) => !cancelled && fill(loaded))
      .catch((problem) => !cancelled && setLoadError(problem instanceof Error ? problem.message : 'Could not load the barcodes.'));
    return () => {
      cancelled = true;
    };
  }, [product.product_id, visible]);

  if (loadError) return <ThemedText type="small">{loadError}</ThemedText>;
  if (!rows) return <ActivityIndicator style={styles.loading} />;

  const changedRows = rows.filter(
    (row) => typedBarcodes(texts[rowKey(row)] ?? '') !== typedBarcodes(shownBarcodes(row.barcodes)),
  );

  // Saves each changed row; a row with a problem keeps what was typed and says why
  const saveAll = async () => {
    if (!changedRows.length || saving) return;
    setSaving(true);
    setSaved(false);
    const errors: Record<string, string> = {};
    let latest: ProductBarcode[] | null = null;
    for (const row of changedRows) {
      try {
        latest = await saveProductBarcode(product.product_id, row, texts[rowKey(row)] ?? '');
      } catch (problem) {
        errors[rowKey(row)] = problem instanceof Error ? problem.message : 'Could not save the barcode.';
      }
    }
    if (latest) {
      const fresh = latest;
      setRows(fresh);
      // Rows that saved show the saved numbers; rows with a problem keep what was typed
      setTexts((current) =>
        Object.fromEntries(
          fresh.map((row) => [
            rowKey(row),
            errors[rowKey(row)] ? current[rowKey(row)] ?? '' : shownBarcodes(row.barcodes),
          ]),
        ),
      );
    }
    setRowErrors(errors);
    setSaved(Object.keys(errors).length === 0);
    setSaving(false);
  };

  return (
    <>
      <ScrollView style={styles.barcodeList} contentContainerStyle={styles.barcodeListContent} keyboardShouldPersistTaps="handled">
        <ThemedText type="small" themeColor="textSecondary">
          {canEdit
            ? 'Type the numbers printed under the bars, with commas between more than one. Scanning any of them opens this product.'
            : 'Scanning one of these barcodes opens this product.'}
        </ThemedText>
        {rows.map((row) => {
          const key = rowKey(row);
          return (
            <View key={key} style={styles.barcodeRow}>
              <ThemedText type="smallBold">{row.label}</ThemedText>
              {canEdit ? (
                <TextInput
                  value={texts[key] ?? ''}
                  onChangeText={(value) => {
                    setTexts((current) => ({ ...current, [key]: value }));
                    setSaved(false);
                    setRowErrors(({ [key]: _gone, ...rest }) => rest);
                  }}
                  placeholder="No barcode yet"
                  placeholderTextColor={theme.textSecondary}
                  // Digits plus a comma, for more than one barcode
                  keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
                  autoCorrect={false}
                  autoCapitalize="none"
                  returnKeyType="done"
                  // One line, so the numbers sit centered; a long list scrolls sideways
                  maxLength={200}
                  style={[styles.barcodeInput, { color: theme.text, backgroundColor: theme.backgroundElement }]}
                />
              ) : (
                <ThemedText type="small" themeColor="textSecondary">
                  {shownBarcodes(row.barcodes) || 'No barcode yet'}
                </ThemedText>
              )}
              {rowErrors[key] && (
                <ThemedText type="small" style={{ color: theme.danger }}>
                  {rowErrors[key]}
                </ThemedText>
              )}
            </View>
          );
        })}
      </ScrollView>

      {saved && (
        <ThemedText type="small" style={{ color: Brand.success }}>
          Saved
        </ThemedText>
      )}

      {canEdit && (
        // Always there; dimmed until something changes
        <Pressable
          onPress={() => void saveAll()}
          disabled={saving || changedRows.length === 0}
          accessibilityRole="button"
          accessibilityState={{ disabled: saving || changedRows.length === 0 }}
          style={({ pressed }) => [
            styles.button,
            (pressed || saving || changedRows.length === 0) && styles.pressed,
          ]}>
          <ThemedView type="backgroundElement" style={styles.buttonView}>
            {saving ? (
              <ActivityIndicator color={Brand.blue} />
            ) : (
              <ThemedText type="smallBold" style={styles.blueText}>
                Save
              </ThemedText>
            )}
          </ThemedView>
        </Pressable>
      )}
    </>
  );
}

function rowKey(row: { color: string | null; size: string | null }): string {
  return `${row.color ?? ''}|${row.size ?? ''}`;
}

// "0764302290209" is shown as the 12-digit UPC printed on the product, and
// more than one as "764302290209, 764302290216"
function shownBarcodes(barcodes: string[] | undefined): string {
  return (barcodes ?? [])
    .map((barcode) => (barcode.length === 13 && barcode.startsWith('0') ? barcode.slice(1) : barcode))
    .join(', ');
}

// What was typed, tidied for comparing: "1 2, 3" and "12,3" are the same
function typedBarcodes(text: string): string {
  return text
    .split(/[,;\n]+/)
    .map((part) => part.replace(/\s/g, ''))
    .filter(Boolean)
    .join(',');
}

// Downloads an image and turns it into text that can be placed directly inside the label.
// That way the printer doesn't need to reach the backend itself.
async function imageAsDataUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not load the QR code');
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Could not read the QR code'));
    reader.readAsDataURL(blob);
  });
}

// Product names can contain characters like " and <, which need to be made safe for HTML
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// The printed label: the QR code with the product name and ID under it
function labelHtml(product: Product, qrDataUrl: string): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      body { font-family: -apple-system, Helvetica, Arial, sans-serif; text-align: center; margin: 24px; }
      img { width: 60mm; height: 60mm; }
      .name { font-size: 14pt; font-weight: 600; margin-top: 8px; }
      .id { font-size: 10pt; color: #555; margin-top: 4px; }
    </style>
  </head>
  <body>
    <img src="${qrDataUrl}" />
    <div class="name">${escapeHtml(product.name)}</div>
    <div class="id">Product ID ${product.product_id}</div>
  </body>
</html>`;
}

// In a browser, the label is loaded into a hidden frame and that frame is printed
function printInBrowser(html: string) {
  const frame = document.createElement('iframe');
  frame.style.position = 'fixed';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);

  const frameWindow = frame.contentWindow;
  if (!frameWindow) throw new Error('Could not open the print view');
  frameWindow.document.open();
  frameWindow.document.write(html);
  frameWindow.document.close();
  frameWindow.onafterprint = () => frame.remove();

  // Give the browser a moment to draw the QR code before printing
  setTimeout(() => {
    frameWindow.focus();
    frameWindow.print();
  }, 250);
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  cardWrap: {
    width: '100%',
    alignItems: 'center',
  },
  switch: {
    flexDirection: 'row',
    alignSelf: 'stretch',
    borderRadius: Radius.medium,
    padding: Spacing.half,
  },
  switchOption: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: Spacing.two,
    borderRadius: Radius.medium - 2,
  },
  loading: {
    marginVertical: Spacing.four,
  },
  barcodeList: {
    alignSelf: 'stretch',
    maxHeight: 360,
  },
  barcodeListContent: {
    gap: Spacing.three,
  },
  barcodeRow: {
    gap: Spacing.one,
  },
  barcodeInput: {
    height: 44,
    borderRadius: Radius.small,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
  },
  // Same gray buttons as the rest of the screen; the text color says what they do
  blueText: {
    color: Brand.blue,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  card: {
    alignItems: 'center',
    gap: Spacing.two,
    padding: Spacing.four,
    borderRadius: Spacing.four,
    width: 340,
    maxWidth: '100%',
  },
  centered: {
    textAlign: 'center',
  },
  qr: {
    width: 220,
    height: 220,
    backgroundColor: '#ffffff',
    borderRadius: Spacing.two,
  },
  button: {
    alignSelf: 'stretch',
  },
  buttonView: {
    alignItems: 'center',
    paddingVertical: Spacing.two + Spacing.half,
    borderRadius: Spacing.three,
  },
  pressed: {
    opacity: 0.6,
  },
});
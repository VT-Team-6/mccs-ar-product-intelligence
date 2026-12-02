import { CameraView, scanFromURLAsync, useCameraPermissions } from "expo-camera";
import { useRouter, type Href } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";

import { useAuth } from "@/auth/AuthContext";
import { Brand, MaxContentWidth, Radius, Spacing } from "@/constants/theme";
import { useStore } from "@/store/StoreContext";
import { lookUpScannedCode, makeMissCounter, SCAN_TYPES, scannedProductHref } from "@/utils/scanned-product";

// Dark sheet and overlay colors stay the same in light and dark mode, like a
// camera app: the camera is always the background.
const SHEET = "#1C1D20";
const SHADE = "rgba(0,0,0,0.55)";
const FRAME_RADIUS = Radius.medium + 4;

// An SVG path for a rectangle with rounded corners (the hole in the shade)
function roundedRect(x: number, y: number, w: number, h: number, r: number): string {
  return [
    `M${x + r} ${y}`,
    `H${x + w - r}`,
    `A${r} ${r} 0 0 1 ${x + w} ${y + r}`,
    `V${y + h - r}`,
    `A${r} ${r} 0 0 1 ${x + w - r} ${y + h}`,
    `H${x + r}`,
    `A${r} ${r} 0 0 1 ${x} ${y + h - r}`,
    `V${y + r}`,
    `A${r} ${r} 0 0 1 ${x + r} ${y}`,
    "Z",
  ].join(" ");
}

// The full-screen scanner, opened from the Home search bar. It reads our QR
// codes and the store barcodes printed on products (UPC/EAN), on its own as
// soon as one is inside the frame. The round button is a backup: it takes a
// photo and reads the code from that instead.
export default function ScanScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const { store } = useStore();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);

  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Ignores further detections while one is being looked up
  const handling = useRef(false);
  // Quiet about passing misreads while scanning on its own (see makeMissCounter)
  const keepsMissing = useRef(makeMissCounter());

  // A wide frame that fits a QR code and a long barcode alike
  const frameWidth = Math.min(width * 0.82, 320);
  const frameHeight = Math.round(frameWidth * 0.7);
  const frameLeft = (width - frameWidth) / 2;
  // The frame sits a little above the middle, clear of the sheet below
  const squareTop = Math.max(insets.top + Spacing.six, (height - frameHeight) / 2 - 80);

  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  // manual: the button was pressed, so the result is always shown. Scanning on
  // its own only speaks up about a code it keeps reading.
  const open = async (code: string, manual = false) => {
    if (handling.current) return;
    handling.current = true;
    if (manual) {
      setBusy(true);
      setProblem(null);
    }
    const result = await lookUpScannedCode(code, {
      signedIn: !!user,
      storeId: store?.store_id,
    });
    if (result.ok) {
      // Replace the scanner, so Back from the product returns to Home. A
      // barcode opens on its color/size; if that can't be picked, the product
      // page just opens on the product.
      router.replace(scannedProductHref(result, "/") as Href);
      return;
    }
    setBusy(false);
    if (manual || keepsMissing.current(code)) {
      setProblem(result.message);
      // A pause so the same unknown code isn't reported again straight away
      setTimeout(() => {
        handling.current = false;
      }, 1500);
      return;
    }
    // A passing misread: keep scanning, quietly
    setTimeout(() => {
      handling.current = false;
    }, 250);
  };

  // Backup for when scanning on its own doesn't catch the code
  const scanFromPhoto = async () => {
    if (handling.current || !camera.current) return;
    setProblem(null);
    setBusy(true);
    try {
      const photo = await camera.current.takePictureAsync({ quality: 0.6 });
      const found = await scanFromURLAsync(photo.uri, [...SCAN_TYPES]);
      if (found.length > 0) {
        setBusy(false);
        await open(found[0].data, true);
        return;
      }
      setProblem("No code found. Fit the QR code or barcode inside the frame and hold steady.");
    } catch {
      setProblem("Couldn't take a photo. Try again.");
    }
    setBusy(false);
  };

  const granted = permission?.granted === true;

  return (
    <View style={styles.screen}>
      {granted && (
        <CameraView
          ref={camera}
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: [...SCAN_TYPES] }}
          onBarcodeScanned={busy ? undefined : ({ data }) => void open(data)}
        />
      )}

      {/* Darkens everything around the frame. The see-through hole has the
          same rounded corners as the frame, so no light shows outside them. */}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width={width} height={height}>
          <Path
            fill={SHADE}
            fillRule="evenodd"
            d={`M0 0H${width}V${height}H0Z ${roundedRect(frameLeft, squareTop, frameWidth, frameHeight, FRAME_RADIUS)}`}
          />
        </Svg>
        <View
          style={[
            styles.square,
            { left: frameLeft, top: squareTop, width: frameWidth, height: frameHeight },
          ]}
        />
      </View>

      {/* The round scan button, above the sheet */}
      {granted && (
        <View style={styles.shutterRow} pointerEvents="box-none">
          <Pressable
            onPress={scanFromPhoto}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Scan the code"
            style={({ pressed }) => [styles.shutter, (pressed || busy) && styles.shutterPressed]}
          >
            {busy ? (
              <ActivityIndicator color={Brand.red} />
            ) : (
              <SymbolView
                name={{ ios: "barcode.viewfinder", android: "barcode_scanner", web: "barcode_scanner" }}
                size={34}
                tintColor={Brand.red}
              />
            )}
          </Pressable>
        </View>
      )}

      {/* Instructions sheet */}
      <View style={[styles.sheet, { paddingBottom: insets.bottom + Spacing.four }]}>
        {/* Same width as the rest of the app, so it isn't stretched on a wide window */}
        <View style={styles.sheetInner}>
        <View style={styles.sheetTop}>
          <Text style={styles.sheetTitle}>Scan product</Text>
          <Pressable
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel="Close the scanner"
            hitSlop={8}
            style={({ pressed }) => [styles.close, pressed && styles.closePressed]}
          >
            <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={20} tintColor="#ffffff" />
          </Pressable>
        </View>

        {!permission ? (
          <Text style={styles.sheetText}>Starting the camera…</Text>
        ) : !granted ? (
          <>
            <Text style={styles.sheetText}>
              {permission.canAskAgain
                ? "Allow camera access to scan product QR codes and barcodes."
                : "Camera access is turned off. Turn it on in Settings to scan product QR codes and barcodes."}
            </Text>
            <Pressable
              onPress={() => (permission.canAskAgain ? requestPermission() : Linking.openSettings())}
              style={({ pressed }) => [styles.allow, pressed && styles.closePressed]}
            >
              <Text style={styles.allowText}>{permission.canAskAgain ? "Allow camera" : "Open Settings"}</Text>
            </Pressable>
          </>
        ) : busy ? (
          <Text style={styles.sheetText}>Finding the product…</Text>
        ) : problem ? (
          <Text style={[styles.sheetText, styles.problem]}>{problem}</Text>
        ) : (
          <Text style={styles.sheetText}>
            Point your camera at a product's QR code or barcode. It scans on its own, or tap the button.
          </Text>
        )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#000000",
  },
  square: {
    position: "absolute",
    borderWidth: 4,
    borderColor: "#ffffff",
    borderRadius: FRAME_RADIUS,
  },
  shutterRow: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 190,
    alignItems: "center",
  },
  shutter: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 4,
    borderColor: "rgba(255,255,255,0.45)",
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  shutterPressed: {
    opacity: 0.75,
    transform: [{ scale: 0.95 }],
  },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: SHEET,
    borderTopLeftRadius: Radius.medium + 8,
    borderTopRightRadius: Radius.medium + 8,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.four,
    gap: Spacing.two,
  },
  sheetTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sheetTitle: {
    color: "#ffffff",
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
  },
  sheetText: {
    color: "rgba(255,255,255,0.85)",
    fontSize: 15,
    lineHeight: 21,
  },
  problem: {
    color: Brand.dangerOnDark,
  },
  sheetInner: {
    width: "100%",
    maxWidth: MaxContentWidth,
    alignSelf: "center",
    gap: Spacing.two,
  },
  close: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  closePressed: {
    opacity: 0.6,
  },
  // Full width, the same height as the other main buttons (AppButton)
  allow: {
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 50,
    marginTop: Spacing.one,
    paddingHorizontal: Spacing.four,
    borderRadius: Radius.medium,
    backgroundColor: Brand.red,
  },
  allowText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "700",
  },
});

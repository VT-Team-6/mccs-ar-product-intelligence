import EmailVerification from "@/components/authentication/EmailVerification";
import LoginForm from "@/components/authentication/LoginForm";
import PasswordReset from "@/components/authentication/PasswordReset";
import RegisterForm from "@/components/authentication/RegisterForm";
import { Brand, Colors, Spacing } from "@/constants/theme";
import { useEffect, useRef, useState } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useTheme } from "@/hooks/use-theme";

// Sign in, create account, reset password and verify email all sit under the
// same navy MCCS header as Home, with the form in a card below.
export default function AuthScreen() {
  const [authMode, setAuthMode] = useState<
    "login" | "register" | "verify" | "passwordReset"
  >("login");
  const theme = useTheme();
  const [verificationEmail, setVerificationEmail] = useState<string>("");

  // While typing, the field being typed in is scrolled up to just under the
  // header, so the keyboard never covers it (the password most of all).
  // KeyboardAvoidingView makes room for the keyboard on iPhone and Android.
  const scrollRef = useRef<ScrollView>(null);
  const formRef = useRef<View>(null);
  useEffect(() => {
    const showFocused = () => {
      const field = TextInput.State.currentlyFocusedInput();
      const form = formRef.current;
      if (!field || !form) return;
      field.measureLayout(
        form,
        (_x, y) => scrollRef.current?.scrollTo({ y: Math.max(y - LABEL_ROOM, 0), animated: true }),
        () => {},
      );
    };
    // iPhone sends this again when Next moves to the password
    const shown = Keyboard.addListener("keyboardDidShow", () => setTimeout(showFocused, 50));
    return () => shown.remove();
  }, []);

  function toVerification(email: string) {
    setVerificationEmail(email);
    setAuthMode("verify");
  }

  return (
    // A light grey page in light mode, the app's black page in dark mode
    <View style={[styles.container, { backgroundColor: theme === Colors.dark ? theme.background : PAGE_LIGHT }]}>
      <View style={styles.header}>
        <SafeAreaView edges={["top"]} style={styles.headerInner}>
          <Text style={styles.wordmark}>MCCS</Text>
          <Text style={styles.tagline}>PRODUCT INTELLIGENCE</Text>
        </SafeAreaView>
      </View>
      <View style={styles.redStripe} />

      <KeyboardAvoidingView style={styles.container} behavior="padding">
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          // Only scrolls when it doesn't fit (a small phone, or the keyboard is up)
          alwaysBounceVertical={false}
        >
          <View ref={formRef} collapsable={false}>
            {authMode === "verify" ? (
              <EmailVerification
                email={verificationEmail}
                onBackToLogin={() => setAuthMode("login")}
              />
            ) : authMode === "register" ? (
              <RegisterForm
                onBackToLogin={() => setAuthMode("login")}
                onToVerification={toVerification}
              />
            ) : authMode === "passwordReset" ? (
              <PasswordReset onBack={() => setAuthMode("login")} />
            ) : (
              <LoginForm
                onToRegistration={() => setAuthMode("register")}
                onToVerification={toVerification}
                onToPasswordReset={() => setAuthMode("passwordReset")}
              />
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const PAGE_LIGHT = "#F5F6F8";
// Room above a field for its label when it is scrolled up for the keyboard
const LABEL_ROOM = 40;

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    backgroundColor: Brand.navy,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
  },
  headerInner: {
    width: "100%",
    maxWidth: 420,
    alignSelf: "center",
    paddingTop: Spacing.three,
  },
  wordmark: {
    color: "#ffffff",
    fontSize: 28,
    lineHeight: 32,
    fontWeight: "900",
    letterSpacing: 4,
  },
  tagline: {
    color: "rgba(255,255,255,0.75)",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.6,
  },
  redStripe: {
    height: 4,
    backgroundColor: Brand.red,
  },
  content: {
    // Every card starts at the same spot under the header, so switching
    // between sign in, create account, reset and verify doesn't jump around
    // (centering left the shorter cards floating low on the page)
    flexGrow: 1,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.four,
    paddingBottom: Spacing.three,
  },
});

import EmailVerification from "@/components/authentication/EmailVerification";
import LoginForm from "@/components/authentication/LoginForm";
import PasswordReset from "@/components/authentication/PasswordReset";
import RegisterForm from "@/components/authentication/RegisterForm";
import { Brand, Spacing } from "@/constants/theme";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

// Sign in, create account, reset password and verify email all sit under the
// same navy MCCS header as Home, with the form in a white card below.
export default function AuthScreen() {
  const [authMode, setAuthMode] = useState<
    "login" | "register" | "verify" | "passwordReset"
  >("login");
  const [verificationEmail, setVerificationEmail] = useState<string>("");

  function toVerification(email: string) {
    setVerificationEmail(email);
    setAuthMode("verify");
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <SafeAreaView edges={["top"]} style={styles.headerInner}>
          <Text style={styles.wordmark}>MCCS</Text>
          <Text style={styles.tagline}>PRODUCT INTELLIGENCE</Text>
        </SafeAreaView>
      </View>
      <View style={styles.redStripe} />

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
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
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F5F6F8",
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
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.five,
  },
});

import { useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";

import { useAuth } from "@/auth/AuthContext";
import { signInWithRedirect } from "aws-amplify/auth";
import { authStyles } from "@/components/authentication/auth-styles";

type LoginProps = {
  onToRegistration: () => void;
  onToVerification: (email: string) => void;
  onToPasswordReset: () => void;
};

export default function LoginForm({
  onToRegistration,
  onToVerification,
  onToPasswordReset,
}: LoginProps) {
  const { signIn, continueAsGuest } = useAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleLogin() {
    try {
      setError("");
      setLoading(true);
      const result = await signIn(email.trim(), password);
      if (result.nextStep.signInStep === "CONFIRM_SIGN_UP") {
        onToVerification(email.trim());
      }
    } catch (err) {
      console.error(err);
      setError("Incorrect email or password.");
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleLogin() {
    try {
      await signInWithRedirect({ provider: "Google" });
    } catch (err) {
      setError("Google sign-in failed.");
      console.error("Google sign-in failed:", err);
    }
  }

  return (
    <View style={styles.card}>
      <View style={styles.logoPlaceholder}>
        <Image
          source={require("@/assets/images/chesty.png")}
          style={styles.logoImage}
          accessibilityLabel="Chesty"
        />
      </View>

      <Text style={styles.title}>MCCS Product Intelligence</Text>
      <Text style={styles.subtitle}>
        Sign in to save preferences and history
      </Text>

      <Pressable style={styles.secondaryButton} onPress={handleGoogleLogin}>
        <Text style={styles.secondaryButtonText} onPress={handleGoogleLogin}>
          ▢ Continue with Google
        </Text>
      </Pressable>

      <View style={styles.dividerContainer}>
        <View style={styles.divider} />
        <Text style={styles.dividerText}>OR</Text>
        <View style={styles.divider} />
      </View>

      <Text style={styles.label}>Username or email</Text>
      <TextInput
        style={styles.input}
        placeholder="username@example.com"
        placeholderTextColor="#999999"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
      />

      <Text style={styles.label}>Password</Text>
      <TextInput
        style={styles.input}
        placeholder="••••••••"
        placeholderTextColor="#999999"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
      />

      <Pressable style={styles.forgotPassword} onPress={onToPasswordReset}>
        <Text style={styles.forgotPasswordText}>Forgot password?</Text>
      </Pressable>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Pressable
        style={[styles.primaryButton, loading && styles.disabledButton]}
        onPress={handleLogin}
        disabled={loading}
      >
        {loading ? (
          <ActivityIndicator color="#ffffff" />
        ) : (
          <Text style={styles.primaryButtonText}>Sign in</Text>
        )}
      </Pressable>

      <View style={styles.switchContainer}>
        <Text style={styles.switchText}>No account? </Text>

        <Pressable onPress={onToRegistration}>
          <Text style={styles.switchLink}>Create one</Text>
        </Pressable>
      </View>

      <View style={styles.guestSection}>
        <Pressable
          style={[styles.secondaryButton, loading && styles.disabledButton]}
          accessibilityRole="button"
          disabled={loading}
          onPress={continueAsGuest}
        >
          <Text style={styles.secondaryButtonText}>
            Continue without signing in
          </Text>
        </Pressable>

        <Text style={styles.guestDescription}>
          Scanning works signed out. History and likes do not.
        </Text>
      </View>
    </View>
  );
}

// Shared with the other sign-in screens (auth-styles.ts)
const styles = authStyles;

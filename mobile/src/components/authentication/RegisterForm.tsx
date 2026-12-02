import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";

import { signUp } from "aws-amplify/auth";
import { makeAuthStyles } from "@/components/authentication/auth-styles";

import { useTheme } from "@/hooks/use-theme";

type RegisterProps = {
  onBackToLogin: () => void;
  onToVerification: (email: string) => void;
};

export default function RegisterForm({
  onBackToLogin,
  onToVerification,
}: RegisterProps) {
  const theme = useTheme();
  // Shared with the other sign-in screens (auth-styles.ts); follows light/dark mode
  const styles = useMemo(() => makeAuthStyles(theme), [theme]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleRegister() {
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    try {
      setError("");
      setLoading(true);

      const result = await signUp({
        username: email.trim(),
        password,
        options: {
          userAttributes: {
            email: email.trim(),
          },
        },
      });

      onToVerification(email.trim());
    } catch (err) {
      console.error(err);
      setError("Unable to create account.");
    } finally {
      setLoading(false);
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

      <Text style={styles.title}>Create your account</Text>

      <Text style={styles.subtitle}>
        Save preferences, history, and liked products
      </Text>

      <Text style={styles.label}>Email</Text>
      <TextInput
        style={styles.input}
        placeholder="username@example.com"
        placeholderTextColor={theme.textSecondary}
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
        placeholderTextColor={theme.textSecondary}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
      />

      <Text style={styles.label}>Confirm password</Text>
      <TextInput
        style={styles.input}
        placeholder="••••••••"
        placeholderTextColor={theme.textSecondary}
        value={confirmPassword}
        onChangeText={setConfirmPassword}
        secureTextEntry
      />

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Pressable
        style={[styles.primaryButton, loading && styles.disabledButton]}
        onPress={handleRegister}
        disabled={loading}
      >
        {loading ? (
          <ActivityIndicator color="#ffffff" />
        ) : (
          <Text style={styles.primaryButtonText}>Create account</Text>
        )}
      </Pressable>

      <View style={styles.switchContainer}>
        <Text style={styles.switchText}>Already have an account? </Text>

        <Pressable onPress={onBackToLogin}>
          <Text style={styles.switchLink}>Sign in</Text>
        </Pressable>
      </View>
    </View>
  );
}


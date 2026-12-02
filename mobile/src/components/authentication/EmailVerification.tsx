import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  Text,
  View,
} from "react-native";
import { resendSignUpCode } from "aws-amplify/auth";
import { authStyles } from "@/components/authentication/auth-styles";

type VerifyProps = {
  email: string;
  onBackToLogin: () => void;
};

export default function EmailVerification({
  email,
  onBackToLogin,
}: VerifyProps) {
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function handleResend() {
    try {
      setLoading(true);
      setMessage("");
      setError("");

      await resendSignUpCode({
        username: email,
      });

      setMessage("Verification email sent.");
    } catch (err) {
      console.error(err);
      setError("Unable to resend verification email.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <View style={styles.container}>
      <View style={styles.card}>
        <Text style={styles.title}>Verify your email</Text>

        <Text style={styles.description}>We sent a verification email to:</Text>

        <Text style={styles.email}>{email}</Text>

        <Text style={styles.description}>
          Click the verification link in the email, then return here and sign
          in.
        </Text>

        {message ? <Text style={styles.success}>{message}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}

        <Pressable
          style={[styles.primaryButton, loading && styles.disabled]}
          onPress={handleResend}
          disabled={loading}
        >
          {loading ? (
            <ActivityIndicator color="#ffffff" />
          ) : (
            <Text style={styles.primaryButtonText}>
              Resend verification email
            </Text>
          )}
        </Pressable>

        <Pressable style={styles.secondaryButton} onPress={onBackToLogin}>
          <Text style={styles.secondaryButtonText}>Back to sign in</Text>
        </Pressable>
      </View>
    </View>
  );
}

// Shared with the other sign-in screens (auth-styles.ts)
const styles = authStyles;

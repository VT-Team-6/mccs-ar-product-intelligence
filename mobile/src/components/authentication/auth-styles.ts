import { StyleSheet } from 'react-native';

import { Brand, Colors, Radius, Spacing } from '@/constants/theme';

// One look for every sign-in screen (sign in, create account, reset password,
// verify email), matching the rest of the app: a bordered card, red main
// button, navy outline buttons and navy links. See UI_STANDARDS.md.
// Follows light/dark mode like the rest of the app: in dark mode the card is
// dark and navy text becomes the theme's light link blue so it stays readable.
export const makeAuthStyles = (theme: (typeof Colors)['light' | 'dark']) => {
  const INK = theme.text;
  const MUTED = theme.textSecondary;
  const LINE = theme.border;
  const NAVY = theme.link;
  return StyleSheet.create({
    // The outer box of each form
    card: {
      width: '100%',
      maxWidth: 420,
      alignSelf: 'center',
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: LINE,
      borderRadius: Radius.large,
      padding: Spacing.four,
    },
    // Email verification wraps its card in one more box
    container: {
      width: '100%',
    },

    // Chesty at the top of sign in and create account
    logoPlaceholder: {
      width: 56,
      height: 56,
      alignSelf: 'center',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: Spacing.two,
    },
    logoImage: {
      width: 56,
      height: 56,
      resizeMode: 'contain',
    },
    logoText: {
      fontSize: 10,
      color: MUTED,
    },

    title: {
      fontSize: 22,
      lineHeight: 28,
      fontWeight: '800',
      textAlign: 'center',
      color: NAVY,
    },
    subtitle: {
      marginTop: Spacing.one,
      marginBottom: Spacing.three,
      fontSize: 14,
      lineHeight: 20,
      textAlign: 'center',
      color: MUTED,
    },
    description: {
      marginTop: Spacing.two,
      fontSize: 14,
      lineHeight: 20,
      textAlign: 'center',
      color: MUTED,
    },
    email: {
      marginTop: Spacing.one,
      fontSize: 15,
      fontWeight: '700',
      textAlign: 'center',
      color: INK,
    },

    label: {
      fontSize: 11,
      lineHeight: 16,
      fontWeight: '800',
      letterSpacing: 1.2,
      textTransform: 'uppercase',
      color: NAVY,
      marginBottom: Spacing.one,
    },
    input: {
      height: 48,
      borderWidth: 1,
      borderColor: LINE,
      borderRadius: Radius.medium,
      backgroundColor: theme.card,
      color: INK,
      paddingHorizontal: Spacing.three,
      marginBottom: Spacing.three,
      fontSize: 16,
    },

    forgotPassword: {
      alignSelf: 'flex-end',
      marginTop: -Spacing.two,
      marginBottom: Spacing.three,
    },
    forgotPasswordText: {
      fontSize: 13,
      fontWeight: '700',
      color: NAVY,
    },

    error: {
      fontSize: 14,
      color: theme.danger,
      marginBottom: Spacing.two,
    },
    success: {
      marginTop: Spacing.two,
      fontSize: 14,
      fontWeight: '700',
      textAlign: 'center',
      color: theme.success,
    },

    // Red, the one main action (same as AppButton primary)
    primaryButton: {
      minHeight: 50,
      marginTop: Spacing.two,
      borderRadius: Radius.medium,
      backgroundColor: Brand.red,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryButtonText: {
      color: '#ffffff',
      fontSize: 16,
      fontWeight: '700',
    },
    // Navy outline, for other actions (same as AppButton secondary)
    secondaryButton: {
      minHeight: 50,
      marginTop: Spacing.two,
      borderWidth: 1.5,
      borderColor: NAVY,
      borderRadius: Radius.medium,
      backgroundColor: theme.card,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // Google logo next to "Continue with Google"
    googleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.two,
    },
    secondaryButtonText: {
      fontSize: 15,
      fontWeight: '700',
      color: NAVY,
    },
    disabledButton: {
      opacity: 0.5,
    },
    disabled: {
      opacity: 0.5,
    },

    dividerContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      marginVertical: Spacing.three,
    },
    divider: {
      flex: 1,
      height: 1,
      backgroundColor: LINE,
    },
    dividerText: {
      marginHorizontal: Spacing.three,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 1.2,
      color: MUTED,
    },

    switchContainer: {
      flexDirection: 'row',
      justifyContent: 'center',
      marginTop: Spacing.three,
    },
    switchText: {
      fontSize: 14,
      color: MUTED,
    },
    switchLink: {
      fontSize: 14,
      fontWeight: '700',
      color: NAVY,
    },
    backText: {
      marginTop: Spacing.three,
      fontSize: 14,
      fontWeight: '700',
      textAlign: 'center',
      color: NAVY,
    },

    guestSection: {
      marginTop: Spacing.four,
      paddingTop: Spacing.three,
      borderTopWidth: 1,
      borderTopColor: LINE,
    },
  });
};

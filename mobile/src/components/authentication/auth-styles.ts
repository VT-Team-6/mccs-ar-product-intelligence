import { StyleSheet } from 'react-native';

import { Brand, Radius, Spacing } from '@/constants/theme';

// One look for every sign-in screen (sign in, create account, reset password,
// verify email), matching the rest of the app: a white bordered card on a
// light page, red main button, navy outline buttons and navy links.
// See UI_STANDARDS.md. Sign-in shows before the theme is known, so these
// stay light.
const INK = '#111418';
const MUTED = '#5B616B';
const LINE = '#E3E6EC';

export const authStyles = StyleSheet.create({
  // The outer box of each form
  card: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    backgroundColor: '#ffffff',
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
    width: 64,
    height: 64,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.two,
  },
  logoImage: {
    width: 64,
    height: 64,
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
    color: Brand.navy,
  },
  subtitle: {
    marginTop: Spacing.one,
    marginBottom: Spacing.four,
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
    color: Brand.navy,
    marginBottom: Spacing.one,
  },
  input: {
    height: 48,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: Radius.medium,
    backgroundColor: '#ffffff',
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
    color: Brand.navy,
  },

  error: {
    fontSize: 14,
    color: Brand.danger,
    marginBottom: Spacing.two,
  },
  success: {
    marginTop: Spacing.two,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
    color: Brand.success,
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
    borderColor: Brand.navy,
    borderRadius: Radius.medium,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: Brand.navy,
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
    color: Brand.navy,
  },
  backText: {
    marginTop: Spacing.three,
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
    color: Brand.navy,
  },

  guestSection: {
    marginTop: Spacing.four,
    paddingTop: Spacing.three,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  guestDescription: {
    marginTop: Spacing.two,
    textAlign: 'center',
    fontSize: 13,
    color: MUTED,
  },
});

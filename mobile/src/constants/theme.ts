/**
 * Below are the colors that are used in the app. The colors are defined in the light and dark mode.
 * There are many other ways to style your app. For example, [Nativewind](https://www.nativewind.dev/), [Tamagui](https://tamagui.dev/), [unistyles](https://reactnativeunistyles.vercel.app), etc.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Colors = {
  light: {
    text: '#000000',
    background: '#ffffff',
    backgroundElement: '#F0F0F3',
    backgroundSelected: '#E0E1E6',
    textSecondary: '#60646C',
    // Links and secondary actions: navy, so they match the MCCS header
    link: '#0C2340',
    // Cards: white with a thin border, like the MCCS store site
    card: '#ffffff',
    border: '#E3E6EC',
    // Status text: problems in red, good news in green
    danger: '#B3261E',
    success: '#1E7A46',
  },
  dark: {
    text: '#ffffff',
    background: '#000000',
    backgroundElement: '#212225',
    backgroundSelected: '#2E3135',
    textSecondary: '#B0B4BA',
    // Navy is too dark to read on black, so dark mode uses a light navy
    link: '#9DB8E6',
    card: '#16181B',
    border: '#2E3135',
    // Brighter in dark mode so they stay readable on black
    danger: '#FF6B6B',
    success: '#4ADE80',
  },
} as const;

// MCCS brand colors. Navy is the theme color of usmc-mccs.org, red is from
// the Marine Corps style guide. These stay the same in light and dark mode.
// See mobile/UI_STANDARDS.md for where each one is used.
export const Brand = {
  navy: '#0C2340',
  navyLight: '#16325A',
  red: '#940000',
  // A clear blue for "go" buttons next to a red Cancel/Exit, and sign-in
  blue: '#2F80ED',
  // Status colors for good / warning / problem messages
  success: '#1E7A46',
  warning: '#B26A00',
  danger: '#940000',
  // Readable red for errors on navy or the dark scan sheet
  dangerOnDark: '#FF8A8A',
} as const;

// Corner rounding, so cards and buttons look the same everywhere
export const Radius = {
  small: 8,
  medium: 14,
  large: 18,
  pill: 999,
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: {
    /** iOS `UIFontDescriptorSystemDesignDefault` */
    sans: 'system-ui',
    /** iOS `UIFontDescriptorSystemDesignSerif` */
    serif: 'ui-serif',
    /** iOS `UIFontDescriptorSystemDesignRounded` */
    rounded: 'ui-rounded',
    /** iOS `UIFontDescriptorSystemDesignMonospaced` */
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;
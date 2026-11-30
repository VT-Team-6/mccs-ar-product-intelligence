import { Platform, StyleSheet } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';

// The standard heart outline (24×24)
const HEART =
  'M12 20.5s-7.5-4.6-9.6-9.2C1 8.2 2.9 4.5 6.6 4.5c2.1 0 3.6 1.2 5.4 3.2 1.8-2 3.3-3.2 5.4-3.2 3.7 0 5.6 3.7 4.2 6.8-2.1 4.6-9.6 9.2-9.6 9.2z';

// The Likes heart: an outline when not saved, filled in red when saved.
// iPhone keeps the original ♡ / ♥ hearts; Android draws one, because its font
// makes ♡ look squashed and has no filled heart icon.
export function HeartIcon({ filled, size = 24, color }: { filled: boolean; size?: number; color?: string }) {
  const theme = useTheme();
  const tint = color ?? (filled ? theme.danger : theme.text);

  if (Platform.OS === 'ios') {
    return (
      <ThemedText type="subtitle" style={[styles.glyph, { color: tint }]}>
        {filled ? '♥' : '♡'}
      </ThemedText>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d={HEART} fill={filled ? tint : 'none'} stroke={tint} strokeWidth={2} strokeLinejoin="round" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  // The size the iPhone hearts always had
  glyph: {
    fontSize: 26,
    lineHeight: 30,
  },
});

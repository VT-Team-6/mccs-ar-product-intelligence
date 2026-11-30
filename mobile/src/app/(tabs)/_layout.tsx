import { Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import AppTabs from '@/components/app-tabs';
import { BottomTabInset } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

// The tab bar (Home, Products, Manage, Account)
export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  return (
    <View style={styles.fill}>
      <AppTabs />
      {/* Android's native tab bar can't draw a line above itself, so a thin
          gray line is laid on top of the bar's top edge (like the Target app).
          The bar is BottomTabInset tall plus the gesture bar below it. */}
      {Platform.OS === 'android' && (
        <View
          pointerEvents="none"
          style={[styles.line, { bottom: BottomTabInset + insets.bottom, backgroundColor: theme.border }]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  line: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth * 2,
  },
});

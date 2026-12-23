import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ErrorBoundaryProps } from "expo-router";
import { colors } from "@/lib/theme";

/**
 * What a render error shows instead of closing the app. Exported as the
 * router's ErrorBoundary. System fonts on purpose: this can render before the
 * custom fonts have loaded. The library is in SQLite, so nothing is lost and
 * "Try again" simply re-renders the screen.
 */
export default function CrashScreen({ retry }: ErrorBoundaryProps) {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.ink,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 32,
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        gap: 12,
      }}
    >
      <Text style={{ color: colors.fg, fontSize: 20, fontWeight: "700" }}>
        Something went wrong
      </Text>
      <Text style={{ color: colors.muted, fontSize: 15, textAlign: "center" }}>
        Your library is safe. Try again, and if it keeps happening, restart the
        app.
      </Text>
      <Pressable
        onPress={() => void retry()}
        accessibilityRole="button"
        style={{
          marginTop: 8,
          paddingVertical: 12,
          paddingHorizontal: 24,
          borderRadius: 999,
          backgroundColor: colors.accent,
        }}
      >
        <Text style={{ color: colors.ink, fontSize: 16, fontWeight: "700" }}>
          Try again
        </Text>
      </Pressable>
    </View>
  );
}

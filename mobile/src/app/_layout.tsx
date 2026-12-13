import "../../global.css";

import { PortalHost } from "@rn-primitives/portal";
import { DarkTheme, Stack, ThemeProvider } from "expo-router";
import * as NavigationBar from "expo-navigation-bar";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { Uniwind } from "uniwind";
import { Toaster } from "@/components/locus/toaster";
import { useLocusStore } from "@/store/useLocusStore";
import { COLORS } from "@/theme";

// The app is dark-only, like the desktop app
Uniwind.setTheme("dark");
void SystemUI.setBackgroundColorAsync(COLORS.background);
if (Platform.OS === "android") void NavigationBar.setStyle?.("dark");
SplashScreen.setOptions({ duration: 200, fade: true });

const NAV_THEME = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: COLORS.background,
    card: COLORS.sidebar,
    border: COLORS.border,
    text: COLORS.foreground,
    primary: COLORS.primary,
    notification: COLORS.focus,
  },
};

export default function RootLayout() {
  const init = useLocusStore((s) => s.init);
  const tick = useLocusStore((s) => s.tick);
  const refreshActivity = useLocusStore((s) => s.refreshActivity);
  const syncUsageFromOs = useLocusStore((s) => s.syncUsageFromOs);

  useEffect(() => {
    init();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        tick();
        void syncUsageFromOs().then(() => refreshActivity());
      }
    });
    return () => sub.remove();
  }, [init, tick, refreshActivity, syncUsageFromOs]);

  return (
    <ThemeProvider value={NAV_THEME}>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: COLORS.background } }} />
      <Toaster />
      <PortalHost />
    </ThemeProvider>
  );
}

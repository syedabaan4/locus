import "../../global.css";

import { PortalHost } from "@rn-primitives/portal";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import * as NavigationBar from "expo-navigation-bar";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect, useMemo } from "react";
import { AppState, Platform, View } from "react-native";
import { Uniwind } from "uniwind";
import { Toaster } from "@/components/locus/toaster";
import { Welcome } from "@/components/welcome/welcome";
import { useLocusStore } from "@/store/useLocusStore";
import { locusSyncClient } from "@/sync/client";
import { useUpdateStore } from "@/update/useUpdateStore";
import { DARK_COLORS, useResolvedTheme, useThemeColors } from "@/theme";

Uniwind.setTheme("dark");
void SystemUI.setBackgroundColorAsync(DARK_COLORS.background);
if (Platform.OS === "android") void NavigationBar.setStyle?.("dark");
SplashScreen.setOptions({ duration: 200, fade: true });

export default function RootLayout() {
  const init = useLocusStore((s) => s.init);
  const tick = useLocusStore((s) => s.tick);
  const onAppForeground = useLocusStore((s) => s.onAppForeground);
  const onAppBackground = useLocusStore((s) => s.onAppBackground);
  const refreshActivity = useLocusStore((s) => s.refreshActivity);
  const syncUsageFromOs = useLocusStore((s) => s.syncUsageFromOs);
  const ready = useLocusStore((s) => s.ready);
  const themeMode = useLocusStore((s) => s.settings.theme);
  const welcoming = useLocusStore((s) => s.welcomeStep !== null);

  const resolvedTheme = useResolvedTheme();
  const colors = useThemeColors();

  useEffect(() => {
    init();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        tick();
        onAppForeground();
        void syncUsageFromOs().then(() => refreshActivity());
        void locusSyncClient.onAppForeground();
        useUpdateStore.getState().onForeground();
        const { settings, welcomeStep } = useLocusStore.getState();
        if (settings.autoCheckUpdates && welcomeStep === null) useUpdateStore.getState().checkIfDue();
      } else if (state === "background") {
        onAppBackground();
      }
    });
    return () => sub.remove();
  }, [init, tick, onAppForeground, onAppBackground, refreshActivity, syncUsageFromOs]);

  // Quiet update check shortly after launch, if allowed (same as the desktop app). Not over the welcome screens.
  useEffect(() => {
    if (!ready || welcoming) return;
    useUpdateStore.getState().start();
    const t = setTimeout(() => {
      if (useLocusStore.getState().settings.autoCheckUpdates) useUpdateStore.getState().checkIfDue();
    }, 5000);
    return () => clearTimeout(t);
  }, [ready, welcoming]);

  useEffect(() => {
    if (ready) {
      Uniwind.setTheme(themeMode);
    }
  }, [ready, themeMode]);

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.background);
    if (Platform.OS === "android") void NavigationBar.setStyle?.(resolvedTheme);
  }, [resolvedTheme, colors.background]);

  const navTheme = useMemo(() => {
    const base = resolvedTheme === "light" ? DefaultTheme : DarkTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.background,
        card: colors.sidebar,
        border: colors.border,
        text: colors.foreground,
        primary: colors.primary,
        notification: colors.focus,
      },
    };
  }, [resolvedTheme, colors]);

  return (
    <ThemeProvider value={navTheme}>
      <StatusBar style={resolvedTheme === "light" ? "dark" : "light"} />
      {/* The welcome screens lie over the app, so a screen reader shouldn't find what's underneath */}
      <View collapsable={false} className="flex-1" importantForAccessibility={welcoming ? "no-hide-descendants" : "auto"}>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }} />
      </View>
      <Welcome />
      <Toaster />
      <PortalHost />
    </ThemeProvider>
  );
}

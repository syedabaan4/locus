import { Check, Search, Trash2, X } from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useShallow } from "zustand/react/shallow";
import { CLASSIFICATION_DOT, CLASSIFICATION_LABEL, CLASSIFICATIONS } from "@/components/locus/classification";
import { List, ListRow } from "@/components/locus/list";
import { Screen, SubPageHeader } from "@/components/locus/screen";
import { Sheet, SheetOption } from "@/components/locus/sheet";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { classifyApp } from "@/db/queries";
import { cn } from "@/lib/utils";
import { locusNative, type InstalledAppInfo } from "@/native/locusNative";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";
import type { AppRule } from "@/types";

const RULES_PAGE = 25;
const APPS_PAGE = 40;

/** App rules: which apps count as focused, neutral or distracting. */
export function AppRulesScreen() {
  const { rules, saveRule, removeRule } = useLocusStore(
    useShallow((s) => ({ rules: s.rules, saveRule: s.saveRule, removeRule: s.removeRule })),
  );
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(RULES_PAGE);
  const [editingRule, setEditingRule] = useState<AppRule | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [installedApps, setInstalledApps] = useState<InstalledAppInfo[]>([]);
  const [loadingApps, setLoadingApps] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerLimit, setPickerLimit] = useState(APPS_PAGE);

  const q = query.trim().toLowerCase();
  const matching = q
    ? rules.filter((r) => [r.displayLabel ?? "", r.appExe, r.classification].some((f) => f.toLowerCase().includes(q)))
    : rules;
  const shownRules = matching.slice(0, limit);

  const pickerQ = pickerQuery.trim().toLowerCase();
  const filteredApps = pickerQ
    ? installedApps.filter((a) => [a.appName, a.packageName].some((f) => f.toLowerCase().includes(pickerQ)))
    : installedApps;
  const shownApps = filteredApps.slice(0, pickerLimit);

  const openPicker = async () => {
    setPickerQuery("");
    setPickerLimit(APPS_PAGE);
    setPickerOpen(true);
    if (!locusNative.hasInstalledAppsApi) {
      setInstalledApps([]);
      return;
    }
    setLoadingApps(true);
    try {
      setInstalledApps(await locusNative.listInstalledApps());
    } finally {
      setLoadingApps(false);
    }
  };

  const deleteRule = (r: AppRule) => {
    const backup = { ...r };
    removeRule(r.id);
    useToastStore.getState().show(`Removed rule for ${r.displayLabel ?? r.appExe}`, {
      actionLabel: "Undo",
      onAction: () => saveRule({ ...backup, id: 0 }),
    });
  };

  return (
    <Screen className="gap-4">
      <SubPageHeader
        title="App rules"
        description="Decide which apps count as focused, neutral or distracting."
        right={
          <Button variant="outline" size="sm" onPress={() => void openPicker()}>
            <Text>Add app</Text>
          </Button>
        }
      />

      <SearchField value={query} onChange={(t) => { setQuery(t); setLimit(RULES_PAGE); }} placeholder="Search rules" />

      {shownRules.length === 0 ? (
        <Text className="px-1 py-4 text-center text-[13px] text-muted-foreground">
          {q ? `No rules match “${query.trim()}”.` : "No rules yet."}
        </Text>
      ) : (
        <List>
          {shownRules.map((r) => (
            <ListRow key={r.id} className="min-h-0 py-2.5 pr-2">
              <View className="min-w-0 flex-1">
                <Text className="text-[15px]" numberOfLines={1}>
                  {r.displayLabel ?? r.appExe}
                </Text>
                <Text className="font-mono text-[11px] text-muted-foreground" numberOfLines={1}>
                  {r.appExe}
                </Text>
              </View>
              <Pressable
                onPress={() => setEditingRule(r)}
                className="h-8 flex-row items-center gap-1.5 rounded-full bg-secondary px-3 active:bg-accent"
                accessibilityLabel={`${r.displayLabel ?? r.appExe}: ${CLASSIFICATION_LABEL[r.classification]}. Change category`}
              >
                <View className={cn("size-1.5 rounded-full", CLASSIFICATION_DOT[r.classification])} />
                <Text className="text-xs font-medium">{CLASSIFICATION_LABEL[r.classification]}</Text>
              </Pressable>
              <Button
                variant="ghost"
                size="icon-sm"
                accessibilityLabel={`Delete rule for ${r.displayLabel ?? r.appExe}`}
                onPress={() => deleteRule(r)}
              >
                <Icon as={Trash2} className="size-4 text-muted-foreground" />
              </Button>
            </ListRow>
          ))}
        </List>
      )}
      {matching.length > shownRules.length && (
        <Button variant="ghost" size="sm" onPress={() => setLimit((n) => n + RULES_PAGE)}>
          <Text className="text-muted-foreground tabular-nums">
            Show {Math.min(RULES_PAGE, matching.length - shownRules.length)} more
          </Text>
        </Button>
      )}

      <Sheet
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title="Add app"
        description="Pick an installed app to choose its category."
      >
        <View className="gap-3 pb-2">
          <SearchField
            value={pickerQuery}
            onChange={(t) => { setPickerQuery(t); setPickerLimit(APPS_PAGE); }}
            placeholder="Search installed apps"
          />
          {loadingApps ? (
            <Text className="py-6 text-center text-[13px] text-muted-foreground">Loading apps…</Text>
          ) : shownApps.length === 0 ? (
            <Text className="px-1 py-6 text-center text-[13px] text-muted-foreground">
              {!locusNative.hasInstalledAppsApi
                ? "Update Locus to pick from installed apps."
                : pickerQ
                  ? `No apps match “${pickerQuery.trim()}”.`
                  : "No apps found."}
            </Text>
          ) : (
            <List>
              {shownApps.map((app) => {
                const cls = classifyApp(rules, app.packageName, app.appName, app.isGame).classification;
                return (
                  <ListRow
                    key={app.packageName}
                    className="min-h-0 py-2.5 pr-3"
                    onPress={() => {
                      const lower = app.packageName.toLowerCase();
                      const existing = rules.find((r) => r.appExe.toLowerCase() === lower && !r.titlePattern);
                      setPickerOpen(false);
                      setEditingRule(
                        existing
                          ? { ...existing }
                          : { id: 0, appExe: lower, titlePattern: null, displayLabel: app.appName, classification: cls, priority: 60 },
                      );
                    }}
                  >
                    <View className="min-w-0 flex-1">
                      <Text className="text-[15px]" numberOfLines={1}>
                        {app.appName}
                        {app.isGame ? <Text className="text-[13px] text-muted-foreground"> · Game</Text> : null}
                      </Text>
                      <Text className="font-mono text-[11px] text-muted-foreground" numberOfLines={1}>
                        {app.packageName}
                      </Text>
                    </View>
                    <View className="flex-row items-center gap-1.5 rounded-full bg-secondary px-2.5 py-1">
                      <View className={cn("size-1.5 rounded-full", CLASSIFICATION_DOT[cls])} />
                      <Text className="text-xs font-medium">{CLASSIFICATION_LABEL[cls]}</Text>
                    </View>
                  </ListRow>
                );
              })}
            </List>
          )}
          {filteredApps.length > shownApps.length && (
            <Button variant="ghost" size="sm" onPress={() => setPickerLimit((n) => n + APPS_PAGE)}>
              <Text className="text-muted-foreground tabular-nums">
                Show {Math.min(APPS_PAGE, filteredApps.length - shownApps.length)} more
              </Text>
            </Button>
          )}
        </View>
      </Sheet>

      <Sheet
        open={editingRule != null}
        onClose={() => setEditingRule(null)}
        title={editingRule?.displayLabel ?? editingRule?.appExe ?? ""}
        description="Counts as"
      >
        {editingRule &&
          CLASSIFICATIONS.map((c) => (
            <SheetOption
              key={c}
              label={CLASSIFICATION_LABEL[c]}
              selected={editingRule.classification === c}
              leading={<View className={cn("size-2 rounded-full", CLASSIFICATION_DOT[c])} />}
              trailing={editingRule.classification === c ? <Icon as={Check} className="size-4" /> : undefined}
              onPress={() => {
                const isNew = editingRule.id === 0;
                saveRule({ ...editingRule, classification: c });
                if (isNew) {
                  useToastStore.getState().show(`Added rule for ${editingRule.displayLabel ?? editingRule.appExe}`);
                }
                setEditingRule(null);
              }}
            />
          ))}
      </Sheet>
    </Screen>
  );
}

function SearchField({ value, onChange, placeholder }: { value: string; onChange: (t: string) => void; placeholder: string }) {
  return (
    <View className="flex-row items-center rounded-md border border-input bg-input/30 pl-3">
      <Icon as={Search} className="size-4 text-muted-foreground" />
      <Input value={value} onChangeText={onChange} placeholder={placeholder} className="flex-1 border-0 bg-transparent" />
      {value ? (
        <Button variant="ghost" size="icon-sm" accessibilityLabel="Clear search" onPress={() => onChange("")}>
          <Icon as={X} className="size-4 text-muted-foreground" />
        </Button>
      ) : null}
    </View>
  );
}

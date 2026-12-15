import { Sheet } from "@/components/locus/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Text } from "@/components/ui/text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { useLocusStore } from "@/store/useLocusStore";
import { useToastStore } from "@/store/useToastStore";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

type PairMode = "scan" | "manual";

type PairActionState =
  | { status: "idle" }
  | { status: "submitting"; mode: PairMode }
  | { status: "error"; mode: PairMode; message: string };

const DEFAULT_PORT = "48219";

export function PairDesktopSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pairWithQr = useLocusStore((s) => s.pairWithQr);
  const pairWithManualCode = useLocusStore((s) => s.pairWithManualCode);
  const [permission, requestPermission] = useCameraPermissions();

  const [mode, setMode] = useState<PairMode>("scan");
  const [actionState, setActionState] = useState<PairActionState>({ status: "idle" });

  const [host, setHost] = useState("");
  const [port, setPort] = useState(DEFAULT_PORT);
  const [code, setCode] = useState("");

  const [prevOpen, setPrevOpen] = useState(open);
  const attemptIdRef = useRef(0);

  if (open !== prevOpen) {
    setPrevOpen(open);
    setActionState({ status: "idle" });
  }

  useEffect(() => {
    attemptIdRef.current += 1;
  }, [open]);

  const handleClose = () => {
    attemptIdRef.current += 1;
    setActionState({ status: "idle" });
    onClose();
  };

  const handleScanned = async (result: BarcodeScanningResult) => {
    if (actionState.status !== "idle") return;
    const attemptId = ++attemptIdRef.current;
    setActionState({ status: "submitting", mode: "scan" });
    try {
      await pairWithQr(result.data);
      if (attemptId !== attemptIdRef.current) return;
      useToastStore.getState().show("Paired with desktop");
      handleClose();
    } catch (err) {
      if (attemptId !== attemptIdRef.current) return;
      setActionState({
        status: "error",
        mode: "scan",
        message: err instanceof Error ? err.message : "Could not connect to desktop.",
      });
    }
  };

  const handleManualPair = async () => {
    if (actionState.status === "submitting") return;
    const trimmedHost = host.trim();
    const portNum = parseInt(port.trim(), 10);
    const trimmedCode = code.trim();

    if (!trimmedHost) {
      setActionState({ status: "error", mode: "manual", message: "Enter the desktop IP address." });
      return;
    }
    if (!Number.isFinite(portNum) || portNum < 1 || portNum > 65535) {
      setActionState({ status: "error", mode: "manual", message: "Enter a valid port number." });
      return;
    }
    if (!/^\d{6}$/.test(trimmedCode)) {
      setActionState({ status: "error", mode: "manual", message: "Enter the 6-digit pairing code." });
      return;
    }

    const attemptId = ++attemptIdRef.current;
    setActionState({ status: "submitting", mode: "manual" });
    try {
      await pairWithManualCode(trimmedHost, portNum, trimmedCode);
      if (attemptId !== attemptIdRef.current) return;
      useToastStore.getState().show("Paired with desktop");
      handleClose();
    } catch (err) {
      if (attemptId !== attemptIdRef.current) return;
      setActionState({
        status: "error",
        mode: "manual",
        message: err instanceof Error ? err.message : "Could not connect to desktop.",
      });
    }
  };

  const connecting = actionState.status === "submitting" && actionState.mode === "scan";
  const scanError = actionState.status === "error" && actionState.mode === "scan" ? actionState.message : null;
  const pairingManual = actionState.status === "submitting" && actionState.mode === "manual";
  const manualError = actionState.status === "error" && actionState.mode === "manual" ? actionState.message : null;

  return (
    <Sheet open={open} onClose={handleClose} title="Pair with desktop" description="Same Wi-Fi required. Zero cloud.">
      <View className="gap-4 pb-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={mode}
          onValueChange={(v) => {
            if (v === "scan" || v === "manual") {
              attemptIdRef.current += 1;
              setMode(v);
              setActionState({ status: "idle" });
            }
          }}
        >
          <ToggleGroupItem value="scan" isFirst className="flex-1 shrink">
            <Text>Scan QR</Text>
          </ToggleGroupItem>
          <ToggleGroupItem value="manual" isLast className={cn("flex-1 shrink border-l-0")}>
            <Text>Enter manually</Text>
          </ToggleGroupItem>
        </ToggleGroup>

        {mode === "scan" ? (
          permission?.granted ? (
            <View className="gap-3">
              <View className="relative aspect-square max-h-64 w-full overflow-hidden rounded-xl border border-border bg-black">
                <CameraView
                  className="flex-1"
                  style={{ flex: 1 }}
                  facing="back"
                  barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                  onBarcodeScanned={handleScanned}
                />
                <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
                  <View className="size-40">
                    <View className="absolute top-0 left-0 size-6 rounded-tl-md border-t-2 border-l-2 border-white/85" />
                    <View className="absolute top-0 right-0 size-6 rounded-tr-md border-t-2 border-r-2 border-white/85" />
                    <View className="absolute bottom-0 left-0 size-6 rounded-bl-md border-b-2 border-l-2 border-white/85" />
                    <View className="absolute right-0 bottom-0 size-6 rounded-br-md border-r-2 border-b-2 border-white/85" />
                  </View>
                </View>
              </View>
              {connecting ? <Text className="text-center text-xs text-muted-foreground">Connecting…</Text> : null}
              {scanError ? (
                <View className="flex-row items-center justify-between gap-3">
                  <Text className="flex-1 text-xs text-destructive">{scanError}</Text>
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={() => {
                      attemptIdRef.current += 1;
                      setActionState({ status: "idle" });
                    }}
                  >
                    <Text>Scan again</Text>
                  </Button>
                </View>
              ) : null}
            </View>
          ) : (
            <View className="items-center gap-3 rounded-xl border border-border bg-card px-4 py-6">
              <Text className="text-center text-[13px] leading-5 text-muted-foreground">
                Camera access is only used to scan the QR code in desktop Settings.
              </Text>
              <Button variant="outline" size="sm" onPress={() => void requestPermission()}>
                <Text>Allow camera</Text>
              </Button>
            </View>
          )
        ) : (
          <View className="gap-3">
            <View className="gap-1.5">
              <Text className="text-xs text-muted-foreground">Desktop IP</Text>
              <Input
                value={host}
                onChangeText={setHost}
                placeholder="192.168.1.42"
                keyboardType="numbers-and-punctuation"
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>
            <View className="gap-1.5">
              <Text className="text-xs text-muted-foreground">Port</Text>
              <Input
                value={port}
                onChangeText={setPort}
                placeholder="48219"
                keyboardType="number-pad"
                className="tabular-nums"
              />
            </View>
            <View className="gap-1.5">
              <Text className="text-xs text-muted-foreground">6-digit pairing code</Text>
              <Input
                value={code}
                onChangeText={setCode}
                placeholder="000000"
                keyboardType="number-pad"
                maxLength={6}
                className="font-mono tracking-widest tabular-nums"
              />
            </View>
            {manualError ? <Text className="text-xs text-destructive">{manualError}</Text> : null}
            <Button className="mt-1" disabled={pairingManual} onPress={() => void handleManualPair()}>
              <Text>{pairingManual ? "Pairing…" : "Pair"}</Text>
            </Button>
          </View>
        )}
      </View>
    </Sheet>
  );
}

import {
  applyDeltaBatch,
  applyRemoteReminderAction,
  collectDeltaSince,
  deletePairedDevice,
  getOrCreateDeviceId,
  getPrimaryPairedDevice,
  getSyncDeviceName,
  setSyncDeviceName,
  updatePairedDeviceSync,
  upsertPairedDevice,
} from "../db/queries";
import { locusNative } from "../native/locusNative";
import type {
  ActivityEventRecord,
  ApplyDeltaResult,
  LiveTimerSyncState,
  PairedDeviceInfo,
  SyncStatus,
} from "../types";
import {
  authVerifyProofMessage,
  parseEncryptedEnvelope,
  parseEncryptedInner,
  parseHandshakeServerMsg,
  parseQrPayload,
  qrPairProofMessage,
  type EncryptedInner,
  type HandshakeClientMsg,
  type HandshakeServerMsg,
  type SyncMessage,
} from "./protocol";

const CONNECT_TIMEOUT_MS = 2500;
const HANDSHAKE_TIMEOUT_MS = 5000;
const NSD_DISCOVERY_TIMEOUT_MS = 5000;
const PING_INTERVAL_MS = 15_000;
const STALE_CONNECTION_MS = 35_000;
const RECONNECT_BACKOFF_MS = [2000, 5000, 15_000, 30_000] as const;
const WIFI_POLL_MS = 10_000;
const DELTA_SYNC_SAFETY_TIMEOUT_MS = 15_000;
const MAX_OFFLINE_QUEUE = 50;
/** The computer sends something every 15 s, so silence for longer is worth a check. */
const BACKGROUND_QUIET_MS = 25_000;
const PROBE_TIMEOUT_MS = 4000;

async function waitUntil(done: () => boolean, timeoutMs: number): Promise<void> {
  const endMs = Date.now() + timeoutMs;
  while (!done() && Date.now() < endMs) await new Promise((r) => setTimeout(r, 100));
}

export interface SyncClientHandlers {
  onStatusChanged?: (status: SyncStatus) => void;
  onDeltaApplied?: (result: ApplyDeltaResult) => void;
  onRemoteTimerState?: (state: LiveTimerSyncState) => void;
  onReminderAction?: (ev: {
    taskId: string;
    action: "dismiss" | "snooze";
    snoozeUntilUtc?: number | null;
  }) => void;
  onRemoteLiveActivity?: (ev: {
    sessionId: string;
    activities: ActivityEventRecord[];
    currentAppName: string | null;
    currentAppClassification: string | null;
  }) => void;
  onUnpairedByPeer?: (reason: string) => void;
}

interface ConnectedSocket {
  ws: WebSocket;
  host: string;
  port: number;
  nextTextMessage: (timeoutMs: number) => Promise<string>;
  attachHandler: (
    onMessage: (raw: string) => void,
    onClose: (reason?: string) => void,
  ) => void;
  closeQuietly: () => void;
}

type SocketMode = "handshake" | "encrypted" | "closed";

type ClientConnState =
  | "unpaired"
  | "idle"
  | "connecting"
  | "connected"
  | "waiting_wifi"
  | "backoff";

function wrapSocketWithEarlyQueue(
  ws: WebSocket,
  host: string,
  port: number,
): ConnectedSocket {
  const buffered: string[] = [];
  let mode: SocketMode = "handshake";
  let closeReason = "Connection closed";
  let pendingWaiter:
    | {
        resolve: (raw: string) => void;
        reject: (err: Error) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    | null = null;
  let activeOnMessage: ((raw: string) => void) | null = null;
  let activeOnClose: ((reason?: string) => void) | null = null;

  ws.onmessage = (ev: MessageEvent) => {
    if (mode === "closed") return;
    const raw = typeof ev.data === "string" ? ev.data : String(ev.data ?? "");
    if (mode === "encrypted") {
      activeOnMessage?.(raw);
      return;
    }
    if (pendingWaiter) {
      const w = pendingWaiter;
      pendingWaiter = null;
      clearTimeout(w.timer);
      w.resolve(raw);
      return;
    }
    buffered.push(raw);
  };

  ws.onclose = (ev: CloseEvent) => {
    if (mode === "closed") return;
    const prevMode = mode;
    mode = "closed";
    closeReason = ev.reason || "Connection closed";
    if (pendingWaiter) {
      const w = pendingWaiter;
      pendingWaiter = null;
      clearTimeout(w.timer);
      w.reject(new Error(closeReason));
    }
    if (prevMode === "encrypted") {
      activeOnClose?.(closeReason);
    }
  };

  ws.onerror = () => {
    if (mode !== "closed") {
      closeReason = "WebSocket error";
    }
  };

  return {
    ws,
    host,
    port,
    nextTextMessage(timeoutMs: number): Promise<string> {
      if (mode === "encrypted") {
        return Promise.reject(new Error("Socket already in encrypted mode"));
      }
      if (buffered.length > 0) {
        return Promise.resolve(buffered.shift()!);
      }
      if (mode === "closed" || ws.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error(closeReason));
      }
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (pendingWaiter) {
            pendingWaiter = null;
            reject(new Error("Sync handshake timed out"));
          }
        }, timeoutMs);
        pendingWaiter = { resolve, reject, timer };
      });
    },
    attachHandler(onMessage, onClose) {
      if (mode === "closed" || ws.readyState !== WebSocket.OPEN) {
        mode = "closed";
        onClose(closeReason);
        return;
      }
      mode = "encrypted";
      activeOnMessage = onMessage;
      activeOnClose = onClose;
      while (buffered.length > 0 && mode === "encrypted") {
        const next = buffered.shift()!;
        onMessage(next);
      }
    },
    closeQuietly() {
      mode = "closed";
      activeOnMessage = null;
      activeOnClose = null;
      if (pendingWaiter) {
        clearTimeout(pendingWaiter.timer);
        pendingWaiter = null;
      }
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      } catch {
        // ignore close errors
      }
    },
  };
}

/**
 * True for an IPv4 address or a host name. The computer only listens on IPv4, and React Native's
 * WebSocket crashes the whole app on a URL it can't parse, so check a host before connecting to it.
 */
function isUsableHost(host: string): boolean {
  return (
    host.length <= 253 &&
    host.split(".").every((label) => /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/i.test(label))
  );
}

function connectSocket(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<ConnectedSocket> {
  if (!isUsableHost(host)) {
    return Promise.reject(new Error("Enter a valid desktop IP address or hostname."));
  }
  return new Promise<ConnectedSocket>((resolve, reject) => {
    let settled = false;
    const url = `ws://${host}:${port}/sync`;
    const ws = new WebSocket(url);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error(`Timed out connecting to ${host}:${port}`));
    }, timeoutMs);

    ws.onopen = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(wrapSocketWithEarlyQueue(ws, host, port));
    };

    ws.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Failed connecting to ${host}:${port}`));
    };

    ws.onclose = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Connection closed by ${host}:${port}`));
    };
  });
}

async function connectFirstReachable(
  ips: string[],
  port: number,
  timeoutMs: number,
): Promise<ConnectedSocket> {
  const uniqueIps = Array.from(new Set(ips.map((ip) => ip.trim()).filter(Boolean)));
  if (uniqueIps.length === 0) {
    throw new Error("No desktop IP addresses available.");
  }

  return new Promise<ConnectedSocket>((resolve, reject) => {
    let resolved = false;
    let failedCount = 0;

    for (const ip of uniqueIps) {
      connectSocket(ip, port, timeoutMs)
        .then((sock) => {
          if (resolved) {
            sock.closeQuietly();
            return;
          }
          resolved = true;
          resolve(sock);
        })
        .catch(() => {
          failedCount += 1;
          if (!resolved && failedCount >= uniqueIps.length) {
            reject(new Error("Could not reach desktop on local Wi-Fi."));
          }
        });
    }
  });
}

export class LocusSyncClient {
  private connState: ClientConnState = "unpaired";
  private lastError: string | null = null;
  private clockOffsetMs = 0;

  private activeSocket: ConnectedSocket | null = null;
  private outCounter = 0;
  private lastInCounter = 0;
  private lastActivityAtMs = 0;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wifiPollTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private syncSafetyTimer: ReturnType<typeof setTimeout> | null = null;
  private nsdUnsub: (() => void) | null = null;
  private nsdTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
  private nsdResolve: ((res: { hosts: string[]; port: number } | null) => void) | null = null;

  private pairedDevice: PairedDeviceInfo | null = null;
  private deviceId = "";
  private deviceName = "";
  private identityReady = false;

  private autoReconnectEnabled = false;
  private reconnectAttempt = 0;
  private connectionEpoch = 0;
  private connectInFlight: Promise<void> | null = null;

  private sendQueue: Promise<void> = Promise.resolve();
  private recvQueue: Promise<void> = Promise.resolve();
  private offlineQueue: SyncMessage[] = [];

  private deltaPullInFlight = false;
  private deltaApplyInFlight = false;
  private deltaPushInFlight = false;
  private deltaAckPending = false;
  private pendingDeltaSinceUtc: number | null = null;

  private handlers: SyncClientHandlers = {};

  private isConnected(): boolean {
    return this.connState === "connected" && this.activeSocket !== null;
  }

  private isSyncing(): boolean {
    return (
      this.deltaPullInFlight ||
      this.deltaApplyInFlight ||
      this.deltaPushInFlight ||
      this.deltaAckPending
    );
  }

  private refreshSyncSafetyTimer(): void {
    if (this.isSyncing()) {
      if (this.syncSafetyTimer === null) {
        this.syncSafetyTimer = setTimeout(() => {
          this.syncSafetyTimer = null;
          if (this.isSyncing()) {
            this.clearSyncFlags();
            void this.emitStatusChanged();
          }
        }, DELTA_SYNC_SAFETY_TIMEOUT_MS);
      }
    } else if (this.syncSafetyTimer !== null) {
      clearTimeout(this.syncSafetyTimer);
      this.syncSafetyTimer = null;
    }
  }

  private clearSyncFlags(): void {
    this.deltaPullInFlight = false;
    this.deltaApplyInFlight = false;
    this.deltaPushInFlight = false;
    this.deltaAckPending = false;
    this.pendingDeltaSinceUtc = null;
    if (this.syncSafetyTimer !== null) {
      clearTimeout(this.syncSafetyTimer);
      this.syncSafetyTimer = null;
    }
  }

  private invalidateConnectionEpoch(): number {
    this.connectionEpoch += 1;
    this.connectInFlight = null;
    this.clearReconnectTimer();
    this.clearWifiPollTimer();
    this.stopNsd();
    this.teardownSocket();
    this.clearSyncFlags();
    this.connState = this.pairedDevice ? "idle" : "unpaired";
    return this.connectionEpoch;
  }

  setHandlers(handlers: SyncClientHandlers): void {
    this.handlers = handlers;
  }

  getClockOffsetMs(): number {
    return this.clockOffsetMs;
  }

  async initDeviceIdentity(): Promise<void> {
    this.deviceId = getOrCreateDeviceId();
    const existingName = getSyncDeviceName().trim();
    if (!existingName || existingName === "Android") {
      const nativeName = (await locusNative.getDeviceName()).trim() || "Android";
      this.deviceName = setSyncDeviceName(nativeName);
    } else {
      this.deviceName = existingName;
    }
    this.pairedDevice = getPrimaryPairedDevice();
    this.connState = this.pairedDevice
      ? this.connState === "unpaired"
        ? "idle"
        : this.connState
      : "unpaired";
    this.identityReady = true;
  }

  private async ensureIdentity(): Promise<void> {
    if (!this.identityReady || !this.deviceId) {
      await this.initDeviceIdentity();
    }
  }

  async getStatus(): Promise<SyncStatus> {
    await this.ensureIdentity();
    const onWifi = await locusNative.isOnWifi();
    if (!this.pairedDevice) {
      this.pairedDevice = getPrimaryPairedDevice();
    }
    const lastSync =
      this.pairedDevice && this.pairedDevice.lastSyncedAtUtc > 0
        ? this.pairedDevice.lastSyncedAtUtc
        : null;

    return {
      paired: this.pairedDevice != null,
      pairedDevice: this.pairedDevice,
      connected: this.isConnected(),
      syncing: this.isSyncing(),
      lastSyncedAtUtc: lastSync,
      lastError: this.lastError,
      onWifi,
      deviceId: this.deviceId,
      deviceName: this.deviceName,
    };
  }

  async pairWithQr(rawQr: string): Promise<PairedDeviceInfo> {
    await this.ensureIdentity();
    const qr = parseQrPayload(rawQr);
    if (!qr) {
      throw new Error("Invalid pairing QR code.");
    }

    const epoch = this.invalidateConnectionEpoch();

    let sock: ConnectedSocket | null = null;
    try {
      sock = await connectFirstReachable(qr.ips, qr.port, CONNECT_TIMEOUT_MS);

      const proof = await locusNative.computeHmacSha256(
        qr.key,
        qrPairProofMessage(qr.token, this.deviceId),
      );
      this.sendHandshake(sock.ws, {
        type: "pair_qr",
        v: 1,
        deviceId: this.deviceId,
        name: this.deviceName,
        platform: "android",
        proof,
      });

      const reply = await this.readHandshakeReply(sock);
      if (reply.type === "auth_error") {
        throw new Error(reply.message || "Pairing rejected by desktop.");
      }
      if (reply.type === "auth_revoked") {
        throw new Error("Pairing token revoked.");
      }
      if (reply.type !== "pair_ok") {
        throw new Error(`Unexpected pairing response: ${reply.type}`);
      }

      const localNowMs = Date.now();
      this.clockOffsetMs = reply.serverNowMs - localNowMs;
      const nowUtc = this.nowUtc();

      const device: PairedDeviceInfo = {
        deviceId: reply.deviceId || reply.desktopId || qr.id,
        name: reply.name || reply.desktopName || qr.name,
        platform: "windows",
        sharedKeyB64: qr.key,
        lastHost: sock.host,
        lastPort: sock.port,
        lastSyncedAtUtc: 0,
        createdAtUtc: nowUtc,
      };

      if (epoch !== this.connectionEpoch) {
        sock.closeQuietly();
        throw new Error("Pairing cancelled.");
      }

      upsertPairedDevice(device);
      this.pairedDevice = device;
      this.activateEncryptedSession(sock);
      this.autoReconnectEnabled = true;
      await this.emitStatusChanged();

      await this.runInitialSync();
      return this.pairedDevice ?? device;
    } catch (err) {
      sock?.closeQuietly();
      if (epoch === this.connectionEpoch) {
        this.lastError = err instanceof Error ? err.message : String(err);
        await this.emitStatusChanged();
      }
      throw err;
    }
  }

  async pairWithManualCode(
    host: string,
    port: number,
    code: string,
  ): Promise<PairedDeviceInfo> {
    await this.ensureIdentity();
    const cleanHost = host.trim();
    const cleanCode = code.trim();
    if (!isUsableHost(cleanHost)) {
      throw new Error("Enter a valid desktop IP address or hostname.");
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("Enter a valid port (1–65535).");
    }
    if (!cleanCode) {
      throw new Error("Enter the pairing code shown on desktop.");
    }

    const epoch = this.invalidateConnectionEpoch();

    let sock: ConnectedSocket | null = null;
    try {
      const clientNonce = await locusNative.randomHex(16);
      sock = await connectSocket(cleanHost, port, CONNECT_TIMEOUT_MS);

      this.sendHandshake(sock.ws, {
        type: "pair_code",
        v: 1,
        deviceId: this.deviceId,
        name: this.deviceName,
        platform: "android",
        code: cleanCode,
        clientNonce,
      });

      const reply = await this.readHandshakeReply(sock);
      if (reply.type === "auth_error") {
        throw new Error(reply.message || "Invalid pairing code.");
      }
      if (reply.type === "auth_revoked") {
        throw new Error("Pairing rejected.");
      }
      if (reply.type !== "pair_code_ok") {
        throw new Error(`Unexpected pairing response: ${reply.type}`);
      }

      const sharedKeyB64 = await locusNative.unwrapPairingKey(
        cleanCode,
        clientNonce,
        reply.iv,
        reply.wrappedKey,
      );

      const localNowMs = Date.now();
      this.clockOffsetMs = reply.serverNowMs - localNowMs;
      const nowUtc = this.nowUtc();

      const device: PairedDeviceInfo = {
        deviceId: reply.deviceId || reply.desktopId || `dev_${cleanHost}`,
        name: reply.name || reply.desktopName || "Desktop",
        platform: "windows",
        sharedKeyB64,
        lastHost: sock.host,
        lastPort: sock.port,
        lastSyncedAtUtc: 0,
        createdAtUtc: nowUtc,
      };

      if (epoch !== this.connectionEpoch) {
        sock.closeQuietly();
        throw new Error("Pairing cancelled.");
      }

      upsertPairedDevice(device);
      this.pairedDevice = device;
      this.activateEncryptedSession(sock);
      this.autoReconnectEnabled = true;
      await this.emitStatusChanged();

      await this.runInitialSync();
      return this.pairedDevice ?? device;
    } catch (err) {
      sock?.closeQuietly();
      if (epoch === this.connectionEpoch) {
        this.lastError = err instanceof Error ? err.message : String(err);
        await this.emitStatusChanged();
      }
      throw err;
    }
  }

  async startAutoReconnect(): Promise<void> {
    this.autoReconnectEnabled = true;
    await this.connectNow();
  }

  /**
   * Run by the background task (`src/background.ts`), because timers here pause without a screen.
   * Checks that the connection still works and reconnects if not, then lets the first sync finish.
   */
  async keepConnected(networkChanged: boolean): Promise<void> {
    await this.ensureIdentity();
    this.pairedDevice = getPrimaryPairedDevice();
    if (!this.pairedDevice) return;
    this.autoReconnectEnabled = true;

    if (this.isConnected()) {
      if (!networkChanged && Date.now() - this.lastActivityAtMs < BACKGROUND_QUIET_MS) return;
      const askedAtMs = Date.now();
      await this.enqueueEncryptedSend({ type: "ping", tsMs: askedAtMs }, false);
      await waitUntil(() => this.lastActivityAtMs >= askedAtMs || !this.isConnected(), PROBE_TIMEOUT_MS);
      if (this.isConnected() && this.lastActivityAtMs >= askedAtMs) return;
      if (this.isConnected()) this.handleSocketClosed("Sync connection timed out");
    }

    this.clearReconnectTimer();
    await this.connectNow();
    await waitUntil(() => !this.isSyncing(), PROBE_TIMEOUT_MS);
  }

  async connectNow(): Promise<void> {
    if (this.connectInFlight) {
      return this.connectInFlight;
    }
    const runPromise: Promise<void> = this.doConnectNow().finally(() => {
      if (this.connectInFlight === runPromise) {
        this.connectInFlight = null;
      }
    });
    this.connectInFlight = runPromise;
    return runPromise;
  }

  private async doConnectNow(): Promise<void> {
    const epoch = this.connectionEpoch;
    await this.ensureIdentity();
    if (epoch !== this.connectionEpoch || this.isConnected()) return;

    const desktop = getPrimaryPairedDevice();
    this.pairedDevice = desktop;
    if (!desktop) {
      this.connState = "unpaired";
      return;
    }

    const onWifi = await locusNative.isOnWifi();
    if (epoch !== this.connectionEpoch) return;
    if (!onWifi) {
      this.connState = "waiting_wifi";
      this.lastError = null;
      await this.emitStatusChanged();
      if (this.autoReconnectEnabled && this.pairedDevice) {
        this.scheduleWifiPoll();
      }
      return;
    }

    this.clearWifiPollTimer();
    if (this.connState === "waiting_wifi") {
      this.reconnectAttempt = 0;
    }
    this.connState = "connecting";
    this.clearReconnectTimer();

    let sock: ConnectedSocket | null = null;
    let hostUsed: string | null = desktop.lastHost;
    let portUsed: number | null = desktop.lastPort;

    try {
      // 1. Try cached host:port first
      if (desktop.lastHost && desktop.lastPort) {
        try {
          sock = await connectSocket(desktop.lastHost, desktop.lastPort, CONNECT_TIMEOUT_MS);
        } catch {
          sock = null;
        }
      }
      if (epoch !== this.connectionEpoch) {
        sock?.closeQuietly();
        return;
      }

      // 2. Fall back to NSD discovery for ~5s matching desktop.deviceId
      if (!sock) {
        const discovered = await this.discoverDesktopViaNsd(desktop.deviceId);
        if (epoch !== this.connectionEpoch) return;
        if (discovered) {
          for (const host of discovered.hosts) {
            try {
              sock = await connectSocket(host, discovered.port, CONNECT_TIMEOUT_MS);
              hostUsed = host;
              portUsed = discovered.port;
              break;
            } catch {
              if (epoch !== this.connectionEpoch) return;
            }
          }
        }
      }
      if (epoch !== this.connectionEpoch) {
        sock?.closeQuietly();
        return;
      }

      if (!sock) {
        throw new Error("Could not find desktop on local Wi-Fi.");
      }

      // 3. Three-step auth_hello -> auth_challenge -> auth_verify -> auth_ok
      const clientNonce = await locusNative.randomHex(16);
      if (epoch !== this.connectionEpoch) {
        sock.closeQuietly();
        return;
      }
      const t0 = Date.now();
      this.sendHandshake(sock.ws, {
        type: "auth_hello",
        v: 1,
        deviceId: this.deviceId,
        clientNowMs: t0,
        clientNonce,
      });

      const challenge = await this.readHandshakeReply(sock);
      if (epoch !== this.connectionEpoch) {
        sock.closeQuietly();
        return;
      }
      if (challenge.type === "auth_revoked") {
        sock.closeQuietly();
        this.handleRevokedByPeer("Unpaired on your computer");
        return;
      }
      if (challenge.type === "auth_error") {
        throw new Error(challenge.message || "Authentication failed.");
      }
      if (challenge.type !== "auth_challenge") {
        throw new Error(`Unexpected auth step: ${challenge.type}`);
      }

      const verifyClientMs = Date.now();
      const proof = await locusNative.computeHmacSha256(
        desktop.sharedKeyB64,
        authVerifyProofMessage(clientNonce, challenge.serverNonce, this.deviceId),
      );
      if (epoch !== this.connectionEpoch) {
        sock.closeQuietly();
        return;
      }
      this.sendHandshake(sock.ws, {
        type: "auth_verify",
        proof,
        clientNowMs: verifyClientMs,
      });

      const authResult = await this.readHandshakeReply(sock);
      const t1 = Date.now();
      if (epoch !== this.connectionEpoch) {
        sock.closeQuietly();
        return;
      }

      if (authResult.type === "auth_revoked") {
        sock.closeQuietly();
        this.handleRevokedByPeer("Unpaired on your computer");
        return;
      }
      if (authResult.type === "auth_error") {
        throw new Error(authResult.message || "Authentication rejected.");
      }
      if (authResult.type !== "auth_ok") {
        throw new Error(`Unexpected auth response: ${authResult.type}`);
      }

      this.clockOffsetMs = authResult.serverNowMs - Math.round((t0 + t1) / 2);

      const syncedAt = desktop.lastSyncedAtUtc;
      if (hostUsed && portUsed) {
        updatePairedDeviceSync(desktop.deviceId, hostUsed, portUsed, syncedAt);
        this.pairedDevice = {
          ...desktop,
          name: challenge.name || challenge.desktopName || desktop.name,
          lastHost: hostUsed,
          lastPort: portUsed,
        };
      }

      this.activateEncryptedSession(sock);
      await this.emitStatusChanged();

      await this.flushOfflineQueue();
      const since = this.pairedDevice?.lastSyncedAtUtc ?? 0;
      await this.requestDelta(since);
      await this.pushDelta(since);
    } catch (err) {
      sock?.closeQuietly();
      if (epoch !== this.connectionEpoch) return;
      this.teardownSocket();
      this.clearSyncFlags();
      this.lastError = err instanceof Error ? err.message : String(err);
      if (this.autoReconnectEnabled && this.pairedDevice) {
        this.connState = "backoff";
        await this.emitStatusChanged();
        this.scheduleReconnect();
      } else {
        this.connState = this.pairedDevice ? "idle" : "unpaired";
        await this.emitStatusChanged();
      }
    }
  }

  disconnect(): void {
    this.autoReconnectEnabled = false;
    this.invalidateConnectionEpoch();
    void this.emitStatusChanged();
  }

  async onAppForeground(): Promise<void> {
    await this.ensureIdentity();
    this.pairedDevice = getPrimaryPairedDevice();
    if (!this.pairedDevice) {
      this.connState = "unpaired";
      return;
    }

    const onWifi = await locusNative.isOnWifi();
    if (!onWifi) {
      this.clearReconnectTimer();
      this.connState = "waiting_wifi";
      if (this.activeSocket) {
        this.teardownSocket();
      }
      this.clearSyncFlags();
      await this.emitStatusChanged();
      if (this.autoReconnectEnabled && this.pairedDevice) {
        this.scheduleWifiPoll();
      }
      return;
    }

    this.clearWifiPollTimer();
    if (this.isConnected()) {
      const since = this.pairedDevice.lastSyncedAtUtc;
      await this.requestDelta(since);
      await this.pushDelta(since);
    } else {
      if (this.connState === "waiting_wifi" || this.connState === "backoff") {
        this.reconnectAttempt = 0;
        this.clearReconnectTimer();
      }
      this.autoReconnectEnabled = true;
      await this.connectNow();
    }
  }

  async unpair(): Promise<PairedDeviceInfo | null> {
    await this.ensureIdentity();
    const current = this.pairedDevice ?? getPrimaryPairedDevice();
    if (!current) return null;

    if (this.isConnected()) {
      try {
        await this.enqueueEncryptedSend({ type: "unpair" }, false);
      } catch {
        // best-effort notify before tearing down
      }
    }

    const deleted = deletePairedDevice(current.deviceId) ?? current;
    this.pairedDevice = null;
    this.offlineQueue = [];
    this.clockOffsetMs = 0;
    this.lastError = null;
    this.disconnect();
    return deleted;
  }

  async restoreUnpaired(device: PairedDeviceInfo): Promise<void> {
    await this.ensureIdentity();
    upsertPairedDevice(device);
    this.pairedDevice = device;
    this.connState = "idle";
    this.lastError = null;
    this.autoReconnectEnabled = true;
    await this.emitStatusChanged();
    await this.connectNow();
  }

  async updateManualHost(host: string, port: number): Promise<void> {
    await this.ensureIdentity();
    const device = this.pairedDevice ?? getPrimaryPairedDevice();
    if (!device) {
      throw new Error("No paired desktop device.");
    }
    const cleanHost = host.trim();
    if (!isUsableHost(cleanHost)) {
      throw new Error("Enter a valid desktop IP address or hostname.");
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("Enter a valid port (1–65535).");
    }

    updatePairedDeviceSync(device.deviceId, cleanHost, port, device.lastSyncedAtUtc);
    this.pairedDevice = {
      ...device,
      lastHost: cleanHost,
      lastPort: port,
    };

    this.reconnectAttempt = 0;
    this.invalidateConnectionEpoch();
    this.autoReconnectEnabled = true;
    await this.emitStatusChanged();
    await this.connectNow();
  }

  // --- Messaging API for useLocusStore ---

  async pushDelta(sinceUtc?: number): Promise<void> {
    const effectiveSince = sinceUtc ?? this.pairedDevice?.lastSyncedAtUtc ?? 0;

    if (this.deltaPushInFlight) {
      this.pendingDeltaSinceUtc =
        this.pendingDeltaSinceUtc === null
          ? effectiveSince
          : Math.min(this.pendingDeltaSinceUtc, effectiveSince);
      return;
    }

    if (!this.isConnected() || !this.pairedDevice) return;

    this.deltaPushInFlight = true;
    this.refreshSyncSafetyTimer();
    void this.emitStatusChanged();

    try {
      const batch = collectDeltaSince(effectiveSince);
      const sent = await this.enqueueEncryptedSend(
        {
          type: "delta_batch",
          serverNowUtc: this.nowUtc(),
          tasks: batch.tasks,
          presets: batch.presets,
          sessions: batch.sessions,
          sharedSettings: batch.sharedSettings,
          tombstones: batch.tombstones,
        },
        false,
      );
      if (sent) {
        this.deltaAckPending = true;
      }
    } finally {
      this.deltaPushInFlight = false;
      if (this.pendingDeltaSinceUtc !== null && this.isConnected()) {
        const nextSince = this.pendingDeltaSinceUtc;
        this.pendingDeltaSinceUtc = null;
        await this.pushDelta(nextSince);
      } else {
        this.pendingDeltaSinceUtc = null;
        this.refreshSyncSafetyTimer();
        void this.emitStatusChanged();
      }
    }
  }

  async requestDelta(sinceUtc?: number): Promise<void> {
    const effectiveSince = sinceUtc ?? this.pairedDevice?.lastSyncedAtUtc ?? 0;
    if (!this.isConnected() || !this.pairedDevice) return;
    const sent = await this.enqueueEncryptedSend(
      {
        type: "delta_request",
        sinceUtc: effectiveSince,
      },
      false,
    );
    if (sent) {
      this.deltaPullInFlight = true;
      this.refreshSyncSafetyTimer();
      void this.emitStatusChanged();
    }
  }

  async sendTimerCommand(
    cmd: Omit<Extract<SyncMessage, { type: "timer_command" }>, "type">,
  ): Promise<void> {
    await this.enqueueEncryptedSend(
      {
        type: "timer_command",
        ...cmd,
      },
      false,
    );
  }

  async sendReminderAction(
    taskId: string,
    action: "dismiss" | "snooze",
    snoozeUntilUtc?: number | null,
  ): Promise<void> {
    await this.enqueueEncryptedSend(
      {
        type: "reminder_action",
        taskId,
        action,
        snoozeUntilUtc: snoozeUntilUtc ?? null,
      },
      true,
    );
  }

  async sendPhoneActivity(ev: {
    sessionId: string;
    appExe: string;
    appName: string;
    startedAtUtc: number;
    durationSec: number;
  }): Promise<void> {
    await this.enqueueEncryptedSend(
      {
        type: "phone_activity",
        sessionId: ev.sessionId,
        appExe: ev.appExe,
        appName: ev.appName,
        classification: "distracting",
        startedAtUtc: ev.startedAtUtc,
        durationSec: ev.durationSec,
      },
      true,
    );
  }

  async sendPhoneForeground(ev: {
    sessionId: string;
    appExe?: string | null;
    appName?: string | null;
    classification?: string | null;
    pickupCount?: number;
  }): Promise<boolean> {
    return this.enqueueEncryptedSend(
      {
        type: "phone_foreground",
        sessionId: ev.sessionId,
        appExe: ev.appExe ?? null,
        appName: ev.appName ?? null,
        classification: ev.classification ?? null,
        pickupCount: ev.pickupCount,
      },
      false,
    );
  }

  // --- Internal socket & crypto helpers ---

  private nowUtc(): number {
    return Math.floor((Date.now() + this.clockOffsetMs) / 1000);
  }

  private async runInitialSync(): Promise<void> {
    await this.requestDelta(0);
    await this.pushDelta(0);
  }

  private sendHandshake(ws: WebSocket, msg: HandshakeClientMsg): void {
    if (ws.readyState !== WebSocket.OPEN) {
      throw new Error("Socket is not open for handshake.");
    }
    ws.send(JSON.stringify(msg));
  }

  private async readHandshakeReply(sock: ConnectedSocket): Promise<HandshakeServerMsg> {
    const raw = await sock.nextTextMessage(HANDSHAKE_TIMEOUT_MS);
    const parsed = parseHandshakeServerMsg(raw);
    if (!parsed) {
      throw new Error("Malformed handshake message from desktop.");
    }
    return parsed;
  }

  private activateEncryptedSession(sock: ConnectedSocket): void {
    this.activeSocket = sock;
    this.connState = "connected";
    this.outCounter = 0;
    this.lastInCounter = 0;
    this.lastError = null;
    this.reconnectAttempt = 0;
    this.lastActivityAtMs = Date.now();

    sock.attachHandler(
      (raw) => {
        this.recvQueue = this.recvQueue
          .then(() => this.handleEncryptedFrame(sock, raw))
          .catch(() => undefined);
      },
      (reason) => {
        if (this.activeSocket !== sock) return;
        this.handleSocketClosed(reason);
      },
    );

    this.startPingTimer();
  }

  private async handleEncryptedFrame(sock: ConnectedSocket, raw: string): Promise<void> {
    const desktop = this.pairedDevice;
    if (!desktop || this.activeSocket !== sock || this.connState !== "connected") return;

    const env = parseEncryptedEnvelope(raw);
    if (!env) return;

    let plaintext: string;
    try {
      plaintext = await locusNative.decryptSyncFrame(
        desktop.sharedKeyB64,
        env.iv,
        env.ct,
      );
    } catch {
      return;
    }

    if (this.activeSocket !== sock || this.connState !== "connected") return;

    const inner = parseEncryptedInner(plaintext);
    if (!inner) return;

    if (inner.n <= this.lastInCounter) {
      return;
    }
    this.lastInCounter = inner.n;
    this.lastActivityAtMs = Date.now();

    await this.dispatchSyncMessage(inner.msg);
  }

  private async dispatchSyncMessage(msg: SyncMessage): Promise<void> {
    switch (msg.type) {
      case "delta_request": {
        await this.pushDelta(msg.sinceUtc);
        break;
      }
      case "delta_batch": {
        const desktop = this.pairedDevice;
        if (!desktop) break;
        this.deltaApplyInFlight = true;
        this.refreshSyncSafetyTimer();
        void this.emitStatusChanged();

        try {
          const result = applyDeltaBatch(
            {
              serverNowUtc: msg.serverNowUtc,
              tasks: msg.tasks,
              presets: msg.presets,
              sessions: msg.sessions,
              sharedSettings: msg.sharedSettings,
              tombstones: msg.tombstones,
            },
            this.nowUtc(),
          );
          updatePairedDeviceSync(
            desktop.deviceId,
            desktop.lastHost,
            desktop.lastPort,
            msg.serverNowUtc,
          );
          this.pairedDevice = {
            ...desktop,
            lastSyncedAtUtc: msg.serverNowUtc,
          };
          await this.enqueueEncryptedSend(
            { type: "delta_ack", syncedAtUtc: msg.serverNowUtc },
            false,
          );
          this.handlers.onDeltaApplied?.(result);
        } finally {
          this.deltaPullInFlight = false;
          this.deltaApplyInFlight = false;
          this.refreshSyncSafetyTimer();
          void this.emitStatusChanged();
        }
        break;
      }
      case "delta_ack": {
        const desktop = this.pairedDevice;
        if (desktop) {
          updatePairedDeviceSync(
            desktop.deviceId,
            desktop.lastHost,
            desktop.lastPort,
            msg.syncedAtUtc,
          );
          this.pairedDevice = {
            ...desktop,
            lastSyncedAtUtc: msg.syncedAtUtc,
          };
        }
        this.deltaAckPending = false;
        this.refreshSyncSafetyTimer();
        void this.emitStatusChanged();
        break;
      }
      case "timer_state": {
        const { type: _type, ...state } = msg;
        this.handlers.onRemoteTimerState?.(state);
        break;
      }
      case "reminder_action": {
        applyRemoteReminderAction(msg.taskId, msg.action, msg.snoozeUntilUtc ?? null);
        this.handlers.onReminderAction?.({
          taskId: msg.taskId,
          action: msg.action,
          snoozeUntilUtc: msg.snoozeUntilUtc ?? null,
        });
        break;
      }
      case "phone_activity": {
        break;
      }
      case "phone_foreground": {
        break;
      }
      case "live_activity": {
        this.handlers.onRemoteLiveActivity?.({
          sessionId: msg.sessionId,
          activities: Array.isArray(msg.activities) ? msg.activities : [],
          currentAppName: msg.currentAppName ?? null,
          currentAppClassification: msg.currentAppClassification ?? null,
        });
        break;
      }
      case "unpair": {
        this.handleRevokedByPeer("Unpaired on your computer");
        break;
      }
      case "ping": {
        await this.enqueueEncryptedSend(
          { type: "pong", tsMs: msg.tsMs, serverNowMs: Date.now() },
          false,
        );
        break;
      }
      case "pong": {
        const t1 = Date.now();
        this.clockOffsetMs = msg.serverNowMs - Math.round((msg.tsMs + t1) / 2);
        break;
      }
    }
  }

  private enqueueEncryptedSend(
    msg: SyncMessage,
    queueIfOffline: boolean,
  ): Promise<boolean> {
    const task = this.sendQueue.then(async (): Promise<boolean> => {
      const sock = this.activeSocket;
      const desktop = this.pairedDevice;
      if (
        !sock ||
        !desktop ||
        !this.isConnected() ||
        sock.ws.readyState !== WebSocket.OPEN
      ) {
        if (queueIfOffline && msg.type !== "ping" && msg.type !== "pong") {
          this.pushOfflineQueue(msg);
        }
        return false;
      }

      this.outCounter += 1;
      const inner: EncryptedInner = { n: this.outCounter, msg };
      const envelopeJson = await locusNative.encryptSyncFrame(
        desktop.sharedKeyB64,
        JSON.stringify(inner),
      );

      if (this.activeSocket === sock && sock.ws.readyState === WebSocket.OPEN && this.isConnected()) {
        sock.ws.send(envelopeJson);
        return true;
      }
      if (queueIfOffline && msg.type !== "ping" && msg.type !== "pong") {
        this.pushOfflineQueue(msg);
      }
      return false;
    });

    this.sendQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private pushOfflineQueue(msg: SyncMessage): void {
    if (this.offlineQueue.length >= MAX_OFFLINE_QUEUE) {
      this.offlineQueue.shift();
    }
    this.offlineQueue.push(msg);
  }

  private async flushOfflineQueue(): Promise<void> {
    if (this.offlineQueue.length === 0) return;
    const items = this.offlineQueue.splice(0, this.offlineQueue.length);
    for (const msg of items) {
      await this.enqueueEncryptedSend(msg, true);
    }
  }

  private handleSocketClosed(reason?: string): void {
    this.teardownSocket();
    this.clearSyncFlags();
    if (reason) {
      this.lastError = reason;
    }

    if (this.autoReconnectEnabled && this.pairedDevice) {
      this.connState = "backoff";
      void this.emitStatusChanged();
      this.scheduleReconnect();
    } else {
      this.connState = this.pairedDevice ? "idle" : "unpaired";
      void this.emitStatusChanged();
    }
  }

  private handleRevokedByPeer(reason: string): void {
    const current = this.pairedDevice ?? getPrimaryPairedDevice();
    if (current) {
      deletePairedDevice(current.deviceId);
    }
    this.pairedDevice = null;
    this.offlineQueue = [];
    this.autoReconnectEnabled = false;
    this.clockOffsetMs = 0;
    this.lastError = reason;
    this.invalidateConnectionEpoch();
    this.handlers.onUnpairedByPeer?.(reason);
    void this.emitStatusChanged();
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const idx = Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1);
    const delayMs = RECONNECT_BACKOFF_MS[idx];
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.autoReconnectEnabled && this.pairedDevice) {
        void this.connectNow();
      }
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleWifiPoll(): void {
    this.clearWifiPollTimer();
    this.wifiPollTimer = setTimeout(() => {
      this.wifiPollTimer = null;
      if (this.autoReconnectEnabled && this.pairedDevice) {
        void this.connectNow();
      }
    }, WIFI_POLL_MS);
  }

  private clearWifiPollTimer(): void {
    if (this.wifiPollTimer !== null) {
      clearTimeout(this.wifiPollTimer);
      this.wifiPollTimer = null;
    }
  }

  private startPingTimer(): void {
    this.stopPingTimer();
    this.pingTimer = setInterval(() => {
      if (!this.isConnected()) return;
      if (Date.now() - this.lastActivityAtMs > STALE_CONNECTION_MS) {
        this.handleSocketClosed("Sync connection timed out");
        return;
      }
      void this.enqueueEncryptedSend({ type: "ping", tsMs: Date.now() }, false);
    }, PING_INTERVAL_MS);
  }

  private stopPingTimer(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private teardownSocket(): void {
    this.stopPingTimer();
    if (this.activeSocket) {
      this.activeSocket.closeQuietly();
      this.activeSocket = null;
    }
    this.outCounter = 0;
    this.lastInCounter = 0;
    if (this.connState === "connected" || this.connState === "connecting") {
      this.connState = this.pairedDevice ? "idle" : "unpaired";
    }
  }

  private async discoverDesktopViaNsd(
    targetDeviceId: string,
  ): Promise<{ hosts: string[]; port: number } | null> {
    this.stopNsd();

    return new Promise<{ hosts: string[]; port: number } | null>((resolve) => {
      let finished = false;
      const finish = (result: { hosts: string[]; port: number } | null) => {
        if (finished) return;
        finished = true;
        this.nsdResolve = null;
        this.stopNsd();
        resolve(result);
      };

      this.nsdResolve = finish;

      this.nsdUnsub = locusNative.onDesktopDiscovered((ev) => {
        const hosts = ev.hosts.filter(isUsableHost);
        if (ev.deviceId === targetDeviceId && hosts.length > 0 && ev.port > 0) {
          finish({ hosts, port: ev.port });
        }
      });

      this.nsdTimeoutHandle = setTimeout(() => {
        finish(null);
      }, NSD_DISCOVERY_TIMEOUT_MS);

      void locusNative.startNsdDiscovery().catch(() => {
        finish(null);
      });
    });
  }

  private stopNsd(): void {
    if (this.nsdTimeoutHandle !== null) {
      clearTimeout(this.nsdTimeoutHandle);
      this.nsdTimeoutHandle = null;
    }
    if (this.nsdUnsub) {
      try {
        this.nsdUnsub();
      } catch {
        // ignore unsubscribe errors
      }
      this.nsdUnsub = null;
      void locusNative.stopNsdDiscovery().catch(() => undefined);
    }
    if (this.nsdResolve) {
      const resolvePending = this.nsdResolve;
      this.nsdResolve = null;
      resolvePending(null);
    }
  }

  private async emitStatusChanged(): Promise<void> {
    if (!this.handlers.onStatusChanged) return;
    try {
      const status = await this.getStatus();
      this.handlers.onStatusChanged(status);
    } catch {
      // ignore listener failures
    }
  }
}

export const locusSyncClient = new LocusSyncClient();

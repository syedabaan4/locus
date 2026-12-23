import type {
  ActivityEventRecord,
  LiveTimerSyncState,
  SyncDeltaBatch,
  SyncPresetRow,
  SyncSessionBundle,
  SyncSettingEntry,
  SyncTaskRow,
  SyncTombstone,
} from "../types";

export type {
  SyncDeltaBatch,
  SyncPresetRow,
  SyncSessionBundle,
  SyncSettingEntry,
  SyncTaskRow,
  SyncTombstone,
};

export interface QrPairPayload {
  v: number;
  id: string;
  name: string;
  ips: string[];
  port: number;
  token: string;
  key: string;
}

export type HandshakeClientMsg =
  | {
      type: "pair_qr";
      v: number;
      deviceId: string;
      name: string;
      platform: "android" | "windows";
      proof: string;
    }
  | {
      type: "pair_code";
      v: number;
      deviceId: string;
      name: string;
      platform: "android" | "windows";
      code: string;
      clientNonce: string;
    }
  | {
      type: "auth_hello";
      v: number;
      deviceId: string;
      clientNowMs: number;
      clientNonce: string;
    }
  | {
      type: "auth_verify";
      proof: string;
      clientNowMs: number;
    };

export type HandshakeServerMsg =
  | {
      type: "pair_ok";
      deviceId?: string;
      name?: string;
      desktopId?: string;
      desktopName?: string;
      platform?: string;
      serverNowMs: number;
    }
  | {
      type: "pair_code_ok";
      deviceId?: string;
      name?: string;
      desktopId?: string;
      desktopName?: string;
      platform?: string;
      wrappedKey: string;
      iv: string;
      serverNowMs: number;
    }
  | {
      type: "auth_challenge";
      serverNonce: string;
      deviceId?: string;
      name?: string;
      desktopId?: string;
      desktopName?: string;
      serverNowMs: number;
    }
  | {
      type: "auth_ok";
      serverNowMs: number;
      deviceId?: string;
      name?: string;
    }
  | {
      type: "auth_revoked";
      reason?: string;
    }
  | {
      type: "auth_error";
      message: string;
    };

export interface EncryptedEnvelope {
  iv: string;
  ct: string;
}

export interface EncryptedInner {
  n: number;
  msg: SyncMessage;
}

export type SyncMessage =
  | {
      type: "delta_request";
      sinceUtc: number;
    }
  | {
      type: "delta_batch";
      serverNowUtc: number;
      tasks: SyncTaskRow[];
      presets: SyncPresetRow[];
      sessions: SyncSessionBundle[];
      sharedSettings: SyncSettingEntry[];
      tombstones: SyncTombstone[];
    }
  | {
      type: "delta_ack";
      syncedAtUtc: number;
    }
  | ({
      type: "timer_state";
    } & LiveTimerSyncState)
  | {
      type: "timer_command";
      command: string;
      presetId?: string | null;
      taskId?: string | null;
      rounds?: number | null;
      awayAction?: string | null;
      /** This phone's own cycle and round, when a start continues them. */
      cycleGroupId?: string | null;
      roundIndex?: number | null;
    }
  | {
      type: "reminder_action";
      taskId: string;
      action: "dismiss" | "snooze";
      snoozeUntilUtc?: number | null;
    }
  | {
      type: "phone_activity";
      sessionId: string;
      appExe: string;
      appName: string;
      classification: "distracting";
      startedAtUtc: number;
      durationSec: number;
    }
  | {
      type: "phone_foreground";
      sessionId: string;
      appExe?: string | null;
      appName?: string | null;
      classification?: string | null;
      /**
       * Pickups so far in this session, a running total. It's a field here and not a message of its
       * own because a computer drops the connection over a message type it doesn't know.
       */
      pickupCount?: number;
    }
  | {
      type: "live_activity";
      sessionId: string;
      activities: ActivityEventRecord[];
      currentAppName?: string | null;
      currentAppClassification?: string | null;
    }
  | {
      type: "unpair";
    }
  | {
      type: "ping";
      tsMs: number;
    }
  | {
      type: "pong";
      tsMs: number;
      serverNowMs: number;
    };

export function qrPairProofMessage(token: string, deviceId: string): string {
  return `pair:${token}:${deviceId}`;
}

export function authVerifyProofMessage(
  clientNonce: string,
  serverNonce: string,
  deviceId: string,
): string {
  return `auth:${clientNonce}:${serverNonce}:${deviceId}`;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseQrPayload(raw: string): QrPairPayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) return null;

  const { v, id, name, ips, port, token, key } = parsed;

  if (typeof v !== "number" || !Number.isInteger(v) || v !== 1) {
    return null;
  }
  if (!isNonEmptyString(id) || !isNonEmptyString(name)) {
    return null;
  }
  if (!Array.isArray(ips) || ips.length === 0 || !ips.every(isNonEmptyString)) {
    return null;
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  if (!isNonEmptyString(token) || !isNonEmptyString(key)) {
    return null;
  }

  return {
    v,
    id: id.trim(),
    name: name.trim(),
    ips: ips.map((ip) => ip.trim()),
    port,
    token: token.trim(),
    key: key.trim(),
  };
}

export function parseEncryptedEnvelope(raw: string): EncryptedEnvelope | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (!isNonEmptyString(parsed.iv) || !isNonEmptyString(parsed.ct)) {
    return null;
  }
  return {
    iv: parsed.iv,
    ct: parsed.ct,
  };
}

export function parseEncryptedInner(raw: string): EncryptedInner | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (typeof parsed.n !== "number" || !Number.isInteger(parsed.n) || parsed.n < 0) {
    return null;
  }
  if (!isRecord(parsed.msg) || !isNonEmptyString(parsed.msg.type)) {
    return null;
  }
  return {
    n: parsed.n,
    msg: parsed.msg as SyncMessage,
  };
}

export function parseHandshakeServerMsg(raw: string): HandshakeServerMsg | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isNonEmptyString(parsed.type)) {
    return null;
  }
  switch (parsed.type) {
    case "pair_ok":
    case "pair_code_ok":
    case "auth_challenge":
    case "auth_ok":
    case "auth_revoked":
    case "auth_error":
      return parsed as HandshakeServerMsg;
    default:
      return null;
  }
}

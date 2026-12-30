import { computer } from "../computer";

/** The phone's end of the connection, without the sockets. The real one is `src/sync/client.ts`. */
export const locusSyncClient = {
  setHandlers: (handlers: typeof computer.phone) => {
    computer.phone = handlers;
  },
  initDeviceIdentity: async () => undefined,
  getStatus: async () => computer.status(),
  startAutoReconnect: async () => undefined,
  keepConnected: () => computer.check(),
  onAppForeground: async () => undefined,
  unpair: async () => null,
  getClockOffsetMs: () => computer.offsetMs(),
  sendTimerCommand: async (cmd: Parameters<typeof computer.receive>[0]) => computer.receive(cmd),
  pushDelta: async () => undefined,
  sendReminderAction: async () => undefined,
  sendPhoneForeground: async () => computer.connected,
  sendPhoneActivity: async () => undefined,
};

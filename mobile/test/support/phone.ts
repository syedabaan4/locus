import type { LockState, TimerNotificationPayload } from "@/native/locusNative";
import { clock } from "./clock";
import { lockAt, lockChangesAtMs } from "./lock-at";

/** What Android and Locus's Kotlin code do, as far as the timer notices. */
export const phone = {
  screenOpen: false,
  tasks: new Map<string, () => (data: unknown) => Promise<void>>(),
  running: 0,
  /** The latest notification, or null while there is none. */
  shown: null as TimerNotificationPayload | null,
  pushes: 0,
  alerts: new Set<number>(),
  /** Called before the picture changes. */
  onChange: (() => undefined) as () => void,
  /** Called when it has. */
  onChanged: (() => undefined) as () => void,
  /** While paired, the connection keeps the notification's service running. */
  serviceStays: () => false as boolean,
  /** The alarm that starts a closed app also lets it show its notification. */
  justStarted: true,
  /** Doze can hold the alarm at the end of a countdown back, so the store has to cope without it. */
  alarmWorks: true,
  /** How long Android takes to say which apps were used. */
  usageDelayMs: 50,
  /** When the app was closed, as Android remembers it. */
  exits: [] as number[],
  /** After a crash of the whole phone, or before Android 11, it doesn't. */
  remembersExits: true,
  /** Calls into native that haven't been answered. */
  waiting: 0,
  life: 0,

  lock: (): LockState | null => lockAt(phone.shown?.lock ?? null, clock.now()),

  reset() {
    phone.close();
    phone.alerts.clear();
    phone.pushes = 0;
    phone.alarmWorks = true;
    phone.usageDelayMs = 50;
    phone.exits = [];
    phone.remembersExits = true;
    phone.onChange = () => undefined;
    phone.onChanged = () => undefined;
  },

  /** Android closes the app: its notification goes too, alerts stay. */
  close() {
    phone.onChange();
    phone.life++;
    phone.exits.push(clock.now());
    phone.screenOpen = false;
    phone.tasks.clear();
    phone.running = 0;
    phone.justStarted = true;
    phone.shown = null;
    phone.waiting = 0;
    cancelAlarm();
    clock.dropJsTimers();
  },

  /** Runs a background task, which also lets JS timers run until it is done. */
  async runTask(name: string, data: unknown): Promise<void> {
    const life = phone.life;
    const task = phone.tasks.get(name);
    if (!task) throw new Error(`No task ${name}`);
    phone.running++;
    let done = false;
    void task()(data).then(
      () => (done = true),
      (err) => {
        throw new Error(`${name} rejected, so Android would keep the phone awake: ${err}`);
      },
    );
    const startedMs = clock.now();
    while (!done && life === phone.life) {
      if (clock.now() - startedMs > 25_000) throw new Error(`${name} ${JSON.stringify(data)} never ended`);
      await clock.advance(50);
    }
    if (life === phone.life) phone.running--;
  },
};

clock.isAwake = () => phone.screenOpen || phone.running > 0;

let cancelAlarm: () => void = () => undefined;

function setAlarm() {
  cancelAlarm();
  const atMs = lockChangesAtMs(phone.shown?.lock ?? null, clock.now());
  if (atMs == null) return;
  const cancel = clock.after(atMs - clock.now(), () => {
    if (!phone.alarmWorks) return;
    const life = phone.life;
    const task = phone.tasks.get("TimerAction");
    if (!task) return;
    phone.running++;
    void task()({ action: "tick" }).then(() => {
      if (life === phone.life) phone.running--;
    });
    setAlarm();
  });
  cancelAlarm = () => void cancel();
}

function answer<T>(value: T, delayMs = 5): Promise<T> {
  const life = phone.life;
  phone.waiting++;
  return new Promise((resolve) => {
    clock.after(delayMs, () => {
      if (life !== phone.life) return;
      phone.waiting--;
      resolve(value);
    });
  });
}

export const nativeModule = {
  updateTimerNotification: async (json: string) => {
    const payload = JSON.parse(json) as TimerNotificationPayload;
    if (payload.active !== (payload.lock != null)) throw new Error(`Active and lock disagree: ${json}`);
    if (payload.active && !phone.shown && !phone.screenOpen && !phone.serviceStays() && !phone.justStarted) {
      throw new Error(`Android wouldn't let this start in the background: ${json}`);
    }
    if (payload.active) phone.justStarted = false;
    phone.onChange();
    phone.pushes++;
    phone.shown = payload.active ? payload : null;
    phone.onChanged();
    setAlarm();
  },
  notifyAlert: async (json: string) => {
    const { id, timerSays } = JSON.parse(json);
    if ((id === 4050 || id === 4051) && !timerSays) throw new Error("timerSays is missing");
    phone.alerts.add(id);
  },
  cancelNotification: async (id: number) => {
    phone.alerts.delete(id);
  },
  setBackgroundConnection: async () => undefined,
  getPermissions: async () => ({ usageAccess: true, notifications: true, exactAlarms: true, batteryExempt: true }),
  requestNotificationPermission: async () => ({}),
  closedAtMs: (sinceMs: number) => (phone.remembersExits ? (phone.exits.find((at) => at >= sinceMs) ?? null) : null),
  queryUsageIntervals: () => answer("[]", phone.usageDelayMs),
  queryPickups: () => answer("[]", phone.usageDelayMs),
  syncDeadlineAlarms: async () => 0,
  addListener: () => ({ remove: () => undefined }),
};

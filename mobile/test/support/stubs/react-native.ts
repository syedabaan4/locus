import { phone } from "../phone";

export const Platform = { OS: "android", Version: 36 };
export const AppState = {
  get currentState() {
    return phone.screenOpen ? "active" : "background";
  },
  addEventListener: () => ({ remove: () => undefined }),
};
export const Linking = { openSettings: async () => undefined };
export const PermissionsAndroid = {
  PERMISSIONS: { POST_NOTIFICATIONS: "post" },
  RESULTS: { NEVER_ASK_AGAIN: "never" },
  request: async () => "granted",
};
export const AppRegistry = {
  registerHeadlessTask: (name: string, provider: () => (data: unknown) => Promise<void>) =>
    phone.tasks.set(name, provider),
};

/**
 * The app's own pill page with its browser-preview backend, which here runs in the built site too.
 * This backend holds the only timer and tasks: the panel's commands come here (panel.js), and
 * everything sent from here also reaches the panel.
 */
import "@/dev/mockTauri";

const internals = window.__TAURI_INTERNALS__;
const own = internals.invoke;
internals.invoke = (cmd, args, options) => {
  const site = window.parent.locusSite;
  if (cmd === "toggle_popover") return Promise.resolve(site?.panel() ?? false);
  if (cmd === "plugin:event|emit") site?.heard(args.event, args.payload);
  return own(cmd, args, options);
};
await import("@/windows/pill/main");

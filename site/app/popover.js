/** The app's own panel page, working on the pill's timer and tasks. */
import "@/dev/mockTauri";

const internals = window.__TAURI_INTERNALS__;
const own = internals.invoke;
const MINE = new Set(["get_popover_size", "set_popover_height", "begin_popover_scale", "set_popover_scale"]);
internals.invoke = (cmd, args, options) => {
  const site = window.parent.locusSite;
  if (cmd === "hide_popover") return Promise.resolve(site?.panel(false));
  if (cmd === "open_dashboard") return Promise.resolve(site?.analytics());
  const pill = site?.backend();
  return pill && !cmd.startsWith("plugin:") && !MINE.has(cmd) ? pill(cmd, args, options) : own(cmd, args, options);
};
await import("@/windows/popover/main");

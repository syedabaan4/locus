// Lets node run the app's own TypeScript: finds "@/…" and imports without an extension, and puts
// stand-ins from ./stubs in place of what only exists on a phone. Used by `npm test`.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.TZ ??= "UTC";
globalThis.__DEV__ = true;

const src = new URL("../../src/", import.meta.url);
const stubs = new URL("./stubs/", import.meta.url);
const SYNC_CLIENT = new URL("sync/client.ts", src).href;
const STUBS = {
  "react-native": "react-native.ts",
  "expo-haptics": "expo-haptics.ts",
  "expo-sqlite": "expo-sqlite.ts",
  "expo-modules-core": "expo-modules-core.ts",
};

function withExtension(url) {
  for (const ext of ["", ".ts", ".tsx"]) {
    const path = fileURLToPath(url) + ext;
    if (/\.\w+$/.test(path) && existsSync(path)) return pathToFileURL(path).href + url.search;
  }
  return null;
}

/**
 * `?run=2` on the store loads it and all it imports afresh, as when Android closes the app and starts
 * it again. What outlives that, such as the database, is in the stubs, which are only loaded once.
 */
function found(url, parentURL) {
  if (url.startsWith(SYNC_CLIENT)) return { url: new URL("sync-client.ts", stubs).href, shortCircuit: true };
  const run = url.startsWith(src.href) && !url.includes("?run=") ? parentURL?.match(/\?run=\d+$/)?.[0] : null;
  return { url: url + (run ?? ""), shortCircuit: true };
}

registerHooks({
  resolve(specifier, context, next) {
    if (specifier in STUBS) return { url: new URL(STUBS[specifier], stubs).href, shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const url = withExtension(new URL(specifier.slice(2), src));
      if (url) return found(url, context.parentURL);
    } else if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith("file:") && !context.parentURL.includes("node_modules")) {
      const url = withExtension(new URL(specifier, context.parentURL));
      if (url) return found(url, context.parentURL);
    }
    return next(specifier, context);
  },
});

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const page = (name: string) => resolve(here, `${name}.html`);

export default defineConfig({
  root: here,
  // Relative paths, so it can be hosted in any folder
  base: "./",
  publicDir: false,
  plugins: [
    {
      // Tailwind looks for class names from the Vite root down, and the app's are outside it
      name: "app-class-names",
      enforce: "pre",
      transform: (code, id) => (/src[\\/]styles[\\/]theme\.css/.test(id) ? `${code}\n@source "../**/*.{ts,tsx}";\n` : undefined),
    },
    react(),
    tailwindcss(),
  ],
  resolve: { alias: { "@": resolve(here, "..", "src"), recharts: resolve(here, "app", "charts.jsx") } },
  server: { port: 1421, strictPort: true, fs: { allow: [resolve(here, "..")] } },
  build: {
    outDir: resolve(here, "dist"),
    emptyOutDir: true,
    target: ["es2022", "chrome120", "safari16.4", "firefox120"],
    chunkSizeWarningLimit: 700,
    rollupOptions: { input: { index: page("index"), pill: page("pill"), popover: page("popover"), dashboard: page("dashboard") } },
  },
});

import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": resolve(__dirname, "src") },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: ["es2022", "chrome120"],
    rollupOptions: {
      input: {
        pill: resolve(__dirname, "pill.html"),
        popover: resolve(__dirname, "popover.html"),
        dashboard: resolve(__dirname, "dashboard.html"),
      },
    },
  },
});

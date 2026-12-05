import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  // The file-type icons stay as separate files instead of being inlined into the script.
  build: { target: "safari15", assetsInlineLimit: 0 },
});

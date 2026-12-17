import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ command }) => ({
  ...(command === "build"
    ? { define: { "process.env.NODE_ENV": JSON.stringify("production") } }
    : {}),
  oxc: { jsx: { runtime: "automatic" } },
  plugins: [react()],
  build: {
    outDir: "dist/ui",
    cssCodeSplit: false,
    lib: {
      entry: "src/app/main.tsx",
      name: "SshManagerApp",
      formats: ["iife"],
      fileName: () => "app.js",
      cssFileName: "app",
    },
  },
}));

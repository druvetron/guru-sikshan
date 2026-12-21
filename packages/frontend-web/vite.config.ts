import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig(() => ({
  envDir: '../..',
  server: {
    host: "::",
    port: 5173,
    hmr: {
      overlay: false,
    },
    // Same origin in development too: /api goes to the backend on :3000
    proxy: {
      "/api": { target: process.env.DEV_API_TARGET || "http://localhost:3000", changeOrigin: false },
    },
  },
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));

import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react()],
  // The service worker reads this to cache the on-demand screens too, so they work offline.
  build: { manifest: "asset-manifest.json", modulePreload: { polyfill: false } },
  server: {
    // `--host` exposes the dev server on the LAN so it can be opened on a real phone.
    port: 5173,
    // The API (apps/api) runs separately in dev; in production it serves this app itself.
    // Keep the browser's Host header (no changeOrigin): the API builds sign-in links from it,
    // so they must point back here, not at :8787.
    proxy: {
      "/api": { target: "http://localhost:8787", changeOrigin: false },
      "/mcp": { target: "http://localhost:8787", changeOrigin: false },
      "/oauth": { target: "http://localhost:8787", changeOrigin: false },
      "/.well-known": { target: "http://localhost:8787", changeOrigin: false }
    }
  }
})

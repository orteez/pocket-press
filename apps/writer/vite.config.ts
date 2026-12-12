import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react()],
  server: {
    // `--host` exposes the dev server on the LAN so it can be opened on a real phone.
    port: 5173,
    // The API (apps/api) runs separately in dev; in production it serves this app itself.
    proxy: { "/api": "http://localhost:8787", "/mcp": "http://localhost:8787" }
  }
})

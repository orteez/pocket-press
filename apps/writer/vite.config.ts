import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react()],
  // `--host` exposes the dev server on the LAN so it can be opened on a real phone.
  server: { port: 5173 }
})

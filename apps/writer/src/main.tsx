import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "@pocketpress/editor/editor.css"
import "./app.css"
import { ErrorBoundary } from "./ErrorBoundary.tsx"
import { App } from "./App.tsx"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary resetKey="root"><App /></ErrorBoundary>
  </StrictMode>
)

// Lets the app start offline (see public/sw.js). Production builds only: in development Vite
// serves changing files that shouldn't be cached.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Not fatal: the app works online without it.
    })
  })
}

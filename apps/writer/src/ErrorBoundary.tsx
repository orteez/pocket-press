import { Component, type ReactNode } from "react"

const isUpdate = (e: unknown) => /dynamically imported module|Importing a module script failed|Loading chunk|Unable to preload/i.test(String((e as Error | undefined)?.message ?? e))

/**
 * One screen that throws (a post the editor can't handle, a file that didn't load after an
 * update) must not take the whole app down. Shows a plain way out instead; `resetKey` changing
 * (the writer went somewhere else) tries again.
 */
export class ErrorBoundary extends Component<
  { resetKey: string; onBack?: (() => void) | undefined; extra?: ReactNode; children: ReactNode },
  { error: unknown; key: string }
> {
  override state = { error: null as unknown, key: this.props.resetKey }
  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("unknown") }
  }
  static getDerivedStateFromProps(props: { resetKey: string }, state: { error: unknown; key: string }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null
  }
  override componentDidCatch(error: unknown) {
    console.warn("screen failed", error)
  }
  override render() {
    if (this.state.error === null) return this.props.children
    const update = isUpdate(this.state.error)
    return (
      <div className="app">
        <main className="page">
          <p className="loading-note" role="alert">
            {update ? "PocketPress was updated. Reload to get the new version. Your drafts are safe on this device." : "Something went wrong showing this screen. Your drafts are safe on this device."}
          </p>
          <div className="cant-show-actions">
            {update || !this.props.onBack ? <button type="button" className="primary-btn" onClick={() => location.reload()}>Reload</button> : null}
            {this.props.onBack ? <button type="button" className="link-btn" onClick={() => { this.props.onBack?.(); this.setState({ error: null }) }}>‹ Back to posts</button> : null}
            {this.props.extra}
          </div>
        </main>
      </div>
    )
  }
}

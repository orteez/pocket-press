/** What shows while the app starts: the same top bar and a few quiet lines, so nothing resizes when the real screen arrives. */
export const LoadingShell = () => (
  <div className="app" aria-busy="true">
    <div className="chrome"><header className="topbar"><span className="brand">PocketPress</span></header></div>
    <main className="page" role="status" aria-label="Loading">
      <div className="skel" style={{ width: "40%", height: 32, marginBottom: 20 }} />
      <div className="skel" style={{ height: 64, marginBottom: 12 }} />
      <div className="skel" style={{ height: 64, marginBottom: 12 }} />
      <div className="skel" style={{ height: 64 }} />
    </main>
  </div>
)

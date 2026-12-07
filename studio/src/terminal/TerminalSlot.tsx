import { useState } from "react"
import { DialogBoundary, lazyRetrying } from "../shell/lazy-dialog"

// The terminal carries xterm: it loads the first time the Terminal tab opens, and again on Retry after a failed load.
const terminalPanel = lazyRetrying(() => import("./TerminalPanel").then((module) => module.TerminalPanel))

/** Where the Terminal tab's panel goes: nothing until the tab first opens, then kept mounted (hidden) behind the other tabs. */
export function TerminalSlot({ open }: { open: boolean }) {
  const [seen, setSeen] = useState(open)
  if (open && !seen) setSeen(true)
  if (!seen) return null
  return (
    // display: contents keeps the panel a child of the panel row; a failed load's message hides with it.
    <div style={{ display: open ? "contents" : "none" }}>
      <DialogBoundary
        what="terminal"
        onRetry={terminalPanel.retry}
        render={() => {
          const TerminalPanel = terminalPanel.component()
          return <TerminalPanel hidden={!open} />
        }}
      />
    </div>
  )
}

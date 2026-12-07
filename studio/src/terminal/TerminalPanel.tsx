import { useCallback, useEffect, useRef, useState } from "react"
import { FitAddon } from "@xterm/addon-fit"
import { Terminal } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import { api, apiStream } from "../api"
import { stripPanelId, sideTabId } from "../shell/SideStrip"
import { agentFilesNote, InputQueue, readEvents, storedSession, type TerminalOpened } from "./terminal-session"
import "./terminal.css"

const RECONNECT_MS = 2000
const RESIZE_DELAY_MS = 120
const START_CLAUDE = "claude\r"

/** The terminal's colours, from the theme's tokens (xterm draws on a canvas, so it takes them as values). */
function terminalTheme(element: Element) {
  const style = getComputedStyle(element)
  const token = (name: string) => style.getPropertyValue(name).trim()
  return { background: token("--terminal-background"), foreground: token("--terminal-text"), cursor: token("--copper"), selectionBackground: token("--terminal-selection") }
}

interface Live {
  id: string
  stop: AbortController
}

/** Reads the session's output until it ends; true when the shell ended, false when the stream was cut. */
async function follow(id: string, term: Terminal, stop: AbortSignal, onExit: (code: number) => void): Promise<boolean> {
  const reader = await apiStream(`/api/terminal/stream?id=${id}`, stop)
  // The stream starts with what the shell printed so far: the screen is drawn again from it.
  term.reset()
  let buffer = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return false
    const { events, rest } = readEvents(buffer + value)
    buffer = rest
    for (const { event, data } of events) {
      if (event === "data" && typeof data === "string") term.write(data)
      if (event === "exit") {
        onExit(typeof data === "number" ? data : -1)
        return true
      }
    }
  }
}

/** The terminal on the right: a shell in the project folder, with Start Claude to run the agent's command line in it. */
export function TerminalPanel({ hidden }: { hidden: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<{ terminal: Terminal; fit: FitAddon } | undefined>(undefined)
  const live = useRef<Live | undefined>(undefined)
  const [status, setStatus] = useState("")
  const [note, setNote] = useState("")
  const [running, setRunning] = useState(false)

  const queue = useRef(
    new InputQueue(
      async (data) => {
        const id = live.current?.id
        if (id) await api("/api/terminal/input", { id, data })
      },
      (error) => setStatus(error.message),
    ),
  )

  /** Follows a session until its shell ends, coming back after a cut stream; a session the server lost is forgotten. */
  const attach = useCallback(async (id: string) => {
    const terminal = term.current?.terminal
    if (!terminal) return
    live.current?.stop.abort()
    const stop = new AbortController()
    live.current = { id, stop }
    storedSession.write(id)
    setRunning(true)
    while (!stop.signal.aborted) {
      try {
        const ended = await follow(id, terminal, stop.signal, (code) => setStatus(`The shell ended (exit ${code}). New terminal starts another.`))
        if (ended) break
      } catch (error) {
        if (stop.signal.aborted) return
        if ((error as { status?: number }).status === 404) {
          setStatus("The terminal was closed or the Studio restarted. New terminal starts another.")
          break
        }
        setStatus((error as Error).message)
      }
      await new Promise((done) => setTimeout(done, RECONNECT_MS))
    }
    if (live.current?.id === id) {
      storedSession.write(undefined)
      setRunning(false)
    }
  }, [])

  const openNew = useCallback(async () => {
    const terminal = term.current?.terminal
    if (!terminal) return
    const old = live.current
    if (old) {
      old.stop.abort()
      void api("/api/terminal/close", { id: old.id }).catch(() => undefined)
    }
    try {
      const opened = await api<TerminalOpened>("/api/terminal/open", { cols: terminal.cols, rows: terminal.rows })
      setStatus("")
      setNote(agentFilesNote(opened))
      void attach(opened.id)
      terminal.focus()
    } catch (error) {
      setRunning(false)
      setStatus((error as Error).message)
    }
  }, [attach])

  // The terminal is made the first time the panel shows, and lives while the Studio tab does.
  useEffect(() => {
    if (hidden || term.current || !host.current) return
    const terminal = new Terminal({ fontFamily: "Consolas, 'Cascadia Mono', 'DejaVu Sans Mono', monospace", fontSize: 12, cursorBlink: true, scrollback: 5000, theme: terminalTheme(host.current) })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(host.current)
    fit.fit()
    term.current = { terminal, fit }
    terminal.onData((data) => queue.current.push(data))
    let resizeTimer = 0
    terminal.onResize(({ cols, rows }) => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        const id = live.current?.id
        if (id) void api("/api/terminal/resize", { id, cols, rows }).catch(() => undefined)
      }, RESIZE_DELAY_MS)
    })
    const stored = storedSession.read()
    if (stored) void attach(stored)
    else void openNew()
  }, [hidden, attach, openNew])

  // It follows the panel's size while it shows; a hidden panel has none to fit.
  useEffect(() => {
    const box = host.current
    if (!box || hidden) return
    const refit = () => {
      if (box.offsetWidth > 0 && box.offsetHeight > 0) term.current?.fit.fit()
    }
    refit()
    const observer = new ResizeObserver(refit)
    observer.observe(box)
    return () => observer.disconnect()
  }, [hidden])

  // The page going away stops reading; the shell goes on, so a reload finds it.
  useEffect(() => () => live.current?.stop.abort(), [])

  const startClaude = () => {
    queue.current.push(START_CLAUDE)
    term.current?.terminal.focus()
  }

  return (
    <aside className="panel right terminal-panel" id={hidden ? undefined : stripPanelId("right")} role="tabpanel" aria-labelledby={sideTabId("terminal")} hidden={hidden}>
      <div className="terminal-bar hairline-b">
        <button onClick={startClaude} disabled={!running} title="Runs claude in this terminal, in the project folder">
          Start Claude
        </button>
        <button onClick={() => void openNew()} title="Ends this shell and starts a new one in the project folder">
          New terminal
        </button>
      </div>
      {(status || note) && (
        <p className="terminal-note" role="status">
          {status || note}
        </p>
      )}
      <div className="terminal-host" ref={host} />
    </aside>
  )
}

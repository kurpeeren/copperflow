// The Studio's terminal: a shell in the project folder, in a pseudo-terminal from the optional package
// @lydell/node-pty, so an interactive program such as an agent's command line runs in it as in any terminal. The page
// reads the output as an event stream (fetch with the session key in a header) and sends keys and sizes as requests.
// A session outlives its stream, so a reloaded tab finds it again with what it printed; the Studio's close ends all.
import { randomBytes } from "node:crypto"
import type { ServerResponse } from "node:http"
import { HttpError } from "./http-error.js"

/** The part of a node-pty terminal the Studio uses. */
export interface Pty {
  onData(listener: (data: string) => void): unknown
  onExit(listener: (event: { exitCode: number }) => void): unknown
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}

export type PtySpawn = (file: string, args: string[], options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }) => Pty

export interface ShellCommand {
  file: string
  args: string[]
}

export const TERMINAL_MISSING =
  "The terminal needs the optional package @lydell/node-pty, which is not installed here. Install it next to copperflow (npm install -g @lydell/node-pty) and open the terminal again."

/** What a reloaded tab is shown again, at most: the end of the session's output. */
export const SCROLLBACK_CHARS = 200_000
export const MAX_SESSIONS = 4
const HEARTBEAT_MS = 25_000
/** How long an ended shell's output stays for a tab that comes back to it. */
export const ENDED_KEPT_MS = 60_000
/** Output a stream may have waiting to be sent; past it the stream ends and the page, reconnecting, gets the tail. */
export const STREAM_BACKLOG_CHARS = 4 * SCROLLBACK_CHARS
const SESSION_ID = /^[0-9a-f]{16}$/

/** node-pty when it is installed; undefined when it is not (an optional dependency with a native part). */
export async function loadPty(): Promise<PtySpawn | undefined> {
  try {
    const module = (await import("@lydell/node-pty")) as unknown as { spawn: PtySpawn; default?: { spawn: PtySpawn } }
    return module.spawn ?? module.default?.spawn
  } catch {
    return undefined
  }
}

/** The person's shell: PowerShell on Windows, else $SHELL (sh when unset). */
export function defaultShell(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): ShellCommand {
  if (platform === "win32") return { file: "powershell.exe", args: ["-NoLogo"] }
  return { file: env["SHELL"] || "/bin/sh", args: [] }
}

/** The environment a session starts with: this process's, as a terminal that draws colour. */
function shellEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const plain = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
  return { ...plain, TERM: "xterm-256color", COLORTERM: "truecolor" }
}

/** The tail of `text` that fits in `limit` characters, not starting inside a surrogate pair. */
export function keepTail(text: string, limit: number): string {
  if (text.length <= limit) return text
  let start = text.length - limit
  const code = text.charCodeAt(start)
  if (code >= 0xdc00 && code <= 0xdfff) start++
  return text.slice(start)
}

/** The end of a session's output, kept as chunks: joined only when read, trimmed once it grows to twice the limit. */
export class Scrollback {
  private chunks: string[] = []
  private size = 0
  private readonly limit: number

  constructor(limit: number) {
    this.limit = limit
  }

  push(data: string): void {
    this.chunks.push(data)
    this.size += data.length
    if (this.size > 2 * this.limit) {
      const kept = this.text()
      this.chunks = [kept]
      this.size = kept.length
    }
  }

  text(): string {
    return keepTail(this.chunks.join(""), this.limit)
  }
}

interface Session {
  pty: Pty
  output: Scrollback
  listeners: Set<(event: "data" | "exit", data: string | number) => void>
  exitCode?: number
}

export interface TerminalHostOptions {
  /** The folder every session starts in. */
  cwd: string
  /** Starts a terminal; undefined when the package is missing. Tests pass a fake. */
  spawn: () => Promise<PtySpawn | undefined>
  shell?: ShellCommand
  env?: NodeJS.ProcessEnv
}

export class TerminalHost {
  private readonly sessions = new Map<string, Session>()
  private readonly options: TerminalHostOptions
  /** Opens waiting for the pty package, counted so parallel opens cannot pass the limit. */
  private starting = 0

  constructor(options: TerminalHostOptions) {
    this.options = options
  }

  /** Starts a shell of `cols` × `rows` in the project folder. */
  async open(cols: number, rows: number): Promise<{ id: string; shell: string }> {
    if (this.live + this.starting >= MAX_SESSIONS) throw new HttpError(429, `At most ${MAX_SESSIONS} terminals are open at once; close one first`)
    this.starting++
    let spawn: PtySpawn | undefined
    try {
      spawn = await this.options.spawn()
    } finally {
      this.starting--
    }
    if (spawn === undefined) throw new HttpError(501, TERMINAL_MISSING)
    const shell = this.options.shell ?? defaultShell()
    const pty = spawn(shell.file, shell.args, { name: "xterm-256color", cols, rows, cwd: this.options.cwd, env: shellEnv(this.options.env ?? process.env) })
    const id = randomBytes(8).toString("hex")
    const session: Session = { pty, output: new Scrollback(SCROLLBACK_CHARS), listeners: new Set() }
    this.sessions.set(id, session)
    pty.onData((data) => {
      session.output.push(data)
      for (const listener of session.listeners) listener("data", data)
    })
    pty.onExit(({ exitCode }) => {
      session.exitCode = exitCode
      for (const listener of session.listeners) listener("exit", exitCode)
      // An ended shell no longer counts against MAX_SESSIONS; its output stays a minute for a tab that comes back.
      setTimeout(() => {
        if (this.sessions.get(id) === session) this.sessions.delete(id)
      }, ENDED_KEPT_MS).unref()
    })
    return { id, shell: shell.file }
  }

  private session(id: string): Session {
    const session = SESSION_ID.test(id) ? this.sessions.get(id) : undefined
    if (!session) throw new HttpError(404, "No such terminal; it was closed or the Studio restarted")
    return session
  }

  write(id: string, data: string): void {
    const session = this.session(id)
    if (session.exitCode !== undefined) throw new HttpError(404, "The shell has ended; open a new terminal")
    session.pty.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.session(id)
    if (session.exitCode === undefined) session.pty.resize(cols, rows)
  }

  close(id: string): boolean {
    const session = SESSION_ID.test(id) ? this.sessions.get(id) : undefined
    if (!session) return false
    this.sessions.delete(id)
    if (session.exitCode === undefined) session.pty.kill()
    for (const listener of session.listeners) listener("exit", session.exitCode ?? -1)
    return true
  }

  /** The session's output as an event stream: what it printed so far, then each chunk, then "exit" once it ends. */
  stream(id: string, res: ServerResponse, headers: Record<string, string>): void {
    const session = this.session(id)
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", ...headers })
    const send = (event: "data" | "exit", data: string | number) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    const output = session.output.text()
    if (output !== "") send("data", output)
    if (session.exitCode !== undefined) {
      send("exit", session.exitCode)
      res.end()
      return
    }
    const listener = (event: "data" | "exit", data: string | number) => {
      send(event, data)
      // A page that does not read (a throttled tab) is cut off rather than buffered without end; it reconnects later.
      if (event === "exit" || res.writableLength > STREAM_BACKLOG_CHARS) {
        session.listeners.delete(listener)
        res.end()
      }
    }
    session.listeners.add(listener)
    const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS)
    res.on("close", () => {
      clearInterval(heartbeat)
      session.listeners.delete(listener)
    })
  }

  /** Shells still running. */
  get live(): number {
    let running = 0
    for (const session of this.sessions.values()) if (session.exitCode === undefined) running++
    return running
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id)
  }
}

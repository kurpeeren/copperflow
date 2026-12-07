// One terminal of the panel, as the page sees it: opened on the server (or found again after a reload), its output read
// from an event stream, its keys sent in order and in batches, its size told. No DOM: the panel draws it with xterm.
import type { TerminalOpened } from "../../../src/studio/terminal-routes.js"

export type { TerminalOpened }

export interface StreamEvent {
  event: string
  data: unknown
}

/** The complete events in `buffer` (blocks ended by a blank line), and what is left for the next read. */
export function readEvents(buffer: string): { events: StreamEvent[]; rest: string } {
  const events: StreamEvent[] = []
  let rest = buffer
  for (let end = rest.indexOf("\n\n"); end >= 0; end = rest.indexOf("\n\n")) {
    const block = rest.slice(0, end)
    rest = rest.slice(end + 2)
    const event = /^event: (.+)$/m.exec(block)?.[1]
    const data = /^data: (.+)$/m.exec(block)?.[1]
    if (event !== undefined && data !== undefined) events.push({ event, data: JSON.parse(data) as unknown })
  }
  return { events, rest }
}

/**
 * Keys in the order typed: one request at a time, and what was typed while one was on its way goes in the next, so a
 * paste or fast typing is a few requests, never a reordering.
 */
export class InputQueue {
  private waiting = ""
  private sending = false
  private readonly send: (data: string) => Promise<void>
  private readonly onError: (error: Error) => void

  constructor(send: (data: string) => Promise<void>, onError: (error: Error) => void) {
    this.send = send
    this.onError = onError
  }

  push(data: string): void {
    this.waiting += data
    if (!this.sending) void this.flush()
  }

  private async flush(): Promise<void> {
    this.sending = true
    while (this.waiting !== "") {
      const data = this.waiting
      this.waiting = ""
      try {
        await this.send(data)
      } catch (error) {
        this.waiting = ""
        this.onError(error as Error)
      }
    }
    this.sending = false
  }
}

/** What the agent's files line says after a terminal opened. */
export function agentFilesNote(opened: Pick<TerminalOpened, "agentFiles">): string {
  const { written } = opened.agentFiles
  if (written.length === 0) return ""
  return `Wrote ${written.join(" and ")} so an agent started here drives the project.`
}

const STORE_KEY = "copperflow-terminal"

/** The session this tab had open, kept so a reload shows it again; undefined when there is none or no storage. */
export const storedSession = {
  read(): string | undefined {
    try {
      return sessionStorage.getItem(STORE_KEY) ?? undefined
    } catch {
      return undefined
    }
  },
  write(id: string | undefined): void {
    try {
      if (id === undefined) sessionStorage.removeItem(STORE_KEY)
      else sessionStorage.setItem(STORE_KEY, id)
    } catch {
      // without storage a reload opens a new terminal
    }
  },
}

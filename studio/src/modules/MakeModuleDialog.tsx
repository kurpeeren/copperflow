import { useEffect, useId, useState, type FormEvent } from "react"
import { api } from "../api"
import { Dialog } from "../shell/Dialogs"
import { CARD_LIMITS, cardProblem, makeModuleBody, moduleNameProblem, portDrafts, PORT_TYPES, sourceNote, type MakeModulePreview, type ModuleSource, type PortDraft } from "./make-module-form"
import "./modules.css"

const PREVIEW_DELAY_MS = 200

/** What the server says the name would make, asked again a moment after each change of the name. */
function usePreview(source: ModuleSource, name: string): { preview?: MakeModulePreview; problem?: string } {
  const [state, setState] = useState<{ preview?: MakeModulePreview; problem?: string }>({})
  useEffect(() => {
    const problem = moduleNameProblem(name)
    if (problem !== undefined) {
      setState({ problem })
      return
    }
    let current = true
    const id = window.setTimeout(() => {
      api<MakeModulePreview>("/api/make-module", { ...source, name, preview: true }).then(
        (preview) => current && setState({ preview }),
        (error: Error) => current && setState({ problem: error.message }),
      )
    }, PREVIEW_DELAY_MS)
    return () => {
      current = false
      window.clearTimeout(id)
    }
  }, [source, name])
  return state
}

/** The name an open sheet's module starts with: the sheet's own; a selection or an instance starts empty. */
function startName(source: ModuleSource): string {
  if (source.parts || source.instance) return ""
  return source.file.slice(source.file.lastIndexOf("/") + 1).replace(/\.sheet\.tsx$/, "")
}

function PortRows({ ports, onChange }: { ports: PortDraft[]; onChange(next: PortDraft[]): void }) {
  const set = (name: string, change: Partial<PortDraft>) => onChange(ports.map((port) => (port.name === name ? { ...port, ...change } : port)))
  if (ports.length === 0) return <p>The module has no ports.</p>
  return (
    <table className="module-ports" aria-label="Ports">
      <thead>
        <tr>
          <td>Port</td>
          <td>Type</td>
          <td>Carries</td>
        </tr>
      </thead>
      <tbody>
        {ports.map((port) => (
          <tr key={port.name}>
            <td>{port.name}</td>
            <td>
              <select aria-label={`${port.name} type`} value={port.type} onChange={(event) => set(port.name, { type: event.target.value })}>
                <option value="">—</option>
                {PORT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
            </td>
            <td>
              <input aria-label={`${port.name} carries`} value={port.carries} maxLength={CARD_LIMITS.carries} placeholder="5 V in, 30 mA" onChange={(event) => set(port.name, { carries: event.target.value })} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Edit → Make module…: the name, what the module does and each port's type and load, then the module on the shelf. */
export function MakeModuleForm({ source, make, onClose }: { source: ModuleSource; make(body: ReturnType<typeof makeModuleBody>): Promise<boolean>; onClose(): void }) {
  const [name, setName] = useState(() => startName(source))
  const [does, setDoes] = useState<string | undefined>(undefined)
  const [ports, setPorts] = useState<PortDraft[]>([])
  const [replace, setReplace] = useState(false)
  const [busy, setBusy] = useState(false)
  const { preview, problem } = usePreview(source, name.trim())
  // The card written on the sheet fills the fields once; what the person typed is kept when the name changes.
  useEffect(() => {
    if (!preview) return
    setPorts((typed) => portDrafts(preview, typed))
    setDoes((typed) => typed ?? preview.does ?? "")
  }, [preview])
  const id = useId()
  const missing = cardProblem(does ?? "", ports)
  const blocked = !preview || missing !== undefined || (preview.onShelf && !replace) || busy
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (blocked) return
    setBusy(true)
    const made = await make(makeModuleBody(source, name.trim(), does ?? "", ports, replace))
    setBusy(false)
    if (made) onClose()
  }
  return (
    <form className="rules-form make-module-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor={id}>Module name</label>
      <input id={id} value={name} placeholder="RelayDriver" data-default onChange={(event) => setName(event.target.value)} aria-invalid={problem !== undefined && name !== ""} />
      <label htmlFor={`${id}-does`}>What it does</label>
      <input id={`${id}-does`} value={does ?? ""} maxLength={CARD_LIMITS.does} placeholder="12 V relay switched by 3.3 V logic, flyback diode, LED" onChange={(event) => setDoes(event.target.value)} />
      <p>{preview ? sourceNote(preview, source) : problem}</p>
      {preview && <PortRows ports={ports} onChange={setPorts} />}
      {preview?.onShelf && (
        <label className="make-module-replace">
          <input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} />
          Replace the module {preview.name} on the shelf
        </label>
      )}
      {preview && <p className="make-module-note">{missing ?? "The module goes to your shelf NOT verified: only you verify it, with copperflow modules verify."}</p>}
      <button type="submit" disabled={blocked}>
        Make module
      </button>
    </form>
  )
}

export function MakeModuleDialog({ source, make, onClose }: { source: ModuleSource; make(body: ReturnType<typeof makeModuleBody>): Promise<boolean>; onClose(): void }) {
  return (
    <Dialog title="Make module" onClose={onClose} wide>
      <MakeModuleForm source={source} make={make} onClose={onClose} />
    </Dialog>
  )
}

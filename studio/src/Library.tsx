import { useEffect, useRef, useState } from "react"
import type { PartsData } from "./api"
import { originLabel } from "./shell/import-part-form"
import { openPackagesToLook } from "./shell/packages-request"
import { placeAtOnce } from "./pcb/part-place"
import { ModulesSection } from "./modules/ModulesSection"

interface Props {
  parts: PartsData
  /** `atOnce`: the Place button was pressed with the keyboard, so the part is added without a click on the canvas. */
  onPlace(part: string, atOnce?: boolean): void
  /** Library → Import by LCSC number…: opens the dialog. */
  onImport(): void
  /** Library → New part…: opens the dialog. */
  onNewPart(): void
  /** Make module…, and Add on a module: the shelf's and the libraries' blocks. */
  onMakeModule(): void
  onAddModule(module: string): void
  /** Focus the search field now (Shift+F); `onFocused` says it has been done. */
  focus: boolean
  onFocused(): void
}

/** Parts that can be added to the board: the project's library and the built-in parts. */
export function Library({ parts, onPlace, onImport, onNewPart, onMakeModule, onAddModule, focus, onFocused }: Props) {
  const [query, setQuery] = useState("")
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!focus) return
    search.current?.focus()
    onFocused()
  }, [focus, onFocused])
  const needle = query.trim().toLowerCase()
  const matches = (...texts: (string | undefined)[]) => needle === "" || texts.some((t) => t?.toLowerCase().includes(needle))
  const library = parts.library.filter((p) => matches(p.id, p.title, p.mpn, p.footprint))
  const builtin = parts.builtin.filter((name) => matches(name))

  return (
    <div className="library">
      <input
        ref={search}
        className="search"
        type="search"
        placeholder="Search parts and modules"
        aria-label="Search parts and modules"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />

      <h3>
        Project library <span className="count">{parts.library.length}</span>
      </h3>
      <button className="library-import" onClick={onNewPart}>
        New part…
      </button>
      <button className="library-import" onClick={onImport}>
        Import by LCSC number…
      </button>
      <button className="library-import" onClick={openPackagesToLook} title="Search the standard packages, see their pads and shape, and copy a footprint string">
        Packages…
      </button>
      {parts.library.length === 0 && (
        <p className="note">No parts yet. Write one from its datasheet with New part…, import one by its LCSC number, or ask the agent to create one.</p>
      )}
      <ul>
        {library.map((part) => (
          <li key={part.id} className="library-item">
            <div className="text">
              <span className="title">{part.title}</span>
              <span className="meta">
                {part.mpn ?? part.id}, {part.footprint}
              </span>
              {part.origin && <span className="meta">{originLabel(part.origin)}</span>}
            </div>
            <span className={`badge ${part.verified ? "verified" : "unverified"}`} title={part.verified ? `Checked by ${part.verifiedBy}` : "Not checked against the datasheet yet"}>
              {part.verified ? "Verified" : "Unverified"}
            </span>
            <button onClick={(e) => onPlace(part.id, placeAtOnce(e.detail))} aria-label={`Place ${part.title}`}>
              Place
            </button>
          </li>
        ))}
      </ul>

      <ModulesSection needle={needle} onMake={onMakeModule} onAdd={onAddModule} />

      <h3>Built-in parts</h3>
      <ul className="builtin">
        {builtin.map((name) => (
          <li key={name}>
            <button className="chip-button" onClick={(e) => onPlace(name, placeAtOnce(e.detail))} aria-label={`Place a ${name}`}>
              {name}
            </button>
          </li>
        ))}
      </ul>
      <p className="hint">Click Place, then click on the schematic or the PCB where the part goes (Esc stops); Place pressed with Enter or Space adds it at once and Studio picks the spot.</p>
    </div>
  )
}

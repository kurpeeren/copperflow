import { moduleMatches, portsLine } from "./make-module-form"
import { useModuleList } from "./module-store"

interface Props {
  /** The Library's search text, lower case. */
  needle: string
  /** Edit → Make module…, from the Library. */
  onMake(): void
  /** Adds the module to the open circuit as an instance. */
  onAdd(module: string): void
}

/** Library → Modules: the person's shelf and the libraries' modules, each with Add, and Make module…. */
export function ModulesSection({ needle, onMake, onAdd }: Props) {
  const { cards, error } = useModuleList()
  const shown = cards.filter((card) => moduleMatches(card, needle))
  return (
    <>
      <h3>
        Modules <span className="count">{cards.length}</span>
      </h3>
      <button className="library-import" onClick={onMake} title="Make a reusable block of the selected parts, of a sub-sheet or of the open sheet">
        Make module…
      </button>
      {error && <p className="note">{error}</p>}
      {!error && cards.length === 0 && <p className="note">No modules yet. Select the parts of a block (a 3.3 V regulator, a relay driver) and use Make module…; it goes to your shelf for every board.</p>}
      <ul className="modules">
        {shown.map((card) => (
          <li key={card.name} className="library-item module-item">
            <div className="text">
              <span className="title">{card.name}</span>
              {card.does && <span className="meta">{card.does}</span>}
              <span className="meta">
                {portsLine(card)}; {card.parts} part{card.parts === 1 ? "" : "s"}; {card.from}
              </span>
            </div>
            <span className={`badge ${card.verifiedBy ? "verified" : "unverified"}`} title={card.verifiedBy ? `Checked by ${card.verifiedBy}` : "Not checked by a person yet: copperflow modules verify"}>
              {card.verifiedBy ? "Verified" : "Unverified"}
            </span>
            <button onClick={() => onAdd(card.name)} aria-label={`Add ${card.name} to the board`}>
              Add
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}

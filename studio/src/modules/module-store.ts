// The modules the Library lists, fetched again whenever a module is made, and who asked for the Make module dialog:
// the Edit menu or the Library panel; the app shows it over everything else.
import { useEffect, useState, useSyncExternalStore } from "react"
import { api } from "../api"
import type { ModuleCard, ModuleSource } from "./make-module-form"

const listeners = new Set<() => void>()
let version = 0
let request: ModuleSource | undefined

function changed(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const makeModuleRequests = {
  open(source: ModuleSource): void {
    request = source
    changed()
  },
  close(): void {
    request = undefined
    changed()
  },
  current: (): ModuleSource | undefined => request,
  subscribe,
}

/** A module was saved to the shelf: every list fetches again. */
export function modulesChanged(): void {
  version++
  changed()
}

export interface ModuleList {
  cards: ModuleCard[]
  error?: string
}

/** The shelf's and the libraries' modules, fetched on mount and after each change. */
export function useModuleList(): ModuleList {
  const seen = useSyncExternalStore(subscribe, () => version)
  const [list, setList] = useState<ModuleList>({ cards: [] })
  useEffect(() => {
    let current = true
    api<ModuleCard[]>("/api/modules").then(
      (cards) => current && setList({ cards }),
      (error: Error) => current && setList({ cards: [], error: error.message }),
    )
    return () => {
      current = false
    }
  }, [seen])
  return list
}

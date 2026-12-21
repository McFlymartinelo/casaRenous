import type { PersistStorage, StorageValue } from "zustand/middleware"

const WRITE_DELAY_MS = 400

function shallowEqual(a: object, b: object): boolean {
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every((key) => Object.is(left[key], right[key]))
}

/**
 * Stockage local différé : zustand demande une écriture à chaque changement du
 * store, survol compris. On ignore ceux qui ne touchent pas aux données
 * sauvegardées, on regroupe les autres, et on écrit sans attendre quand la page
 * se ferme ou passe en arrière-plan.
 */
export function deferredStorage<S extends object>(): PersistStorage<S> {
  let pending: { name: string; value: StorageValue<S> } | null = null
  let last: S | null = null
  let timer = 0

  function flush() {
    window.clearTimeout(timer)
    if (!pending) return
    const { name, value } = pending
    pending = null
    try {
      window.localStorage.setItem(name, JSON.stringify(value))
    } catch (error) {
      last = null
      console.warn("[planner] Sauvegarde locale impossible.", error)
    }
  }

  window.addEventListener("pagehide", flush)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush()
  })

  return {
    getItem: (name) => {
      const raw = window.localStorage.getItem(name)
      return raw ? (JSON.parse(raw) as StorageValue<S>) : null
    },
    setItem: (name, value) => {
      if (last && shallowEqual(last, value.state)) return
      last = value.state
      pending = { name, value }
      window.clearTimeout(timer)
      timer = window.setTimeout(flush, WRITE_DELAY_MS)
    },
    removeItem: (name) => {
      window.clearTimeout(timer)
      pending = null
      last = null
      window.localStorage.removeItem(name)
    },
  }
}

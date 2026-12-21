import type { FurnitureItem } from "@/types"

/**
 * Déplacement en cours, tenu hors du store.
 *
 * Écrire chaque mouvement de souris dans le store recalculait toute
 * l'interface. Pendant un glisser, seul l'objet 3D bouge ; le store n'est mis à
 * jour qu'une fois, au relâchement.
 */
let live: FurnitureItem | null = null
const listeners = new Set<(item: FurnitureItem | null) => void>()

export function getLive(): FurnitureItem | null {
  return live
}

export function setLive(item: FurnitureItem | null) {
  if (live === item) return
  live = item
  listeners.forEach((listener) => listener(item))
}

export function subscribeLive(listener: (item: FurnitureItem | null) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

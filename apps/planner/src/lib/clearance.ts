import { getCatalogItem, getItemSize } from "@/catalog/catalog"
import { getWalls } from "@/config/house"
import { aabbOf, wallRect } from "@/lib/placement"
import type { FurnitureItem, Point2, Rect2 } from "@/types"

export interface Clearance {
  side: "ouest" | "est" | "sud" | "nord"
  /** Du bord du meuble à l'obstacle, repère du plan. */
  from: Point2
  to: Point2
  distance: number
}

/** Au-delà, l'information n'aide plus à placer un meuble. */
const MAX_DISTANCE = 6
/** En dessous, le meuble touche l'obstacle : rien à afficher. */
const MIN_DISTANCE = 0.03

function boxOf(item: FurnitureItem): { rect: Rect2; bottom: number; top: number } {
  const size = getItemSize(item)
  const bottom = item.elevation ?? getCatalogItem(item.catalogId).elevation ?? 0
  return {
    rect: aabbOf({ x: item.x, z: item.z, w: size.w, d: size.d, rotation: item.rotation }),
    bottom,
    top: bottom + size.h,
  }
}

/**
 * Espace libre autour d'un meuble, mesuré depuis le milieu de chaque côté
 * jusqu'au premier mur ou meuble situé à la même hauteur.
 */
export function clearancesOf(item: FurnitureItem, furniture: FurnitureItem[]): Clearance[] {
  const own = boxOf(item)
  const obstacles = getWalls(item.level).map(wallRect)
  for (const other of furniture) {
    if (other.id === item.id || other.level !== item.level) continue
    if (getCatalogItem(other.catalogId).allowOverlap) continue
    const box = boxOf(other)
    if (box.bottom < own.top && box.top > own.bottom) obstacles.push(box.rect)
  }

  const [x0, z0, x1, z1] = own.rect
  const { x, z } = item
  const result: Clearance[] = []
  const add = (side: Clearance["side"], distances: number[], from: Point2, direction: Point2) => {
    const distance = Math.min(...distances.filter((value) => value > -0.001))
    if (distance < MIN_DISTANCE || distance > MAX_DISTANCE) return
    result.push({
      side,
      from,
      to: [from[0] + direction[0] * distance, from[1] + direction[1] * distance],
      distance,
    })
  }
  const alongX = obstacles.filter((rect) => rect[1] <= z && rect[3] >= z)
  const alongZ = obstacles.filter((rect) => rect[0] <= x && rect[2] >= x)
  add("ouest", alongX.map((rect) => x0 - rect[2]), [x0, z], [-1, 0])
  add("est", alongX.map((rect) => rect[0] - x1), [x1, z], [1, 0])
  add("sud", alongZ.map((rect) => z0 - rect[3]), [x, z0], [0, -1])
  add("nord", alongZ.map((rect) => rect[1] - z1), [x, z1], [0, 1])
  return result
}

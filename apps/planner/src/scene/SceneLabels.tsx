import { useEffect, useMemo, useRef } from "react"
import { useFrame, useThree } from "@react-three/fiber"
import * as THREE from "three"
import { getCatalogItem, getItemSize } from "@/catalog/catalog"
import { getLevel, getRooms, pointInRect, rectArea, rectCenter } from "@/config/house"
import { formatArea, formatDimensions, formatPrice } from "@/lib/format"
import { usePlanner } from "@/store/planner"
import type { LevelId, Rect2, RoomConfig } from "@/types"

type Anchor = { node: HTMLElement; position: THREE.Vector3; priority: number; width: number; height: number }

/** Repères à placer, partagés entre la page et la scène 3D. */
const anchors = new Map<string, Anchor>()
const compass: { arrow: HTMLElement | null } = { arrow: null }
let redraw: (() => void) | null = null

const HOVER_PRIORITY = 1000

function register(key: string, node: HTMLElement | null, position: THREE.Vector3, priority: number) {
  if (node) {
    anchors.set(key, { node, position, priority, width: node.offsetWidth, height: node.offsetHeight })
  } else {
    anchors.delete(key)
  }
  redraw?.()
}

const roomArea = (room: RoomConfig) => room.areaM2 ?? rectArea(room.rect)
const touches = (a: Rect2, b: Rect2) =>
  a[0] <= b[2] + 0.3 && b[0] <= a[2] + 0.3 && a[1] <= b[3] + 0.3 && b[1] <= a[3] + 0.3

/** Zones réunies : les meubles du séjour comptent dans « Pièce de vie ». */
function labelledRooms(level: LevelId) {
  const rooms = getRooms(level)
  const shown = rooms
    .filter((room) => !room.hideLabel)
    .map((room) => ({ room, rects: [room.rect] }))
    .sort((a, b) => roomArea(b.room) - roomArea(a.room))
  for (const hidden of rooms.filter((room) => room.hideLabel)) {
    shown.find(({ room }) => touches(room.rect, hidden.rect))?.rects.push(hidden.rect)
  }
  return shown
}

function Label({
  id,
  position,
  priority,
  className = "",
  title,
  detail,
}: {
  id: string
  position: [number, number, number]
  priority: number
  className?: string
  title: string
  detail: string
}) {
  const node = useRef<HTMLDivElement>(null)
  const [x, y, z] = position
  useEffect(() => {
    register(id, node.current, new THREE.Vector3(x, y, z), priority)
    return () => register(id, null, new THREE.Vector3(), 0)
  }, [detail, id, priority, title, x, y, z])
  return (
    <div ref={node} className={`scene-label ${className}`}>
      <strong>{title}</strong>
      <span>{detail}</span>
    </div>
  )
}

function RoomInfos() {
  const level = usePlanner((state) => state.level)
  const furniture = usePlanner((state) => state.furniture)
  const rooms = useMemo(() => labelledRooms(level), [level])
  const elevation = getLevel(level).elevation
  return rooms.map(({ room, rects }) => {
    const count = furniture.filter(
      (item) => item.level === level && rects.some((rect) => pointInRect([item.x, item.z], rect)),
    ).length
    const [x, z] = room.labelAt ?? rectCenter(room.rect)
    const area = formatArea(roomArea(room))
    return (
      <Label
        key={room.id}
        id={room.id}
        position={[x, elevation + 0.6, -z]}
        priority={roomArea(room)}
        title={room.name}
        detail={count > 0 ? `${area} · ${count} meuble${count > 1 ? "s" : ""}` : area}
      />
    )
  })
}

/** Fiche du meuble survolé ; le meuble sélectionné a déjà la sienne. */
function HoverInfo() {
  const item = usePlanner((state) =>
    state.hoveredId && state.hoveredId !== state.selectedId
      ? state.furniture.find((entry) => entry.id === state.hoveredId)
      : undefined,
  )
  if (!item) return null
  const catalog = getCatalogItem(item.catalogId)
  const { w, d, h } = getItemSize(item)
  const top = getLevel(item.level).elevation + (item.elevation ?? catalog.elevation ?? 0) + h
  const size = formatDimensions(w, d, h)
  return (
    <Label
      id="hover"
      className="scene-label--hover"
      position={[item.x, top + 0.2, -item.z]}
      priority={HOVER_PRIORITY}
      title={catalog.name}
      detail={catalog.price ? `${size} · ${formatPrice(catalog.price)}` : size}
    />
  )
}

export function SceneLabels() {
  const visible = usePlanner(
    (state) => state.ambience.labels && state.view === "3d" && !state.ambience.roof && !state.exporting,
  )
  if (!visible) return null
  return (
    <div className="scene-labels" aria-hidden="true">
      <RoomInfos />
      <HoverInfo />
    </div>
  )
}

export function SceneCompass() {
  return (
    <div className="scene-compass" aria-hidden="true">
      <span className="scene-compass__n">N</span>
      <span
        ref={(node) => {
          compass.arrow = node
          redraw?.()
        }}
        className="scene-compass__arrow"
      >
        ↑
      </span>
    </div>
  )
}

/**
 * Place les étiquettes après chaque image. Quand deux se chevauchent, la pièce
 * la plus grande l'emporte ; l'autre réapparaît en approchant.
 */
export function SceneLabelsDriver() {
  const invalidate = useThree((state) => state.invalidate)
  const point = useMemo(() => new THREE.Vector3(), [])

  useEffect(() => {
    redraw = () => invalidate()
    invalidate()
    return () => {
      redraw = null
    }
  }, [invalidate])

  useFrame(({ camera, size }) => {
    if (compass.arrow) {
      camera.getWorldDirection(point)
      // Le nord est vers -z : la flèche tourne à l'inverse du cap de la caméra.
      compass.arrow.style.transform = `rotate(${-Math.atan2(point.x, -point.z)}rad)`
    }
    if (anchors.size === 0) return
    const placed: [number, number, number, number][] = []
    for (const anchor of [...anchors.values()].sort((a, b) => b.priority - a.priority)) {
      const { node, width, height } = anchor
      point.copy(anchor.position).project(camera)
      const x = ((point.x + 1) / 2) * size.width - width / 2
      const y = ((1 - point.y) / 2) * size.height - height / 2
      const shown =
        point.z < 1 &&
        x > -width && x < size.width && y > -height && y < size.height &&
        placed.every(([px, py, pw, ph]) => x > px + pw + 4 || px > x + width + 4 || y > py + ph + 4 || py > y + height + 4)
      const visibility = shown ? "visible" : "hidden"
      if (node.style.visibility !== visibility) node.style.visibility = visibility
      if (!shown) continue
      placed.push([x, y, width, height])
      node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`
    }
  })

  return null
}

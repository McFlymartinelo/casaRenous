import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Html, Line } from "@react-three/drei"
import { useThree, type ThreeEvent } from "@react-three/fiber"
import type { Group } from "three"
import { getCatalogItem, getItemSize, getVariant } from "@/catalog/catalog"
import { getLevel, roomAt } from "@/config/house"
import { formatDimensions, formatPrice } from "@/lib/format"
import { degToRad, snapRotation } from "@/lib/placement"
import { applyRotation, moveFootprint, resolveRotation } from "@/lib/place"
import { usePlanner } from "@/store/planner"
import type { FurnitureItem, Point2 } from "@/types"
import { LockIcon } from "@/components/Icons"
import { getLive, setLive, subscribeLive } from "./live"
import { requestShadows } from "./RenderDriver"
import { sceneApi } from "./scene-api"
import { AutoMerge } from "./AutoMerge"
import { StaticBatch } from "./StaticBatch"
import { FurnitureModel, PARAMETRIC_KINDS } from "./furniture/models"

interface DragState {
  id: string
  mode: "move" | "rotate"
  offset: Point2
  startAngle: number
  startRotation: number
}

let dragState: DragState | null = null

const MOUNT_PER_FRAME = 4

/** Les repères de sélection ne doivent pas intercepter la souris. */
const noRaycast = () => null

function pointerAngle(point: Point2, center: Point2): number {
  return (Math.atan2(point[0] - center[0], point[1] - center[1]) * 180) / Math.PI
}

export function FurnitureLayer({ showUpper }: { showUpper: boolean }) {
  const furniture = usePlanner((state) => state.furniture)
  // La maison d'abord, puis quelques meubles par image : l'interface répond
  // pendant le chargement.
  const [mounted, setMounted] = useState(0)
  const complete = mounted >= furniture.length
  useEffect(() => {
    if (complete) return
    const frame = requestAnimationFrame(() => setMounted((count) => count + MOUNT_PER_FRAME))
    return () => cancelAnimationFrame(frame)
  }, [complete, mounted])
  useEffect(() => {
    if (complete) setMounted(Number.POSITIVE_INFINITY)
    requestShadows(300)
  }, [complete])
  return (
    <group>
      {furniture
        .slice(0, mounted)
        .filter((item) => item.level === "rdc" || (showUpper && item.level === "etage"))
        .map((item) => (
          <FurniturePiece key={item.id} item={item} />
        ))}
      <StaticBatch ready={complete} />
    </group>
  )
}

const FurniturePiece = memo(function FurniturePiece({ item }: { item: FurnitureItem }) {
  const root = useRef<Group>(null)
  const selected = usePlanner((state) => state.selectedId === item.id)
  const hovered = usePlanner((state) => state.hoveredId === item.id)
  const tool = usePlanner((state) => state.tool)
  const view = usePlanner((state) => state.view)
  const activeLevel = usePlanner((state) => state.level)
  const exporting = usePlanner((state) => state.exporting)
  const select = usePlanner((state) => state.select)
  const hover = usePlanner((state) => state.hover)
  const setDragging = usePlanner((state) => state.setDragging)
  const setRotating = usePlanner((state) => state.setRotating)
  const beginTransaction = usePlanner((state) => state.beginTransaction)
  const controls = useThree((state) => state.controls) as { enabled: boolean } | null
  const level = getLevel(item.level)
  const catalog = getCatalogItem(item.catalogId)
  const size = getItemSize(item)
  const variant = getVariant(catalog, item.variantId)
  const baseY = level.elevation + (item.elevation ?? catalog.elevation ?? 0)
  // Les meubles de l'autre niveau restent visibles comme contexte, mais ne
  // doivent pas être éditables : screenToFloor projette sur le niveau actif.
  const enabled = !exporting && view !== "walk" && item.level === activeLevel
  const parametric = PARAMETRIC_KINDS.has(catalog.kind)
  const modelItem = useMemo(
    () => (parametric ? { ...catalog, w: size.w, d: size.d, h: size.h } : catalog),
    [catalog, parametric, size.d, size.h, size.w],
  )
  // Mémorisé : sélectionner ou survoler un meuble ne reconstruit pas son modèle.
  const model = useMemo(
    () => <FurnitureModel item={modelItem} variant={variant} seed={item.id} />,
    [item.id, modelItem, variant],
  )

  // Pendant un glisser, on place l'objet 3D directement ; s'il est annulé, on
  // le remet à sa position enregistrée.
  useLayoutEffect(() => {
    let moved = false
    const place = (entry: FurnitureItem) => {
      root.current?.position.set(entry.x, baseY, -entry.z)
      root.current?.rotation.set(0, -degToRad(entry.rotation), 0)
    }
    return subscribeLive((live) => {
      if (live?.id === item.id) {
        moved = true
        place(live)
      } else if (moved) {
        moved = false
        const saved = usePlanner.getState().furniture.find((entry) => entry.id === item.id)
        if (saved) place(saved)
      }
    })
  }, [baseY, item.id])

  function handlePointerDown(event: ThreeEvent<PointerEvent>) {
    if (!enabled) return
    event.stopPropagation()
    select(item.id)
    // Un meuble verrouillé reste sélectionnable (et déverrouillable) mais ne
    // démarre aucun glisser ni rotation.
    if (item.locked || (tool !== "move" && tool !== "rotate")) return
    const point = sceneApi.current.screenToFloor?.(event.nativeEvent.clientX, event.nativeEvent.clientY)
    if (!point) return
    beginTransaction()
    if (controls) controls.enabled = false
    if (tool === "move") {
      dragState = {
        id: item.id,
        mode: "move",
        offset: [item.x - point[0], item.z - point[1]],
        startAngle: 0,
        startRotation: item.rotation,
      }
      setDragging(item.id)
    } else {
      dragState = {
        id: item.id,
        mode: "rotate",
        offset: [0, 0],
        startAngle: pointerAngle(point, [item.x, item.z]),
        startRotation: item.rotation,
      }
      setRotating(item.id)
    }
    document.body.style.cursor = tool === "move" ? "grabbing" : "ew-resize"
  }

  return (
    <group
      ref={root}
      name={`furniture-${item.id}`}
      position={[item.x, baseY, -item.z]}
      rotation={[0, -degToRad(item.rotation), 0]}
      onPointerDown={handlePointerDown}
      onPointerOver={(event) => {
        if (!enabled) return
        event.stopPropagation()
        hover(item.id)
        if (item.locked) document.body.style.cursor = "not-allowed"
        else if (tool === "move") document.body.style.cursor = "grab"
        else if (tool === "rotate") document.body.style.cursor = "ew-resize"
      }}
      onPointerOut={() => {
        hover(null)
        document.body.style.cursor = "auto"
      }}
      onDoubleClick={(event) => {
        if (!enabled || item.locked) return
        event.stopPropagation()
        applyRotation(item, item.rotation + 90)
      }}
    >
      <group
        name="furniture-body"
        scale={
          parametric
            ? [1, 1, 1]
            : [
                size.w / Math.max(catalog.w, 0.001),
                size.h / Math.max(catalog.h, 0.001),
                size.d / Math.max(catalog.d, 0.001),
              ]
        }
      >
        {catalog.model ? (
          // Les modèles GLB (voitures, carport…) ont leurs propres matériaux et
          // transformations : on ne les fusionne pas pour éviter toute altération.
          model
        ) : (
          <AutoMerge key={`${item.variantId}-${size.w}-${size.d}-${size.h}`}>
            {model}
          </AutoMerge>
        )}
      </group>
      {selected || hovered ? (
        <SelectionEdges
          width={size.w}
          depth={size.d}
          selected={selected}
          locked={Boolean(item.locked)}
        />
      ) : null}
      {selected ? <SelectionOverlay item={item} /> : null}
    </group>
  )
})

function SelectionEdges({
  width,
  depth,
  selected,
  locked,
}: {
  width: number
  depth: number
  selected: boolean
  locked: boolean
}) {
  const y = 0.012
  const hw = width / 2
  const hd = depth / 2
  const points: [number, number, number][] = [
    [-hw, y, -hd],
    [hw, y, -hd],
    [hw, y, hd],
    [-hw, y, hd],
    [-hw, y, -hd],
  ]
  const color = locked ? "#d9a441" : selected ? "#67a879" : "#a9c2ad"
  return (
    <group>
      <Line
        points={points}
        color={color}
        lineWidth={selected ? 1.7 : 1}
        dashed={selected}
        dashSize={0.09}
        gapSize={0.06}
        transparent
        opacity={selected ? 0.95 : 0.5}
      />
      {selected
        ? [
            [-hw, -hd],
            [hw, -hd],
            [hw, hd],
            [-hw, hd],
          ].map(([x, z], index) => (
            <mesh key={index} position={[x!, y + 0.006, z!]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[0.09, 0.09]} />
              <meshBasicMaterial color={locked ? "#f6e3b8" : "#d9f2dd"} />
            </mesh>
          ))
        : null}
      {selected ? (
        <mesh position={[0, y + 0.008, -hd - 0.08]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.055, 0.085, 24]} />
          <meshBasicMaterial color={locked ? "#d9a441" : "#67a879"} />
        </mesh>
      ) : null}
    </group>
  )
}

/** Pièce sous le meuble : seule étiquette recalculée pendant un déplacement. */
function RoomLabel({ item }: { item: FurnitureItem }) {
  const nameAt = (entry: FurnitureItem) => roomAt(entry.level, [entry.x, entry.z])?.name ?? null
  const [name, setName] = useState(() => nameAt(item))
  useEffect(() => {
    setName(nameAt(item))
    return subscribeLive((live) => {
      if (live?.id === item.id) setName(nameAt(live))
    })
  }, [item])
  return name ? <span className="selection-label__room">{name}</span> : null
}

/**
 * Volume de sélection, en coordonnées locales du meuble : il suit donc son
 * groupe pendant un glisser sans être recalculé.
 */
function SelectionOverlay({ item }: { item: FurnitureItem }) {
  const view = usePlanner((state) => state.view)
  const exporting = usePlanner((state) => state.exporting)
  const catalog = getCatalogItem(item.catalogId)
  const { w, d, h } = getItemSize(item)

  const { bottom, top, edges } = useMemo(() => {
    const corners: [number, number][] = [
      [-w / 2, -d / 2],
      [w / 2, -d / 2],
      [w / 2, d / 2],
      [-w / 2, d / 2],
    ]
    const loop = (y: number) =>
      [...corners, corners[0]!].map(([x, z]) => [x, y, z] as [number, number, number])
    return {
      bottom: loop(0.015),
      top: loop(h + 0.015),
      edges: corners.flatMap(([x, z]) => [
        [x, 0.015, z] as [number, number, number],
        [x, h + 0.015, z] as [number, number, number],
      ]),
    }
  }, [d, h, w])

  if (view === "walk" || exporting) return null

  return (
    <group>
      <Line points={bottom} color="#5f9c70" lineWidth={1.8} dashed dashSize={0.08} gapSize={0.055} raycast={noRaycast} />
      <Line points={top} color="#7fb68f" lineWidth={1.4} dashed dashSize={0.07} gapSize={0.06} raycast={noRaycast} />
      <Line points={edges} segments color="#7fb68f" lineWidth={1} transparent opacity={0.7} raycast={noRaycast} />
      <Line
        points={[
          [0, 0.02, 0],
          [0, h + 0.15, 0],
        ]}
        color="#d18b5a"
        lineWidth={1.4}
        dashed
        dashSize={0.05}
        gapSize={0.035}
        raycast={noRaycast}
      />
      <mesh position={[0, h + 0.15, 0]} raycast={noRaycast}>
        <sphereGeometry args={[0.035, 16, 12]} />
        <meshBasicMaterial color="#e4a06b" />
      </mesh>
      <Html
        position={[0, 0.11, d / 2 + 0.12]}
        center
        zIndexRange={[20, 0]}
        style={{ pointerEvents: "none", userSelect: "none" }}
      >
        <div className={`selection-label${item.locked ? " selection-label--locked" : ""}`}>
          {item.locked ? (
            <span className="selection-label__lock" title="Emplacement verrouillé">
              <LockIcon size={11} />
            </span>
          ) : null}
          <span className="selection-label__name">{catalog.name}</span>
          <span className="selection-label__dims">
            {formatDimensions(w, d, h)}
          </span>
          {catalog.price ? (
            <span className="selection-label__price">{formatPrice(catalog.price)}</span>
          ) : null}
          <RoomLabel item={item} />
        </div>
      </Html>
    </group>
  )
}

export function DragController() {
  const draggingId = usePlanner((state) => state.draggingId)
  const rotatingId = usePlanner((state) => state.rotatingId)
  const controls = useThree((state) => state.controls) as { enabled: boolean } | null
  const setEvents = useThree((state) => state.setEvents)
  const active = draggingId ?? rotatingId

  useEffect(() => {
    if (!active) return
    const state = () => usePlanner.getState()
    // Inutile de chercher le meuble survolé tant que l'un d'eux est tenu.
    setEvents({ enabled: false })

    function finish(save: boolean) {
      const live = getLive()
      if (save && live) {
        state().updateLive(live.id, { x: live.x, z: live.z, rotation: live.rotation })
        state().commitTransaction()
      } else {
        state().cancelTransaction()
      }
      setLive(null)
      state().setDragging(null)
      state().setRotating(null)
      dragState = null
      document.body.style.cursor = "auto"
    }

    function onMove(event: PointerEvent) {
      if (!dragState) return
      const drag = dragState
      const live = getLive()
      const item = live?.id === drag.id ? live : state().furniture.find((entry) => entry.id === drag.id)
      if (!item || item.locked) return
      const point = sceneApi.current.screenToFloor?.(event.clientX, event.clientY)
      if (!point) return
      if (drag.mode === "move") {
        const result = moveFootprint(item, [point[0] + drag.offset[0], point[1] + drag.offset[1]])
        if (result.valid && (result.x !== item.x || result.z !== item.z)) {
          setLive({ ...item, x: result.x, z: result.z })
        }
      } else {
        const angle = pointerAngle(point, [item.x, item.z])
        const next = snapRotation(drag.startRotation + angle - drag.startAngle, state().rotationStep)
        const patch = next !== item.rotation ? resolveRotation(item, next) : null
        if (patch) setLive({ ...item, ...patch })
      }
    }

    const end = () => finish(true)
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") finish(false)
    }

    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", end)
    window.addEventListener("pointercancel", end)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", end)
      window.removeEventListener("pointercancel", end)
      window.removeEventListener("keydown", onKey)
      setEvents({ enabled: true })
      if (controls) controls.enabled = true
    }
  }, [active, controls, setEvents])

  return null
}

export function FloorInteractions() {
  const level = usePlanner((state) => state.level)
  const tool = usePlanner((state) => state.tool)
  const select = usePlanner((state) => state.select)
  const addMeasurePoint = usePlanner((state) => state.addMeasurePoint)
  const exporting = usePlanner((state) => state.exporting)
  const elevation = getLevel(level).elevation
  const view = usePlanner((state) => state.view)

  if (exporting || view === "walk") return null
  return (
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      position={[3.5, elevation + 0.004, 6.9]}
      renderOrder={-1}
      onPointerDown={(event) => {
        event.stopPropagation()
        if (tool === "measure") {
          addMeasurePoint([event.point.x, -event.point.z])
        } else {
          select(null)
        }
      }}
    >
      <planeGeometry args={[40, 40]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  )
}

export function MeasureOverlay() {
  const points = usePlanner((state) => state.measurePoints)
  const tool = usePlanner((state) => state.tool)
  const exporting = usePlanner((state) => state.exporting)
  const level = usePlanner((state) => state.level)
  const elevation = getLevel(level).elevation
  if (tool !== "measure" || exporting || points.length === 0) return null
  const [a, b] = points
  const distance = a && b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0
  const mid: [number, number, number] | null = a && b ? [(a[0] + b[0]) / 2, elevation + 0.05, -(a[1] + b[1]) / 2] : null
  return (
    <group>
      {a ? (
        <mesh position={[a[0], elevation + 0.02, -a[1]]}>
          <sphereGeometry args={[0.035, 16, 12]} />
          <meshBasicMaterial color="#d18b5a" />
        </mesh>
      ) : null}
      {b ? (
        <mesh position={[b[0], elevation + 0.02, -b[1]]}>
          <sphereGeometry args={[0.035, 16, 12]} />
          <meshBasicMaterial color="#d18b5a" />
        </mesh>
      ) : null}
      {a && b ? (
        <>
          <Line
            points={[
              [a[0], elevation + 0.03, -a[1]],
              [b[0], elevation + 0.03, -b[1]],
            ]}
            color="#d18b5a"
            lineWidth={2}
          />
          <Html position={mid ?? [0, 0, 0]} center style={{ pointerEvents: "none" }}>
            <div className="measure-label">{distance.toFixed(2).replace(".", ",")} m</div>
          </Html>
        </>
      ) : null}
    </group>
  )
}

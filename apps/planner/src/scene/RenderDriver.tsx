import { useEffect, useRef } from "react"
import { useFrame, useThree } from "@react-three/fiber"
import * as THREE from "three"
import { usePlanner } from "@/store/planner"
import { getLive, subscribeLive } from "./live"

/**
 * Pilote du rendu à la demande (`frameloop="demand"`).
 *
 * Une scène immobile n'est pas redessinée. Après une action, on dessine
 * encore `SETTLE_MS`, le temps que les portes et les murs en coupe arrivent au
 * repos. La visite à pied, elle, rend en continu.
 *
 * Tant que la vue bouge (caméra ou meuble tenu), on allège l'image : résolution
 * réduite et pas d'occlusion ambiante. La pleine qualité revient à l'arrêt.
 */
const SETTLE_MS = 700
const STARTUP_MS = 3000
const MOTION_HOLD_MS = 200
/** Meuble tenu : l'ombre suit à ce rythme plutôt qu'à chaque image. */
const LIVE_SHADOW_MS = 100
/**
 * Écart de caméra par image en dessous duquel rien ne bouge à l'œil (0,2 mm).
 * L'amortissement met des centaines d'images à s'éteindre exactement : sans ce
 * seuil, l'image resterait allégée plusieurs secondes après chaque geste.
 */
const CAMERA_EPSILON = 2e-4

function sameView(a: THREE.Matrix4, b: THREE.Matrix4) {
  const other = b.elements
  return a.elements.every((value, index) => Math.abs(value - (other[index] ?? 0)) < CAMERA_EPSILON)
}

export const renderPacing = {
  /**
   * Vrai lorsque la dernière image a demandé la suivante : l'écart entre ces
   * deux images mesure alors le temps de rendu réel, et non une pause.
   */
  continuous: false,
  /** Vrai pendant un mouvement de caméra ou de meuble. */
  moving: false,
}

let shadowUntil = 0

/** Demande de recalculer les ombres pendant `duration` ms (elles sont figées sinon). */
export function requestShadows(duration = 0) {
  shadowUntil = Math.max(shadowUntil, performance.now() + duration)
}

export function RenderDriver({ restDpr, motionDpr }: { restDpr: number; motionDpr: number }) {
  const gl = useThree((state) => state.gl)
  const invalidate = useThree((state) => state.invalidate)
  const view = usePlanner((state) => state.view)
  const until = useRef(performance.now() + STARTUP_MS)
  const movingUntil = useRef(0)
  const lastShadow = useRef(0)
  const shadowPending = useRef(true)
  const lastCamera = useRef({ matrix: new THREE.Matrix4(), projection: new THREE.Matrix4() })

  useEffect(() => {
    function kick() {
      until.current = Math.max(until.current, performance.now() + SETTLE_MS)
      invalidate()
    }
    function onPointerMove(event: PointerEvent) {
      // Simple survol : le store (meuble survolé) relance le rendu si besoin.
      if (event.buttons !== 0) kick()
    }
    // Les ombres ne changent que si un objet ou le soleil bouge, jamais avec la
    // caméra : on les fige pour ne pas redessiner toute la scène deux fois.
    gl.shadowMap.autoUpdate = false
    requestShadows(STARTUP_MS)

    const element = gl.domElement
    element.addEventListener("pointerdown", kick)
    element.addEventListener("pointerup", kick)
    element.addEventListener("pointermove", onPointerMove)
    element.addEventListener("wheel", kick, { passive: true })
    window.addEventListener("keydown", kick)
    window.addEventListener("keyup", kick)
    window.addEventListener("resize", kick)
    document.addEventListener("visibilitychange", kick)
    const unsubscribe = usePlanner.subscribe((state, previous) => {
      if (state.hoveredId !== previous.hoveredId) invalidate()
      if (
        state.furniture !== previous.furniture ||
        state.openDoors !== previous.openDoors ||
        state.ambience !== previous.ambience ||
        state.level !== previous.level ||
        state.view !== previous.view ||
        state.quality !== previous.quality ||
        state.lite !== previous.lite
      ) {
        requestShadows(SETTLE_MS)
        kick()
      } else if (
        state.selectedId !== previous.selectedId ||
        state.measurePoints !== previous.measurePoints ||
        state.tool !== previous.tool ||
        state.exporting !== previous.exporting
      ) {
        kick()
      }
    })
    const unsubscribeLive = subscribeLive(() => {
      shadowPending.current = true
      kick()
    })
    const manager = THREE.DefaultLoadingManager
    const previousOnLoad = manager.onLoad
    manager.onLoad = () => {
      previousOnLoad?.()
      requestShadows(SETTLE_MS)
      kick()
    }
    kick()
    return () => {
      gl.shadowMap.autoUpdate = true
      element.removeEventListener("pointerdown", kick)
      element.removeEventListener("pointerup", kick)
      element.removeEventListener("pointermove", onPointerMove)
      element.removeEventListener("wheel", kick)
      window.removeEventListener("keydown", kick)
      window.removeEventListener("keyup", kick)
      window.removeEventListener("resize", kick)
      document.removeEventListener("visibilitychange", kick)
      unsubscribe()
      unsubscribeLive()
      manager.onLoad = previousOnLoad
    }
  }, [gl, invalidate])

  useFrame((state) => {
    const now = performance.now()
    const { camera } = state
    camera.updateMatrixWorld()
    const last = lastCamera.current
    if (!sameView(last.matrix, camera.matrixWorld) || !last.projection.equals(camera.projectionMatrix)) {
      movingUntil.current = now + MOTION_HOLD_MS
    }
    last.matrix.copy(camera.matrixWorld)
    last.projection.copy(camera.projectionMatrix)
    const moving = now < movingUntil.current || getLive() !== null
    const continuous = view === "walk" || moving || now < until.current

    const dpr = moving ? motionDpr : restDpr
    // Directement sur le moteur, pas via `state.setDpr` : <Canvas> réapplique sa
    // prop `dpr` à chaque rendu React, ce qui viderait l'image déjà affichée.
    if (gl.getPixelRatio() !== dpr) gl.setPixelRatio(dpr)

    if (now < shadowUntil) shadowPending.current = true
    if (shadowPending.current && (!getLive() || now - lastShadow.current > LIVE_SHADOW_MS)) {
      gl.shadowMap.needsUpdate = true
      lastShadow.current = now
      shadowPending.current = false
    }

    renderPacing.moving = moving
    renderPacing.continuous = continuous
    if (continuous) invalidate()
  })

  return null
}

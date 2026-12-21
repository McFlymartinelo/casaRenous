import { useEffect, useRef } from "react"
import { useFrame, useThree } from "@react-three/fiber"
import * as THREE from "three"
import { usePlanner } from "@/store/planner"

/**
 * Pilote du rendu à la demande (`frameloop="demand"`).
 *
 * Une scène immobile n'est plus redessinée 60 fois par seconde : sur un
 * portable sans ventilateur (MacBook Air), le rendu continu fait chauffer la
 * machine, qui ralentit d'elle-même et vide la batterie.
 *
 * Après chaque activité (souris, clavier, changement dans le store, chargement
 * d'une ressource), on continue de dessiner pendant `SETTLE_MS` : le temps que
 * les animations amorties (portes, murs en coupe, inertie de la caméra)
 * arrivent au repos. La visite à pied, elle, rend en continu.
 */
const SETTLE_MS = 1400
const STARTUP_MS = 3000

/**
 * Vrai lorsque la dernière image a demandé la suivante : l'écart entre ces
 * deux images mesure alors le temps de rendu réel, même s'il dure 300 ms
 * (rendu logiciel), et non une pause de l'utilisateur.
 */
export const renderPacing = { continuous: false }

export function RenderDriver() {
  const gl = useThree((state) => state.gl)
  const invalidate = useThree((state) => state.invalidate)
  const view = usePlanner((state) => state.view)
  const until = useRef(performance.now() + STARTUP_MS)

  useEffect(() => {
    function kick() {
      until.current = Math.max(until.current, performance.now() + SETTLE_MS)
      invalidate()
    }
    function onPointerMove(event: PointerEvent) {
      // Simple survol : le store (meuble survolé) relance le rendu si besoin.
      if (event.buttons !== 0) kick()
    }
    const element = gl.domElement
    element.addEventListener("pointerdown", kick)
    element.addEventListener("pointerup", kick)
    element.addEventListener("pointermove", onPointerMove)
    element.addEventListener("wheel", kick, { passive: true })
    window.addEventListener("keydown", kick)
    window.addEventListener("keyup", kick)
    window.addEventListener("resize", kick)
    document.addEventListener("visibilitychange", kick)
    const unsubscribe = usePlanner.subscribe(kick)
    const manager = THREE.DefaultLoadingManager
    const previousOnLoad = manager.onLoad
    manager.onLoad = () => {
      previousOnLoad?.()
      kick()
    }
    kick()
    return () => {
      element.removeEventListener("pointerdown", kick)
      element.removeEventListener("pointerup", kick)
      element.removeEventListener("pointermove", onPointerMove)
      element.removeEventListener("wheel", kick)
      window.removeEventListener("keydown", kick)
      window.removeEventListener("keyup", kick)
      window.removeEventListener("resize", kick)
      document.removeEventListener("visibilitychange", kick)
      unsubscribe()
      manager.onLoad = previousOnLoad
    }
  }, [gl, invalidate])

  useFrame(() => {
    const continuous = view === "walk" || performance.now() < until.current
    renderPacing.continuous = continuous
    if (continuous) invalidate()
  })

  return null
}

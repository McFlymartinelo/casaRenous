import { useEffect, useRef, type RefObject } from "react"
import { useFrame } from "@react-three/fiber"
import { renderPacing } from "./RenderDriver"

const REFRESH_MS = 250
const REST_MS = 400

/**
 * Compteur d'images par seconde, toujours visible.
 *
 * Écrit directement dans la page : passer par React à chaque mesure ralentirait
 * ce que l'on mesure. La scène n'étant pas redessinée à l'arrêt, seul l'écart
 * entre deux images qui se suivent compte ; au repos, la dernière valeur reste.
 */
export function FpsMeter({ target }: { target: RefObject<HTMLSpanElement | null> }) {
  const last = useRef(0)
  const chained = useRef(false)
  const elapsed = useRef(0)
  const frames = useRef(0)
  const value = useRef(0)
  const restTimer = useRef(0)

  function show(resting: boolean) {
    const node = target.current
    if (!node) return
    const fps = value.current
    node.textContent = `${fps > 0 ? fps : "–"} i/s${resting ? " · repos" : ""}`
    node.dataset.level = fps === 0 ? "" : fps >= 50 ? "good" : fps >= 30 ? "fair" : "poor"
  }

  useEffect(() => () => window.clearTimeout(restTimer.current), [])

  useFrame(() => {
    const now = performance.now()
    // Au-delà d'une seconde, c'est le navigateur qui a mis la page en veille.
    const awake = document.visibilityState === "visible" && now - last.current < 1000
    if (chained.current && awake) {
      elapsed.current += now - last.current
      frames.current += 1
      if (elapsed.current >= REFRESH_MS) {
        value.current = Math.round((frames.current * 1000) / elapsed.current)
        elapsed.current = 0
        frames.current = 0
        show(false)
      }
    } else {
      elapsed.current = 0
      frames.current = 0
    }
    last.current = now
    chained.current = renderPacing.continuous
    // Un seul minuteur à la fois, armé quand la série d'images se termine.
    if (!renderPacing.continuous) {
      window.clearTimeout(restTimer.current)
      restTimer.current = window.setTimeout(() => {
        if (performance.now() - last.current >= REST_MS - 20) show(true)
      }, REST_MS)
    }
  })

  return null
}

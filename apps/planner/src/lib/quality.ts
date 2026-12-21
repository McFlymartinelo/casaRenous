import type { QualityTier } from "@/types"

/**
 * Choix du palier de qualité au démarrage.
 *
 * Sans cela, la scène démarre toujours en « high » et ne descend qu'après
 * plusieurs secondes saccadées (préchauffage + hystérésis du moniteur), avec
 * une recompilation des shaders à chaque changement. On part donc :
 *  1. du mode léger forcé (`?lite=1` ou bouton de l'interface) ;
 *  2. sinon du dernier palier mesuré sur cette machine ;
 *  3. sinon d'une estimation à partir de la carte graphique et du processeur.
 */

const STORAGE_KEY = "casa-planner-quality-v1"

type Stored = { tier?: QualityTier; lite?: boolean }

const TIERS: QualityTier[] = ["low", "medium", "high"]

function readStored(): Stored {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Stored
    return {
      tier: parsed.tier && TIERS.includes(parsed.tier) ? parsed.tier : undefined,
      lite: typeof parsed.lite === "boolean" ? parsed.lite : undefined,
    }
  } catch {
    return {}
  }
}

function writeStored(patch: Stored) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readStored(), ...patch }))
  } catch {
    /* stockage indisponible (navigation privée) : on se contente de la session */
  }
}

/** Valeur du paramètre d'URL `lite` : true / false, ou null s'il est absent. */
function liteFromUrl(): boolean | null {
  if (typeof window === "undefined") return null
  const value = new URLSearchParams(window.location.search).get("lite")
  if (value === null) return null
  return value !== "0" && value !== "false"
}

let cachedRenderer: string | null = null

/** Nom de la carte graphique vu par le navigateur (vide si WebGL est absent). */
export function gpuRenderer(): string {
  if (cachedRenderer !== null) return cachedRenderer
  cachedRenderer = readRenderer()
  return cachedRenderer
}

/**
 * Rendu logiciel : le navigateur dessine la 3D avec le processeur (accélération
 * matérielle désactivée, pilote absent ou carte refusée). Chaque image coûte
 * alors des centaines de millisecondes et sature le processeur : on passe
 * d'office en mode léger.
 */
export function isSoftwareRenderer(): boolean {
  return /swiftshader|llvmpipe|softpipe|software|basic render driver|warp/i.test(gpuRenderer())
}

function readRenderer(): string {
  try {
    const canvas = document.createElement("canvas")
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl")
    if (!gl) return ""
    const info = gl.getExtension("WEBGL_debug_renderer_info")
    const name = info
      ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER))
    gl.getExtension("WEBGL_lose_context")?.loseContext()
    return name
  } catch {
    return ""
  }
}

/** Estimation grossière : le moniteur de FPS corrige ensuite dans les deux sens. */
export function estimateTier(): QualityTier {
  if (typeof window === "undefined") return "high"
  const renderer = gpuRenderer()
  if (!renderer) return "low"
  // Rendu logiciel ou puces graphiques intégrées anciennes.
  if (isSoftwareRenderer()) return "low"
  if (/mali-[4t]|adreno \(tm\) [345]\d\d/i.test(renderer)) return "low"
  if (/intel.*(hd graphics|uhd graphics|iris(?! xe))/i.test(renderer)) return "low"
  if (/apple m\d|nvidia|geforce|rtx|radeon (rx|pro)/i.test(renderer)) return "high"

  // Safari masque le nom réel (« Apple GPU ») : on s'appuie sur le processeur.
  // Un MacBook Air Intel annonce 4 fils d'exécution, une puce Apple M au moins 8.
  const cores = navigator.hardwareConcurrency || 4
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  if (cores <= 2 || (memory !== undefined && memory <= 2)) return "low"
  if (cores <= 4 || (memory !== undefined && memory <= 4)) return "medium"
  return "high"
}

export function isLiteMode(): boolean {
  return liteFromUrl() ?? readStored().lite ?? (typeof window !== "undefined" && isSoftwareRenderer())
}

export function initialTier(): QualityTier {
  if (isLiteMode()) return "low"
  return readStored().tier ?? estimateTier()
}

export function rememberTier(tier: QualityTier) {
  writeStored({ tier })
}

export function rememberLite(lite: boolean) {
  writeStored({ lite })
}

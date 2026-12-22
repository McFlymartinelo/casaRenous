/**
 * Import du catalogue Boulanger (FR) dans le planificateur via API.SH.
 * 1 crédit par recherche et par fiche produit.
 *
 * Usage : node scripts/import-boulanger.mjs [--max=60] [--max-credits=50] [--force] [--dry-run]
 */

import { mkdir } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { apiGet, cached, findApiKey, writeCatalog } from "./lib/apish.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const REPO = path.resolve(ROOT, "..", "..")
const CATALOG_FILE = path.join(ROOT, "src", "catalog", "catalog-boulanger.ts")
const CACHE_DIR = path.join(ROOT, ".cache", "boulanger")

const args = new Set(process.argv.slice(2))
const force = args.has("--force")
const dryRun = args.has("--dry-run")
const option = (name, fallback) => {
  const found = [...args].find((a) => a.startsWith(`--${name}=`))
  return found ? found.slice(name.length + 3) : fallback
}
const MAX = Number(option("max", "60"))
const OUT = option("out", CATALOG_FILE)
/** Plafond de dépense : au-delà, seules les réponses déjà en cache sont lues. */
const MAX_CREDITS = Number(option("max-credits", "50"))
if (!Number.isFinite(MAX_CREDITS) || MAX_CREDITS < 0) throw new Error("--max-credits doit être un nombre positif")
let spent = 0
let capped = 0

async function paidGet(endpoint, params, key) {
  if (spent >= MAX_CREDITS) {
    capped += 1
    throw new Error("plafond de crédits atteint")
  }
  try {
    const { data, credits } = await apiGet("boulanger", endpoint, params, key)
    spent += Math.max(1, credits)
    return { data, credits }
  } catch (error) {
    // Dans le doute (coupure, réponse illisible), l'appel est compté.
    spent += error.credits ?? 1
    // Clé refusée ou solde épuisé : inutile d'insister.
    if ([401, 402, 429].includes(error.status)) {
      console.error(error.message)
      spent = Math.max(spent, MAX_CREDITS)
    }
    // Fiche introuvable : gardée en cache pour ne pas la repayer au prochain passage.
    if (error.status === 404) return { data: {}, credits: error.credits ?? 1 }
    throw error
  }
}
/** `--limit=1` : une seule fiche par recherche, pour juger des résultats à moindre coût. */
const LIMIT = Number(option("limit", "Infinity"))
/** Fiches sans cotes tolérées par recherche avant de passer à la suivante. */
const MAX_MISSES = Math.min(3, LIMIT)
if (!Number.isFinite(MAX) || MAX <= 0) throw new Error("--max doit être un entier positif")

/** Boulanger = électroménager et high-tech : peu de mobilier, beaucoup d'équipements.
 * `only` filtre titre et rubriques avant de payer la fiche (« bibliothèque » y désigne des enceintes).
 * Canapé, lit, commode, table, tapis, étagère… ont été essayés : aucun meuble utilisable.
 * Hottes et meubles TV : fiches sans cotes.
 */
const PLAN = [
  { q: "refrigerateur", category: "Cuisine", kind: "fridge", limit: 10 },
  { q: "congelateur", category: "Cuisine", kind: "fridge", limit: 6 },
  { q: "lave vaisselle", category: "Cuisine", kind: "dishwasher", limit: 8 },
  { q: "four encastrable", category: "Cuisine", kind: "microwave", elevation: 0.12, limit: 5, only: /four_encastrable/ },
  { q: "micro ondes", category: "Cuisine", kind: "microwave", limit: 4, only: /micro-ondes/ },
  { q: "plaque induction", category: "Cuisine", kind: "inductionHob", limit: 4, only: /plaque_induction/ },
  { q: "machine a cafe", category: "Cuisine", kind: "coffeeMachine", limit: 3, only: /machine_a_cafe/ },
  { q: "television", category: "Salon", kind: "tv", limit: 5, only: /televiseur/ },
  { q: "fauteuil", category: "Bureau", kind: "officeChair", limit: 3, only: /fauteuil_gamer/ },
  { q: "barbecue", category: "Jardin", kind: "bbq", outdoor: true, limit: 4, only: /barbecue/i },
  { q: "lave linge", category: "Salle d'eau", kind: "dishwasher", limit: 5, only: /lave[-_ ]linge/i },
  { q: "seche linge", category: "Salle d'eau", kind: "dishwasher", limit: 3, only: /s[eè]che[-_ ]linge/i },
  { q: "cave a vin", category: "Cuisine", kind: "wineFridge", limit: 3, only: /cave/i },
]

const REJECT = /lot de|recharge|accessoire|housse|protection|nettoyant|consommable|recondition|bundle/i

/** Appareils posés sur un plan de travail, encastrés ou accrochés. */
const PLACEMENT = {
  tv: { elevation: 0.52, allowOverlap: true },
  microwave: { elevation: 0.9, allowOverlap: true },
  coffeeMachine: { elevation: 0.9, allowOverlap: true },
  inductionHob: { elevation: 0.925, allowOverlap: true },
}

const VARIANT = {
  id: "boulanger",
  name: "Fini Boulanger",
  primary: "#d8d1c3",
  secondary: "#c5bcab",
  wood: "#b58a5c",
  metal: "#2b2c29",
}

/**
 * Boulanger écrit « L x H x P » (hauteur au milieu), sans lettre dans la valeur.
 * Les cotes de niche, d'encastrement ou de carton portent un autre nom et sont ignorées.
 */
const SIZE_ROW = /^(?:dimensions?\s+)?l\s*x\s*h\s*x\s*p(?:\s*\(avec pieds?\))?$/i
/** Une plaque est encastrée : seule la vitre dépasse du plan de travail. */
const HOB_THICKNESS = 0.012

function productSize(rows, kind) {
  const row = rows.find(({ name }) => SIZE_ROW.test(String(name ?? "").trim()))
  if (!row) return null
  const parts = String(row.value).split(/x|×/i).map((part) => Number(part.match(/\d+(?:[.,]\d+)?/)?.[0].replace(",", ".")) / 100)
  if (parts.length !== 3) return null
  if (kind === "inductionHob") parts[1] = HOB_THICKNESS
  // Un micro-ondes plus haut que large : cotes saisies dans le désordre sur la fiche.
  if (kind === "microwave" && parts[1] > parts[0] * 1.1) parts.splice(0, 3, parts[1], parts[2], parts[0])
  const [w, h, d] = parts.map((value) => Math.round(value * 1000) / 1000)
  if (![w, d].every((value) => value >= 0.02 && value <= 4) || !(h >= 0.01 && h <= 4)) return null
  return { w, d, h }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  const key = findApiKey([REPO, ROOT])
  if (!key) {
    console.error("APISH_KEY manquant. Ajoute-le dans le .env à la racine.")
    process.exit(1)
  }

  const seen = new Set()
  const entries = []
  let skipped = 0

  outer: for (const plan of PLAN) {
    let result
    try {
      result = await cached(`search:${plan.q}`, async () => {
        return paidGet("search", { q: plan.q }, key)
      }, CACHE_DIR, force)
    } catch (error) {
      console.warn(`[ Recherche ] ${plan.q} : ${error.message}`)
      continue
    }

    let kept = 0
    let misses = 0
    const limit = Math.min(plan.limit, LIMIT)
    for (const product of (result.value.data?.products ?? []).slice(0, 20)) {
      if (kept >= limit || misses >= MAX_MISSES) break
      if (!product?.id || seen.has(product.id)) continue
      if (product.marketplace === true) continue
      if (REJECT.test(`${product.title ?? ""}`)) continue

      if (plan.only && !plan.only.test(product.title ?? "") && !plan.only.test(String(product.categories ?? ""))) continue

      let detail
      try {
        detail = await cached(`product:${product.id}`, async () => {
          return paidGet("product", { id: product.id }, key)
        }, CACHE_DIR, force)
      } catch (error) {
        if (spent < MAX_CREDITS) console.warn(`  ${product.id} : ${error.message}`)
        continue
      }

      const data = detail.value.data ?? {}
      const size = productSize(data.specifications ?? [], plan.kind)
      if (!size) {
        skipped += 1
        if (plan.only) misses += 1
        console.log(`  ${product.id}  cotes absentes : ${product.title}`)
        continue
      }

      seen.add(product.id)
      kept += 1
      entries.push({
        id: `boulanger-${product.id}`,
        name: String(data.title ?? product.title ?? "Appareil").replace(/\s+/g, " ").trim().slice(0, 90),
        category: plan.category,
        kind: plan.kind,
        ...size,
        ...PLACEMENT[plan.kind],
        ...(plan.elevation === undefined ? {} : { elevation: plan.elevation }),
        ...(plan.outdoor ? { outdoor: true } : {}),
        variants: [VARIANT],
        defaultVariant: VARIANT.id,
        keywords: `boulanger ${product.title ?? ""} ${product.brand ?? ""} ${plan.category}`.slice(0, 200),
        brand: "Boulanger",
        reference: String(product.id),
        productUrl: data.url ?? product.url,
        ...(typeof data.price === "number" && data.price > 0 ? { price: data.price } : {}),
        ...(product.image ? { image: product.image } : {}),
      })
      console.log(`  ${product.id}  ${size.w}×${size.d}×${size.h} m  ${data.price ?? "—"} €`)
      await sleep(120)
      if (entries.length >= MAX) break outer
    }
    console.log(`[ ${plan.q} ] ${kept} article${kept > 1 ? "s" : ""}`)
    await sleep(150)
  }

  if (!dryRun) {
    await mkdir(path.dirname(OUT), { recursive: true })
    await writeCatalog(
      OUT,
      entries,
      "// Généré par apps/planner/scripts/import-boulanger.mjs — ne pas éditer à la main.\n// Données API.SH non affiliées à Boulanger.",
      "BOULANGER_CATALOG",
    )
  }
  console.log(`\n${entries.length} entrées ${dryRun ? "trouvées (dry-run)" : `écrites dans ${path.relative(ROOT, OUT)}`}`)
  console.log(`${spent} crédits API.SH consommés (plafond ${MAX_CREDITS})`)
  if (capped) console.log(`${capped} appels évités : plafond atteint, relancer avec --max-credits pour continuer`)
  if (skipped) console.log(`${skipped} résultats ignorés (cotes indisponibles)`)
}

await main()

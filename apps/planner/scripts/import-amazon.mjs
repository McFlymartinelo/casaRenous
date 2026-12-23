/**
 * Import ciblé d'Amazon.fr dans le planificateur via API.SH.
 * 1 crédit par recherche, 3 crédits par fiche produit.
 *
 * Une recherche renvoie jusqu'à 60 produits avec prix et photo : ceux dont le
 * titre donne les trois cotes sont pris tels quels, sans payer leur fiche.
 *
 * Usage : node scripts/import-amazon.mjs [--max=200] [--max-credits=100] [--force] [--dry-run]
 */

import { mkdir } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { cached, createMeter, findApiKey, writeCatalog } from "./lib/apish.mjs"
import { plausibleSize } from "./lib/sizes.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const REPO = path.resolve(ROOT, "..", "..")
const CATALOG_FILE = path.join(ROOT, "src", "catalog", "catalog-amazon.ts")
const CACHE_DIR = path.join(ROOT, ".cache", "amazon")

const args = new Set(process.argv.slice(2))
const force = args.has("--force")
const dryRun = args.has("--dry-run")
const option = (name, fallback) => {
  const found = [...args].find((a) => a.startsWith(`--${name}=`))
  return found ? found.slice(name.length + 3) : fallback
}
const MAX = Number(option("max", "200"))
const OUT = option("out", CATALOG_FILE)
/** Plafond de dépense : au-delà, seules les réponses déjà en cache sont lues. */
const MAX_CREDITS = Number(option("max-credits", "100"))
/** Fiches payées au plus par recherche, quand les titres ne suffisent pas. */
const PAID_DETAILS = Number(option("details", "4"))
if (!Number.isFinite(MAX) || MAX <= 0) throw new Error("--max doit être un entier positif")

/**
 * `done` : recherche de novembre 2026, complétée sans nouvelle dépense.
 * `only` : le titre doit correspondre (Amazon répond en anglais).
 */
const PLAN = [
  // Électroménager (15)
  { q: "refrigerateur", category: "Cuisine", kind: "fridge", limit: 4, done: true },
  { q: "micro ondes", category: "Cuisine", kind: "microwave", limit: 4, done: true },
  { q: "machine a cafe", category: "Cuisine", kind: "coffeeMachine", limit: 4, done: true },
  { q: "hotte cuisine", category: "Cuisine", kind: "hood", limit: 3, done: true },

  // Jardin (20)
  { q: "chaise de jardin", category: "Jardin", kind: "diningChair", outdoor: true, limit: 5, done: true },
  { q: "parasol jardin", category: "Jardin", kind: "parasol", outdoor: true, limit: 5, done: true },
  { q: "barbecue jardin", category: "Jardin", kind: "bbq", outdoor: true, limit: 5, done: true },
  { q: "jardiniere exterieur", category: "Jardin", kind: "planter", outdoor: true, limit: 5, done: true },

  // Déco (35)
  { q: "table basse salon", category: "Déco", kind: "coffeeTable", limit: 6, done: true },
  { q: "bibliotheque salon", category: "Déco", kind: "shelf", limit: 6, done: true },
  { q: "lampadaire", category: "Déco", kind: "floorLamp", limit: 6, done: true },
  { q: "tapis salon", category: "Déco", kind: "rug", limit: 6, done: true },
  { q: "vase decoration", category: "Déco", kind: "vase", limit: 6, done: true },
  { q: "cadre mural", category: "Déco", kind: "art", limit: 5, done: true },

  // Complément pour atteindre le quota : +3 jardin, +9 déco
  { q: "table de jardin", category: "Jardin", kind: "diningTable", outdoor: true, limit: 3, done: true },
  { q: "tapis", category: "Déco", kind: "rug", limit: 3, done: true },
  { q: "miroir mural", category: "Déco", kind: "mirror", limit: 3, done: true },
  { q: "plante artificielle", category: "Déco", kind: "plant", limit: 3, done: true },

  // Meubles
  { q: "canape 3 places", category: "Salon", kind: "sofa", limit: 6, only: /sofa|canap|couch/i },
  { q: "fauteuil salon", category: "Salon", kind: "armchair", limit: 6, only: /armchair|fauteuil|accent chair|lounge chair/i },
  { q: "meuble tv", category: "Salon", kind: "tvUnit", limit: 6, only: /tv (?!mount)|television/i },
  { q: "table a manger", category: "Salon", kind: "diningTable", limit: 5, only: /table/i },
  { q: "chaise salle a manger", category: "Salon", kind: "diningChair", limit: 5, only: /chair|chaise/i },
  { q: "table d'appoint", category: "Salon", kind: "sideTable", limit: 5, only: /table/i },
  { q: "console entree", category: "Salon", kind: "consoleTable", limit: 5, only: /console|table/i },
  { q: "lit double 160x200", category: "Chambre", kind: "bed", limit: 5, only: /bed|\blit\b/i },
  { q: "table de chevet", category: "Chambre", kind: "nightstand", limit: 5, only: /bedside|nightstand|chevet|night table/i },
  { q: "commode chambre", category: "Chambre", kind: "chestOfDrawers", limit: 6, only: /drawer|commode|dresser/i },
  { q: "armoire penderie", category: "Chambre", kind: "wardrobe", limit: 5, only: /wardrobe|armoire|closet/i },
  { q: "bureau", category: "Bureau", kind: "desk", limit: 6, only: /desk|bureau/i },
  { q: "chaise de bureau", category: "Bureau", kind: "officeChair", limit: 5, only: /chair|chaise/i },
  { q: "suspension luminaire", category: "Déco", kind: "pendant", limit: 5, only: /pendant|suspension|chandelier|ceiling/i },
  { q: "lampe de table", category: "Déco", kind: "tableLamp", limit: 5, only: /lamp/i },
  { q: "salon de jardin", category: "Jardin", kind: "sofa", outdoor: true, limit: 4, only: /garden|outdoor|jardin/i },
]

const REJECT = /renewed|occasion|reconditionn|lot de|housse|protection|accessoire|^sponsored/i
/** Un lot s'afficherait comme un seul meuble, au prix du lot ; les pièces détachées ne sont pas des meubles. */
const REJECT_NEW = /set of (?!1\b)\w+|\d+ ?(?:pcs|pieces|pack)|pack of|cover\b|mattress (?:topper|protector)|replacement|\blegs?\b (?:set|only)|doll|for (?:dogs?|cats?)|inflatable|sticker|cushions? only/i

/** Objets posés sur un meuble, accrochés au mur ou au plafond. */
const PLACEMENT = {
  microwave: { elevation: 0.9, allowOverlap: true },
  coffeeMachine: { elevation: 0.9, allowOverlap: true },
  hood: { elevation: 1.55, allowOverlap: true },
  art: { elevation: 1.15, allowOverlap: true },
  mirror: { elevation: 0.6, allowOverlap: true },
  vase: { elevation: 0.75, allowOverlap: true },
  tableLamp: { elevation: 0.75, allowOverlap: true },
  rug: { allowOverlap: true },
}
const CEILING = 2.5
const placementOf = (kind, size) =>
  kind === "pendant"
    ? { elevation: Math.round(Math.max(1, CEILING - size.h) * 1000) / 1000, allowOverlap: true }
    : PLACEMENT[kind]

const VARIANT = {
  id: "amazon",
  name: "Fini Amazon",
  primary: "#d8d1c3",
  secondary: "#c5bcab",
  wood: "#b58a5c",
  metal: "#2b2c29",
}

async function main() {
  const key = findApiKey([REPO, ROOT])
  if (!key) {
    console.error("APISH_KEY manquant. Ajoute-le dans le .env à la racine.")
    process.exit(1)
  }

  const meter = createMeter("amazon", key, MAX_CREDITS)
  const seen = new Set()
  const entries = []
  const totals = {}
  let skipped = 0

  function add(plan, product, data, size) {
    seen.add(product.asin)
    totals[plan.category] = (totals[plan.category] ?? 0) + 1
    const image = data.images?.[0] ?? product.image
    const price = data.price_value ?? product.price_value
    entries.push({
      id: `amazon-${product.asin}`,
      name: String(data.title ?? product.title ?? "Article").replace(/\s+/g, " ").trim().slice(0, 90),
      category: plan.category,
      kind: plan.kind,
      ...size,
      ...placementOf(plan.kind, size),
      ...(plan.outdoor ? { outdoor: true } : {}),
      variants: [VARIANT],
      defaultVariant: VARIANT.id,
      keywords: `amazon ${product.title ?? ""} ${data.brand ?? ""} ${plan.category}`.slice(0, 200),
      brand: "Amazon",
      reference: String(product.asin),
      productUrl: data.url ?? product.url,
      ...(typeof price === "number" && price > 0 ? { price } : {}),
      ...(typeof image === "string" ? { image } : image?.large ? { image: image.large } : {}),
    })
  }

  for (const plan of PLAN) {
    if (entries.length >= MAX) break
    let result
    try {
      result = await cached(`search:${plan.q}`, () => meter.get("search", { q: plan.q, domain: "fr" }), CACHE_DIR, force)
    } catch (error) {
      console.warn(`[ Recherche ] ${plan.q} : ${error.message}`)
      continue
    }

    const limit = Math.min(plan.limit, MAX - entries.length)
    const products = (result.value.data?.products ?? []).filter(
      ({ asin, sponsored, title = "" }) =>
        asin &&
        sponsored !== true &&
        !REJECT.test(title) &&
        (plan.done || (plan.only.test(title) && !REJECT_NEW.test(title))),
    )
    let kept = 0
    // Une même gamme se décline souvent en plusieurs couleurs : une seule suffit.
    const ranges = new Set()
    const take = (product, data, size) => {
      const range = String(product.title).slice(0, 28).toLowerCase()
      if (seen.has(product.asin) || (!plan.done && ranges.has(range))) return
      ranges.add(range)
      add(plan, product, data, size)
      kept += 1
      console.log(`  ${product.asin}  ${size.w}×${size.d}×${size.h} m  ${product.title.slice(0, 70)}`)
    }

    const fromTitles = () => {
      for (const product of products) {
        if (kept >= limit) return
        const size = plausibleSize(plan.kind, [], product.title)
        if (size) take(product, {}, size)
      }
    }
    const fromDetails = async () => {
      let paid = 0
      const allowed = plan.done ? 0 : PAID_DETAILS
      for (const product of products.slice(0, 24)) {
        if (kept >= limit) return
        if (seen.has(product.asin)) continue
        let detail
        try {
          detail = await cached(`product:${product.asin}`, async () => {
            if (paid >= allowed) throw Object.assign(new Error("fiche non payée"), { capped: true })
            paid += 1
            return meter.get("product", { url: product.asin, domain: "fr" }, 3)
          }, CACHE_DIR, force)
        } catch (error) {
          if (!error.capped) console.warn(`  ${product.asin} : ${error.message}`)
          continue
        }
        const data = detail.value.data ?? {}
        const rows = [...Object.entries(data.details ?? {}), ...Object.entries(data.overview ?? {})].map(
          ([name, value]) => ({ name, value }),
        )
        const size = plausibleSize(plan.kind, rows, data.title ?? product.title)
        if (size) take(product, data, size)
        else skipped += 1
      }
    }
    // Les anciennes fiches sont déjà payées ; pour le reste, les titres d'abord.
    if (plan.done) {
      await fromDetails()
      fromTitles()
    } else {
      fromTitles()
      await fromDetails()
    }
    console.log(`[ ${plan.q} ] ${kept} article${kept > 1 ? "s" : ""}`)
  }

  if (!dryRun) {
    await mkdir(path.dirname(OUT), { recursive: true })
    await writeCatalog(
      OUT,
      entries,
      "// Généré par apps/planner/scripts/import-amazon.mjs — ne pas éditer à la main.\n// Données API.SH non affiliées à Amazon.",
      "AMAZON_CATALOG",
    )
  }
  console.log(`\n${entries.length} entrées ${dryRun ? "trouvées (dry-run)" : `écrites dans ${path.relative(ROOT, OUT)}`}`)
  console.log(`Répartition : ${JSON.stringify(totals)}`)
  console.log(`${meter.spent} crédits API.SH consommés (plafond ${MAX_CREDITS})`)
  if (meter.capped) console.log(`${meter.capped} appels évités : plafond atteint`)
  if (skipped) console.log(`${skipped} résultats ignorés (cotes absentes ou invraisemblables)`)
}

await main()

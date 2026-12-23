/**
 * Import d'une sélection de modèles Poly Haven (https://polyhaven.com).
 *
 * Modèles 3D sous licence CC0 : réutilisables librement, sans attribution
 * obligatoire. L'API publique donne les fichiers glTF, à l'échelle réelle.
 *
 * Usage :
 *   node scripts/import-polyhaven.mjs [--dry-run] [--force]
 *   npm run optimize:models -w @casarenous/planner   # toujours relancer ensuite
 *
 * Génère src/catalog/catalog-polyhaven.ts et public/models/polyhaven/*.glb. Un
 * modèle déjà présent n'est pas retéléchargé. Les sources restent dans
 * .cache/polyhaven/ (ignoré par git).
 */
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Logger, NodeIO } from "@gltf-transform/core"
import { ALL_EXTENSIONS } from "@gltf-transform/extensions"
import { writeCatalog } from "./lib/apish.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const MODELS_DIR = path.join(ROOT, "public", "models", "polyhaven")
const CATALOG_FILE = path.join(ROOT, "src", "catalog", "catalog-polyhaven.ts")
const CACHE_DIR = path.join(ROOT, ".cache", "polyhaven")
const API = "https://api.polyhaven.com"
const FILES_HOST = "dl.polyhaven.org"
/** L'API demande un nom de client ; rien de personnel ici. */
const HEADERS = { "User-Agent": "furniture-planner-import" }
const RESOLUTION = "1k"
const PARALLEL = 4
const CEILING = 2.5

const dryRun = process.argv.includes("--dry-run")
const force = process.argv.includes("--force")

/** Pose par type d'objet. `hang` : suspendu au plafond, selon sa hauteur. */
const PLACEMENT = {
  art: { elevation: 1.3, allowOverlap: true },
  mirror: { elevation: 1.3, allowOverlap: true },
  vase: { elevation: 0.75, allowOverlap: true },
  candle: { elevation: 0.75, allowOverlap: true },
  cushion: { elevation: 0.45, allowOverlap: true },
  tableLamp: { elevation: 0.75, allowOverlap: true },
  bookStack: { elevation: 0.75, allowOverlap: true },
  pendant: { hang: true, allowOverlap: true },
}
const ON_TABLE = { elevation: 0.75, allowOverlap: true }
const ON_WORKTOP = { elevation: 0.9, allowOverlap: true }
const ON_WALL = { elevation: 1.6, allowOverlap: true }
const OUTDOOR = { outdoor: true }
const ON_FLOOR = { elevation: 0, allowOverlap: false }

/** [identifiant, nom, catégorie, forme de repli, réglages] */
const SELECTION = [
  // Salon : assises
  ["ArmChair_01", "Fauteuil classique capitonné", "Salon", "armchair"],
  ["GreenChair_01", "Chaise verte rembourrée", "Salon", "diningChair"],
  ["Ottoman_01", "Repose-pieds ottoman", "Salon", "pouf"],
  ["Rockingchair_01", "Fauteuil à bascule en bois", "Salon", "armchair"],
  ["Sofa_01", "Canapé classique 2 places", "Salon", "sofa"],
  ["sofa_02", "Canapé en cuir 2 places", "Salon", "sofa"],
  ["sofa_03", "Grand canapé 3 places", "Salon", "sofa"],
  ["painted_wooden_sofa", "Banquette en bois peint", "Salon", "sofa"],
  ["chinese_armchair", "Fauteuil chinois", "Salon", "armchair"],
  ["chinese_stool", "Tabouret chinois", "Salon", "pouf"],
  ["mid_century_lounge_chair", "Fauteuil lounge années 50", "Salon", "armchair"],
  ["modern_arm_chair_01", "Fauteuil moderne", "Salon", "armchair"],
  ["dining_chair_02", "Chaise de salle à manger", "Salon", "diningChair"],
  ["gallinera_chair", "Chaise en bois sculpté", "Salon", "diningChair"],
  ["painted_wooden_chair_01", "Chaise en bois peint", "Salon", "diningChair"],
  ["painted_wooden_bench", "Banc en bois peint", "Salon", "sofa"],
  ["painted_wooden_stool", "Tabouret en bois peint", "Salon", "pouf"],
  ["wooden_stool_01", "Tabouret en bois", "Salon", "pouf"],
  ["folding_wooden_stool", "Tabouret pliant en bois", "Salon", "pouf"],
  // Salon : tables
  ["CoffeeTable_01", "Table basse classique", "Salon", "coffeeTable"],
  ["coffee_table_round_01", "Table basse ronde", "Salon", "roundTable"],
  ["modern_coffee_table_01", "Table basse moderne rectangulaire", "Salon", "coffeeTable"],
  ["modern_coffee_table_02", "Table basse moderne carrée", "Salon", "coffeeTable"],
  ["industrial_coffee_table", "Table basse industrielle", "Salon", "coffeeTable"],
  ["gothic_coffee_table", "Table basse gothique", "Salon", "coffeeTable"],
  ["chinese_tea_table", "Table à thé chinoise", "Salon", "coffeeTable"],
  ["gallinera_table", "Coffre en bois sculpté", "Salon", "chestOfDrawers"],
  ["small_wooden_table_01", "Petite table en bois", "Salon", "coffeeTable"],
  ["dining_table", "Grande table à manger nappée", "Salon", "diningTable"],
  ["painted_wooden_table", "Table à manger en bois peint", "Salon", "diningTable"],
  ["round_wooden_table_01", "Table ronde en bois 140 cm", "Salon", "roundTable"],
  ["round_wooden_table_02", "Guéridon à placard 80 cm", "Salon", "roundTable"],
  ["wooden_table_02", "Table en bois massif", "Salon", "diningTable"],
  ["WoodenTable_01", "Table longue en bois", "Salon", "diningTable"],
  ["WoodenTable_02", "Guéridon en bois", "Salon", "sideTable"],
  ["side_table_01", "Table d'appoint à étages", "Salon", "sideTable"],
  ["side_table_tall_01", "Sellette haute", "Salon", "sideTable"],
  ["ClassicConsole_01", "Console classique", "Salon", "consoleTable"],
  ["chinese_console_table", "Console chinoise", "Salon", "consoleTable"],
  // Salon : rangements
  ["Shelf_01", "Étagère haute", "Salon", "shelf"],
  ["modern_wooden_cabinet", "Buffet moderne en bois", "Salon", "tvUnit"],
  ["vintage_cabinet_01", "Vaisselier ancien", "Salon", "wardrobe"],
  ["wooden_bookshelf_worn", "Bibliothèque patinée", "Salon", "shelf"],
  ["wooden_display_shelves_01", "Étagère de présentation", "Salon", "shelf"],
  ["painted_wooden_shelves", "Petite étagère en bois peint", "Salon", "shelf"],
  ["painted_wooden_cabinet", "Buffet en bois peint", "Salon", "chestOfDrawers"],
  ["GothicCabinet_01", "Cabinet gothique", "Salon", "wardrobe"],
  ["Television_01", "Téléviseur rétro", "Salon", "tv", ON_TABLE],
  ["scandinavian_masonry_heater", "Poêle de masse scandinave", "Salon", "wardrobe"],
  // Chambre
  ["GothicBed_01", "Lit gothique", "Chambre", "bed"],
  ["old_bed_frame", "Lit ancien en métal 1 place", "Chambre", "bed"],
  ["vintage_day_bed", "Lit de repos ancien", "Chambre", "bed"],
  ["ClassicNightstand_01", "Table de chevet classique", "Chambre", "nightstand"],
  ["painted_wooden_nightstand", "Table de chevet en bois peint", "Chambre", "nightstand"],
  ["GothicCommode_01", "Commode gothique", "Chambre", "chestOfDrawers"],
  ["vintage_wooden_drawer_01", "Commode ancienne", "Chambre", "chestOfDrawers"],
  ["chinese_screen_panels", "Paravent chinois", "Chambre", "wardrobe"],
  // Bureau
  ["metal_office_desk", "Bureau en métal", "Bureau", "desk"],
  ["drawer_cabinet", "Étagère à tiroirs", "Bureau", "filingCabinet"],
  // Enfant
  ["SchoolDesk_01", "Pupitre d'écolier", "Enfant", "desk"],
  ["SchoolChair_01", "Chaise d'écolier", "Enfant", "diningChair"],
  ["standing_chalkboard_01", "Tableau noir sur pied", "Enfant", "shelf"],
  // Cuisine
  ["bar_chair_round_01", "Tabouret de bar rond", "Cuisine", "wireStool"],
  ["metal_stool_01", "Tabouret haut en métal", "Cuisine", "wireStool"],
  ["metal_stool_02", "Tabouret bas en métal", "Cuisine", "wireStool"],
  ["metal_stool_03", "Tabouret en métal à dossier", "Cuisine", "wireStool"],
  ["vintage_microwave", "Micro-ondes vintage", "Cuisine", "microwave", ON_WORKTOP],
  ["vintage_electric_kettle", "Bouilloire vintage", "Cuisine", "coffeeMachine", ON_WORKTOP],
  ["tea_set_01", "Service à thé", "Cuisine", "vase", ON_WORKTOP],
  ["wooden_bowl_01", "Saladier en bois", "Cuisine", "vase", ON_WORKTOP],
  ["wine_bottles_01", "Bouteilles de vin", "Cuisine", "vase", ON_WORKTOP],
  // Déco : luminaires
  ["Chandelier_01", "Lustre à bougies", "Déco", "pendant"],
  ["Chandelier_02", "Lustre classique", "Déco", "pendant"],
  ["Chandelier_03", "Grand lustre", "Déco", "pendant"],
  ["chinese_chandelier", "Lustre chinois", "Déco", "pendant"],
  ["lantern_chandelier_01", "Suspension lanterne", "Déco", "pendant"],
  ["modern_ceiling_lamp_01", "Suspension moderne", "Déco", "pendant"],
  ["hanging_industrial_lamp", "Suspension industrielle", "Déco", "pendant"],
  ["ceiling_fan", "Ventilateur de plafond", "Déco", "pendant"],
  ["industrial_wall_lamp", "Applique industrielle", "Déco", "art", ON_WALL],
  ["industrial_wall_sconce", "Applique murale métal", "Déco", "art", ON_WALL],
  ["industrial_pipe_lamp", "Lampe articulée industrielle", "Déco", "tableLamp"],
  ["vintage_oil_lamp", "Lampe à huile ancienne", "Déco", "tableLamp"],
  ["wooden_lantern_01", "Lanterne en bois", "Déco", "tableLamp"],
  ["brass_candleholders", "Chandeliers en laiton", "Déco", "candle"],
  ["wooden_candlestick", "Bougeoir en bois", "Déco", "candle"],
  // Déco : objets
  ["ceramic_vase_01", "Vase en céramique bombé", "Déco", "vase"],
  ["ceramic_vase_02", "Vase en céramique", "Déco", "vase"],
  ["ceramic_vase_03", "Vase carré élancé", "Déco", "vase"],
  ["antique_ceramic_vase_01", "Vase ancien", "Déco", "vase"],
  ["brass_vase_01", "Grand vase en laiton", "Déco", "vase", ON_FLOOR],
  ["brass_vase_02", "Vase en laiton", "Déco", "vase"],
  ["ornate_mirror_01", "Miroir orné", "Déco", "mirror"],
  ["fancy_picture_frame_01", "Cadre doré paysage", "Déco", "art"],
  ["fancy_picture_frame_02", "Cadre doré ouvragé", "Déco", "art"],
  ["hanging_picture_frame_01", "Cadre noir portrait", "Déco", "art"],
  ["hanging_picture_frame_02", "Cadre mural paysage", "Déco", "art"],
  ["hanging_picture_frame_03", "Petit cadre mural", "Déco", "art"],
  ["wall_clock", "Horloge murale", "Déco", "art", ON_WALL],
  ["marble_bust_01", "Buste en marbre", "Déco", "vase"],
  ["throw_pillows_01", "Coussins", "Déco", "cushion"],
  ["book_encyclopedia_set_01", "Encyclopédie", "Déco", "bookStack"],
  ["wicker_basket_01", "Panier en osier", "Déco", "planter", ON_FLOOR],
  ["potted_plant_01", "Grande plante en pot", "Déco", "plant"],
  ["potted_plant_02", "Plante en pot", "Déco", "plant"],
  ["potted_plant_04", "Succulente en pot", "Déco", "plant", ON_TABLE],
  // Jardin
  ["outdoor_table_chair_set_01", "Table et chaises de jardin", "Jardin", "diningTable", OUTDOOR],
  ["wooden_picnic_table", "Table de pique-nique", "Jardin", "diningTable", OUTDOOR],
  ["plastic_monobloc_chair_01", "Chaise de jardin en plastique", "Jardin", "diningChair", OUTDOOR],
  ["planter_box_01", "Jardinière rectangulaire", "Jardin", "planter", OUTDOOR],
  ["planter_box_02", "Grande jardinière", "Jardin", "planter", OUTDOOR],
  ["planter_box_03", "Bac à plantes haut", "Jardin", "planter", OUTDOOR],
  ["stone_fire_pit", "Brasero en pierre", "Jardin", "bbq", OUTDOOR],
  ["watering_can_metal_01", "Arrosoir en métal", "Jardin", "planter", OUTDOOR],
  ["street_lamp_02", "Grande applique lanterne extérieure", "Jardin", "gardenLight", { outdoor: true, elevation: 1.5, allowOverlap: true }],
  // Garage
  ["steel_frame_shelves_02", "Étagère métallique 59 cm", "Garage", "garageShelf"],
  ["steel_frame_shelves_03", "Rayonnage métallique 235 cm", "Garage", "garageShelf"],
]

const VARIANT = {
  id: "polyhaven",
  name: "Fini d'origine",
  primary: "#d8d1c3",
  secondary: "#c5bcab",
  wood: "#b58a5c",
  metal: "#2b2c29",
}

const round = (value) => Math.round(value * 1000) / 1000

async function get(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(60000) })
      if (!response.ok) throw new Error(`HTTP ${response.status} : ${url}`)
      return response
    } catch (error) {
      if (attempt >= 3) throw error
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
    }
  }
}

/** Télécharge un fichier vérifié (empreinte MD5 publiée) dans le dossier du modèle. */
async function fetchFile(entry, dir, relative) {
  const target = path.resolve(dir, relative)
  if (!target.startsWith(dir + path.sep)) throw new Error(`chemin refusé : ${relative}`)
  if (new URL(entry.url).hostname !== FILES_HOST) throw new Error(`hôte refusé : ${entry.url}`)
  const valid = (data) => createHash("md5").update(data).digest("hex") === entry.md5
  if (existsSync(target) && valid(await readFile(target))) return 0
  const data = Buffer.from(await (await get(entry.url)).arrayBuffer())
  if (!valid(data)) throw new Error(`fichier corrompu : ${relative}`)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, data)
  return data.length
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).setLogger(new Logger(Logger.Verbosity.ERROR))

/**
 * Mesurée comme dans l'application (boîte de chaque pièce, puis position dans la
 * scène) : une pièce inclinée donnerait sinon un modèle affiché trop petit.
 */
function sizeOf(document) {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const node of document.getRoot().listNodes()) {
    const m = node.getWorldMatrix()
    for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
      const position = primitive.getAttribute("POSITION")
      const box = [position.getMinNormalized([]), position.getMaxNormalized([])]
      for (let corner = 0; corner < 8; corner += 1) {
        const [x, y, z] = [0, 1, 2].map((axis) => box[(corner >> axis) & 1][axis])
        for (let axis = 0; axis < 3; axis += 1) {
          const value = m[axis] * x + m[axis + 4] * y + m[axis + 8] * z + m[axis + 12]
          min[axis] = Math.min(min[axis], value)
          max[axis] = Math.max(max[axis], value)
        }
      }
    }
  }
  return { w: round(max[0] - min[0]), d: round(max[2] - min[2]), h: round(max[1] - min[1]) }
}

async function importModel([id, name, category, kind, options]) {
  const file = path.join(MODELS_DIR, `${id}.glb`)
  let bytes = 0
  let document
  if (existsSync(file) && !force) {
    document = await io.read(file)
  } else {
    const files = await (await get(`${API}/files/${encodeURIComponent(id)}`)).json()
    const gltf = files.gltf?.[RESOLUTION]?.gltf
    if (!gltf) throw new Error(`pas de glTF ${RESOLUTION}`)
    const parts = Object.entries(gltf.include ?? {})
    if (dryRun) {
      return { bytes: gltf.size + parts.reduce((sum, [, part]) => sum + part.size, 0) }
    }
    const dir = path.join(CACHE_DIR, id)
    bytes += await fetchFile(gltf, dir, `${id}.gltf`)
    for (const [relative, part] of parts) bytes += await fetchFile(part, dir, relative)
    document = await io.read(path.join(dir, `${id}.gltf`))
    // Un GLB n'a qu'un seul bloc de données.
    const buffers = document.getRoot().listBuffers()
    for (const accessor of document.getRoot().listAccessors()) accessor.setBuffer(buffers[0])
    buffers.slice(1).forEach((buffer) => buffer.dispose())
    await writeFile(file, await io.writeBinary(document))
  }
  const size = sizeOf(document)
  if (![size.w, size.d, size.h].every((value) => value >= 0.005 && value <= 4)) {
    throw new Error(`cotes hors limites : ${size.w} × ${size.d} × ${size.h} m`)
  }
  if (!options?.outdoor && size.h > CEILING) throw new Error(`plus haut que le plafond : ${size.h} m`)
  const { hang, ...placement } = { ...PLACEMENT[kind], ...options }
  if (hang) placement.elevation = round(Math.max(1, CEILING - size.h))
  return {
    bytes,
    entry: {
      id: `polyhaven-${id}`,
      name,
      category,
      kind,
      ...size,
      ...placement,
      variants: [VARIANT],
      defaultVariant: VARIANT.id,
      model: { url: `/models/polyhaven/${id}.glb`, rotation: 0 },
      keywords: `poly haven polyhaven ${id.replaceAll("_", " ").toLowerCase()}`,
      brand: "Poly Haven",
      reference: "CC0",
      productUrl: `https://polyhaven.com/a/${id}`,
    },
  }
}

async function main() {
  if (new Set(SELECTION.map(([id]) => id)).size !== SELECTION.length) throw new Error("doublon dans la sélection")
  if (!dryRun) await mkdir(MODELS_DIR, { recursive: true })
  const results = new Array(SELECTION.length)
  const queue = SELECTION.map((_, index) => index)
  let failed = 0
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      while (queue.length) {
        const index = queue.shift()
        try {
          results[index] = await importModel(SELECTION[index])
        } catch (error) {
          failed += 1
          console.warn(`  ${SELECTION[index][0]} : ${error.message}`)
        }
      }
    }),
  )
  const done = results.filter(Boolean)
  const megabytes = (done.reduce((sum, result) => sum + result.bytes, 0) / 1e6).toFixed(0)
  if (dryRun) {
    console.log(`${done.length} modèles disponibles, ${megabytes} Mo à télécharger, ${failed} échecs`)
    return
  }
  await writeCatalog(
    CATALOG_FILE,
    done.map((result) => result.entry),
    "// Généré par apps/planner/scripts/import-polyhaven.mjs — ne pas éditer à la main.\n// Modèles Poly Haven, licence CC0.",
    "POLYHAVEN_CATALOG",
  )
  console.log(`${done.length} modèles au catalogue, ${megabytes} Mo téléchargés, ${failed} échecs`)
  if (failed) process.exitCode = 1
}

await main()

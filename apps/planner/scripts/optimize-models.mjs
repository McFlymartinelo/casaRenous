/**
 * Allège les modèles GLB du planificateur (à relancer après un import).
 *
 *   npm run optimize:models -w @casarenous/planner
 *   node scripts/optimize-models.mjs --out=<dossier> --only=porsche
 *
 * - triangles réduits selon un budget, maillages réunis par matériau ;
 * - textures en WebP, 1024 px au plus ;
 * - sommets quantifiés. Ni Draco ni Meshopt : leurs décodeurs demandent du
 *   WebAssembly ou un CDN, que la CSP du site refuse ;
 * - verre « transmission » remplacé par une transparence simple : la
 *   transmission oblige à redessiner toute la scène à chaque image.
 *
 * Un modèle déjà traité est ignoré (marque dans `asset.extras`). Les originaux
 * restent dans l'historique git.
 */
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads"

const FILE = fileURLToPath(import.meta.url)
const MODELS = path.resolve(path.dirname(FILE), "../public/models")
const MARK = "casa-1"
const MAX_TEXTURE = 1024

/** Véhicules et gros objets : budget plus élevé. */
const LARGE = {
  "Amarok-v6.glb": 60000,
  "porsche-996.glb": 50000,
  "3008.glb": 50000,
  "carport.glb": 30000,
  "cave-vin.glb": 40000,
}
const DEFAULT_BUDGET = 15000

/** Écart de forme toléré, relatif à la taille. L'Amarok se cabosse au-delà de 0,0002. */
const DEFAULT_TOLERANCE = 0.001
const TOLERANCE = { "Amarok-v6.glb": 0.0002 }

async function createOptimizer() {
  const { Logger, NodeIO } = await import("@gltf-transform/core")
  const { ALL_EXTENSIONS } = await import("@gltf-transform/extensions")
  const fn = await import("@gltf-transform/functions")
  const draco3d = (await import("draco3d")).default
  const { MeshoptDecoder, MeshoptSimplifier } = await import("meshoptimizer")
  const sharp = (await import("sharp")).default
  sharp.concurrency(1)
  await Promise.all([MeshoptDecoder.ready, MeshoptSimplifier.ready])
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    "draco3d.decoder": await draco3d.createDecoderModule(),
    "meshopt.decoder": MeshoptDecoder,
  })

  const triangles = (doc) =>
    doc
      .getRoot()
      .listMeshes()
      .flatMap((mesh) => mesh.listPrimitives())
      .reduce((sum, prim) => sum + (prim.getIndices() ?? prim.getAttribute("POSITION")).getCount() / 3, 0)

  return async function optimize(file) {
    const source = await readFile(file)
    const doc = (await io.readBinary(new Uint8Array(source))).setLogger(new Logger(Logger.Verbosity.ERROR))
    const root = doc.getRoot()
    if (root.getAsset().extras?.optimized === MARK) return null

    for (const extension of root.listExtensionsUsed()) {
      if (/draco|meshopt/i.test(extension.extensionName)) extension.dispose()
    }
    for (const material of root.listMaterials()) {
      const glass = material.getExtension("KHR_materials_transmission")
      if (!glass) continue
      const [r, g, b] = material.getBaseColorFactor()
      if (glass.getTransmissionFactor() > 0.2) {
        material.setAlphaMode("BLEND").setBaseColorFactor([r, g, b, 0.35])
      }
      material.setExtension("KHR_materials_transmission", null)
      material.setExtension("KHR_materials_volume", null)
    }
    for (const extension of root.listExtensionsUsed()) {
      if (/transmission|volume/.test(extension.extensionName)) extension.dispose()
    }
    for (const mesh of root.listMeshes()) {
      for (const prim of mesh.listPrimitives()) prim.setAttribute("TANGENT", null)
    }

    const before = triangles(doc)
    const budget = LARGE[path.basename(file)] ?? DEFAULT_BUDGET
    await doc.transform(fn.dedup(), fn.flatten(), fn.join({ keepNamed: false }), fn.weld())
    if (before > budget) {
      const error = TOLERANCE[path.basename(file)] ?? DEFAULT_TOLERANCE
      await doc.transform(fn.simplify({ simplifier: MeshoptSimplifier, ratio: budget / before, error }))
    }
    await doc.transform(
      fn.prune({ keepAttributes: false }),
      fn.textureCompress({
        encoder: sharp,
        targetFormat: "webp",
        resize: [MAX_TEXTURE, MAX_TEXTURE],
        quality: 86,
      }),
      fn.quantize(),
    )
    root.getAsset().extras = { ...root.getAsset().extras, optimized: MARK }
    const bytes = await io.writeBinary(doc)
    return { bytes, before: source.length, trianglesBefore: before, triangles: triangles(doc) }
  }
}

async function listModels(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map((entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return listModels(full)
      return entry.name.endsWith(".glb") ? [full] : []
    }),
  )
  return nested.flat()
}

if (isMainThread) {
  const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  const out = path.resolve(option("out") ?? MODELS)
  const only = option("only")
  const files = (await listModels(MODELS)).filter((file) => !only || file.includes(only))
  const sized = await Promise.all(files.map(async (file) => [file, (await stat(file)).size]))
  // Les plus gros d'abord : la charge se répartit mieux entre les processus.
  const queue = sized.sort((a, b) => b[1] - a[1]).map(([file]) => file)
  const total = { files: 0, skipped: 0, failed: 0, before: 0, after: 0 }
  const count = Math.min(queue.length, Math.max(1, Math.min(8, Math.floor(os.cpus().length / 2))))

  await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise((resolve, reject) => {
          const worker = new Worker(FILE, { workerData: { out } })
          const next = () => worker.postMessage(queue.shift() ?? null)
          worker.on("message", (result) => {
            if (result.error) {
              total.failed += 1
              console.error(`ÉCHEC ${result.name} : ${result.error}`)
            } else if (result.skipped) total.skipped += 1
            else if (result.name) {
              total.files += 1
              total.before += result.before
              total.after += result.after
              if (result.before > 6e6 || result.trianglesBefore > 60000) {
                const mb = (value) => (value / 1e6).toFixed(1)
                console.log(
                  `${result.name} : ${mb(result.before)} → ${mb(result.after)} Mo, ${Math.round(result.trianglesBefore)} → ${Math.round(result.triangles)} triangles`,
                )
              }
            }
            next()
          })
          worker.on("error", reject)
          worker.on("exit", resolve)
        }),
    ),
  )
  console.log(
    `${total.files} modèles allégés : ${(total.before / 1e6).toFixed(0)} → ${(total.after / 1e6).toFixed(0)} Mo (${total.skipped} déjà traités, ${total.failed} échecs)`,
  )
  if (total.failed) process.exitCode = 1
} else {
  const optimize = await createOptimizer()
  parentPort.on("message", async (file) => {
    if (!file) {
      parentPort.close()
      return
    }
    const name = path.relative(MODELS, file)
    try {
      const result = await optimize(file)
      if (!result) {
        parentPort.postMessage({ name, skipped: true })
        return
      }
      const target = path.join(workerData.out, name)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, result.bytes)
      parentPort.postMessage({
        name,
        before: result.before,
        after: result.bytes.length,
        trianglesBefore: result.trianglesBefore,
        triangles: result.triangles,
      })
    } catch (error) {
      parentPort.postMessage({ name, error: String(error?.message ?? error) })
    }
  })
  parentPort.postMessage({})
}

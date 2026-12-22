import { useEffect, useRef } from "react"
import { useThree } from "@react-three/fiber"
import * as THREE from "three"
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js"
import { getCatalogItem } from "@/catalog/catalog"
import { usePlanner } from "@/store/planner"
import { bakeInto, bakedMaterial, canBake, disposeBaked, materialSignature } from "./AutoMerge"
import { getLive, subscribeLive } from "./live"

/** Attente après une modification : la fusion ne doit pas gêner un geste. */
const REBUILD_DELAY_MS = 600
/** Quelques meubles sortis du lot ne coûtent rien : on ne refait pas tout. */
const MAX_RELEASED = 10

type Slice = { mesh: THREE.Mesh; start: number; count: number }
type Entry = { originals: THREE.Object3D[]; slices: Slice[] }
type Bucket = {
  material: THREE.MeshStandardMaterial
  castShadow: boolean
  receiveShadow: boolean
  parts: { id: string; mesh: THREE.Mesh; geometry: THREE.BufferGeometry }[]
}

function collect(object: THREE.Object3D, found: THREE.Mesh[]) {
  if (!object.visible) return
  const mesh = object as THREE.Mesh
  if (mesh.isMesh && !(mesh as THREE.InstancedMesh).isInstancedMesh) found.push(mesh)
  for (const child of object.children) collect(child, found)
}

/** Une géométrie indexée et une autre qui ne l'est pas ne se fusionnent pas. */
function ensureIndex(geometry: THREE.BufferGeometry) {
  if (geometry.index) return
  const count = geometry.attributes.position!.count
  geometry.setIndex(Array.from({ length: count }, (_, index) => index))
}

/**
 * Réunit les meubles immobiles par matière, tous meubles confondus.
 *
 * `AutoMerge` regroupe déjà les pièces d'un même meuble ; il restait plusieurs
 * centaines d'objets à dessiner, et c'est ce nombre qui limite la fluidité. Les
 * meubles d'origine restent en place, masqués : ils gardent la souris, la
 * sélection et le déplacement.
 *
 * Un meuble modifié est retiré du lot aussitôt (ses sommets sont écrasés, sans
 * rien reconstruire) et son modèle d'origine réapparaît dans la même image.
 */
export function StaticBatch({ ready }: { ready: boolean }) {
  const root = useRef<THREE.Group>(null)
  const invalidate = useThree((state) => state.invalidate)

  useEffect(() => {
    const group = root.current
    const layer = group?.parent
    if (!ready || !group || !layer) return
    const entries = new Map<string, Entry>()
    let timer = 0
    let released = 0

    function clear() {
      for (const entry of entries.values()) {
        for (const mesh of entry.originals) mesh.visible = true
      }
      entries.clear()
      released = 0
      for (const child of [...group!.children]) {
        const mesh = child as THREE.Mesh
        group!.remove(mesh)
        mesh.geometry.dispose()
        disposeBaked(mesh.material as THREE.MeshStandardMaterial)
      }
    }

    function release(id: string) {
      const entry = entries.get(id)
      if (!entry) return
      entries.delete(id)
      released += 1
      for (const mesh of entry.originals) mesh.visible = true
      for (const { mesh, start, count } of entry.slices) {
        const position = mesh.geometry.attributes.position as THREE.BufferAttribute
        position.array.fill(0, start * 3, (start + count) * 3)
        position.addUpdateRange(start * 3, count * 3)
        position.needsUpdate = true
      }
      if (released > MAX_RELEASED) schedule()
    }

    function build() {
      clear()
      const buckets = new Map<string, Bucket>()
      const furniture = new Map(usePlanner.getState().furniture.map((item) => [item.id, item]))
      for (const piece of layer!.children) {
        const id = piece.name.replace(/^furniture-/, "")
        const item = furniture.get(id)
        // Les modèles GLB se chargent plus tard et ont leurs propres matières.
        if (!item || getCatalogItem(item.catalogId).model) continue
        const body = piece.children.find((child) => child.name === "furniture-body")
        if (!body) continue
        body.updateWorldMatrix(true, true)
        const meshes: THREE.Mesh[] = []
        collect(body, meshes)
        for (const mesh of meshes) {
          if (Array.isArray(mesh.material) || mesh.material.transparent) continue
          const material = mesh.material as THREE.MeshStandardMaterial
          // Déjà teinté dans la géométrie par AutoMerge, ou teintable ici.
          const baked = material.vertexColors && Boolean(mesh.geometry.attributes.color)
          if (!baked && !canBake(mesh, material)) continue
          const geometry = mesh.geometry.clone()
          if (!baked) bakeInto(geometry, material)
          ensureIndex(geometry)
          geometry.applyMatrix4(mesh.matrixWorld)
          const key = [
            materialSignature(material, true),
            mesh.castShadow,
            mesh.receiveShadow,
            Object.keys(geometry.attributes).sort().join(),
          ].join("|")
          let bucket = buckets.get(key)
          if (!bucket) {
            bucket = { material, castShadow: mesh.castShadow, receiveShadow: mesh.receiveShadow, parts: [] }
            buckets.set(key, bucket)
          }
          bucket.parts.push({ id, mesh, geometry })
        }
      }

      for (const { material, castShadow, receiveShadow, parts } of buckets.values()) {
        const geometry =
          parts.length > 1 ? mergeGeometries(parts.map((part) => part.geometry), false) : null
        if (geometry) {
          const merged = new THREE.Mesh(geometry, bakedMaterial(material))
          merged.castShadow = castShadow
          merged.receiveShadow = receiveShadow
          merged.matrixAutoUpdate = false
          merged.raycast = () => {}
          group!.add(merged)
          let start = 0
          for (const part of parts) {
            const count = part.geometry.attributes.position!.count
            let entry = entries.get(part.id)
            if (!entry) {
              entry = { originals: [], slices: [] }
              entries.set(part.id, entry)
            }
            entry.originals.push(part.mesh)
            entry.slices.push({ mesh: merged, start, count })
            part.mesh.visible = false
            start += count
          }
        }
        for (const part of parts) part.geometry.dispose()
      }
      invalidate()
    }

    function schedule() {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const state = usePlanner.getState()
        if (getLive() || state.dragging || state.rotatingId) schedule()
        else build()
      }, REBUILD_DELAY_MS)
    }

    // Le store prévient avant que React ne modifie la scène : les modèles
    // d'origine sont donc rendus intacts à AutoMerge.
    const unsubscribe = usePlanner.subscribe((state, previous) => {
      if (
        state.level !== previous.level ||
        state.ambience.roof !== previous.ambience.roof ||
        state.ambience.textures !== previous.ambience.textures
      ) {
        clear()
        schedule()
        return
      }
      if (state.furniture === previous.furniture) return
      const current = new Map(state.furniture.map((item) => [item.id, item]))
      for (const item of previous.furniture) {
        if (current.get(item.id) !== item) release(item.id)
      }
      // Meubles ajoutés en nombre (exemple, import) : à réunir aussi.
      if (state.furniture.length - previous.furniture.length > MAX_RELEASED) schedule()
    })
    const unsubscribeLive = subscribeLive((live) => {
      if (live) release(live.id)
    })
    schedule()
    return () => {
      window.clearTimeout(timer)
      unsubscribe()
      unsubscribeLive()
      clear()
    }
  }, [invalidate, ready])

  return <group ref={root} />
}

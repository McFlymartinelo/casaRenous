import { useLayoutEffect, useRef, type ReactNode } from "react"
import * as THREE from "three"
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js"
import { usePlanner } from "@/store/planner"

type Bucket = {
  material: THREE.Material
  bake: boolean
  castShadow: boolean
  receiveShadow: boolean
  geometries: THREE.BufferGeometry[]
  meshes: THREE.Mesh[]
}

/**
 * `SurfaceMaterial` crée une nouvelle instance de matériau pour chaque pièce :
 * deux cubes identiques ont donc des uuid différents. On regroupe plutôt par
 * signature visuelle, sinon la fusion ne trouve jamais rien à fusionner.
 */
export function materialSignature(material: THREE.Material, bake: boolean): string {
  const std = material as THREE.MeshStandardMaterial & {
    sheen?: number
    sheenColor?: THREE.Color
    sheenRoughness?: number
    clearcoat?: number
    clearcoatRoughness?: number
  }
  const texture = (value: THREE.Texture | null | undefined): string => {
    if (!value) return "-"
    // Les clones de texture partagent la même `source` : c'est l'identité stable.
    const repeat = bake ? "" : `${value.repeat.x.toFixed(3)}x${value.repeat.y.toFixed(3)}`
    return `${value.source?.uuid ?? value.uuid}|${repeat}|${value.colorSpace ?? ""}`
  }
  return [
    std.type,
    bake ? "" : (std.color?.getHexString?.() ?? ""),
    std.normalMap ? std.normalScale.x : "",
    std.roughness ?? "",
    std.metalness ?? "",
    std.opacity ?? "",
    std.transparent ? 1 : 0,
    std.depthWrite ? 1 : 0,
    std.side ?? "",
    std.emissive?.getHexString?.() ?? "",
    std.emissiveIntensity ?? "",
    std.envMapIntensity ?? "",
    texture(std.map),
    texture(std.normalMap),
    texture(std.roughnessMap),
    std.sheen ?? "",
    // Sans effet quand la couche est absente : ne doit pas empêcher la fusion.
    std.sheen ? (std.sheenColor?.getHexString?.() ?? "") : "",
    std.sheen ? (std.sheenRoughness ?? "") : "",
    std.clearcoat ?? "",
    std.clearcoat ? (std.clearcoatRoughness ?? "") : "",
  ].join("|")
}

/**
 * Matériau simple : sa couleur et la répétition de ses textures peuvent passer
 * dans la géométrie, ce qui réunit des pièces de teintes différentes.
 */
export function canBake(mesh: THREE.Mesh, material: THREE.Material): boolean {
  const std = material as THREE.MeshStandardMaterial
  return (
    (std.type === "MeshStandardMaterial" || std.type === "MeshPhysicalMaterial") &&
    !std.transparent &&
    !std.vertexColors &&
    std.emissive.getHex() === 0 &&
    !mesh.geometry.attributes.color &&
    Boolean(mesh.geometry.attributes.uv)
  )
}

export function bakeInto(geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial) {
  const repeat = (material.map ?? material.normalMap ?? material.roughnessMap)?.repeat
  const uv = geometry.attributes.uv as THREE.BufferAttribute
  if (repeat) {
    for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) * repeat.x, uv.getY(i) * repeat.y)
  }
  const colors = new Float32Array(uv.count * 3)
  for (let i = 0; i < uv.count; i += 1) material.color.toArray(colors, i * 3)
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3))
}

export function bakedMaterial(source: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const material = source.clone()
  material.color.set("#ffffff")
  material.vertexColors = true
  for (const key of ["map", "normalMap", "roughnessMap"] as const) {
    const texture = source[key]
    if (!texture) continue
    const unit = texture.clone()
    unit.repeat.set(1, 1)
    unit.needsUpdate = true
    material[key] = unit
  }
  return material
}

export function disposeBaked(material: THREE.MeshStandardMaterial) {
  material.map?.dispose()
  material.normalMap?.dispose()
  material.roughnessMap?.dispose()
  material.dispose()
}

function isAnimated(mesh: THREE.Object3D, root: THREE.Group): boolean {
  // Les portes et tiroirs ont leur propre animation : on ne les fusionne pas.
  let node: THREE.Object3D | null = mesh
  while (node && node !== root) {
    if (node.name.startsWith("door-") || node.name.startsWith("house-door-")) return true
    node = node.parent
  }
  return false
}

/**
 * Fusionne les pièces statiques d'un meuble en un seul mesh par matériau.
 *
 * Les maillages d'origine restent montés (ils portent les gestionnaires de
 * sélection et les animations) ; seuls ceux qui ont effectivement été remplacés
 * par un mesh fusionné sont masqués. Si une fusion échoue, le meuble est laissé
 * tel quel — jamais de pièce invisible. Le déplacement, la rotation et la
 * sélection continuent à fonctionner normalement.
 */
export function AutoMerge({ children }: { children: ReactNode }) {
  const root = useRef<THREE.Group>(null)
  // Les matériaux réunis sont des copies : à refaire si les textures changent.
  const textures = usePlanner((state) => state.ambience.textures)

  useLayoutEffect(() => {
    const group = root.current
    if (!group) return
    group.updateMatrixWorld(true)
    const inverse = new THREE.Matrix4().copy(group.matrixWorld).invert()
    const buckets = new Map<string, Bucket>()

    group.traverse((object) => {
      const mesh = object as THREE.Mesh
      if (!mesh.isMesh || isAnimated(mesh, group)) return
      if (!mesh.material || Array.isArray(mesh.material)) return
      const attributes = Object.keys(mesh.geometry.attributes).sort().join(",")
      // mergeGeometries refuse de fusionner un mesh indexé avec un non-indexé.
      const indexed = mesh.geometry.index ? 1 : 0
      const bake = canBake(mesh, mesh.material)
      const key = `${bake ? 1 : 0}|${materialSignature(mesh.material, bake)}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${indexed}|${attributes}`
      let bucket = buckets.get(key)
      if (!bucket) {
        bucket = {
          material: mesh.material,
          bake,
          castShadow: mesh.castShadow,
          receiveShadow: mesh.receiveShadow,
          geometries: [],
          meshes: [],
        }
        buckets.set(key, bucket)
      }
      const geometry = mesh.geometry.clone()
      geometry.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, mesh.matrixWorld))
      if (bake) bakeInto(geometry, mesh.material as THREE.MeshStandardMaterial)
      bucket.geometries.push(geometry)
      bucket.meshes.push(mesh)
    })

    const replacements: { originals: THREE.Mesh[]; merged: THREE.Mesh; baked: boolean }[] = []
    let complete = true
    for (const bucket of buckets.values()) {
      if (bucket.meshes.length < 2) {
        bucket.geometries.forEach((geometry) => geometry.dispose())
        continue
      }
      const geometry = mergeGeometries(bucket.geometries, false)
      bucket.geometries.forEach((item) => item.dispose())
      if (!geometry) {
        // Une fusion impossible ne doit jamais faire disparaître un meuble :
        // on abandonne l'optimisation pour celui-ci et on garde tout visible.
        complete = false
        break
      }
      const mesh = new THREE.Mesh(
        geometry,
        bucket.bake ? bakedMaterial(bucket.material as THREE.MeshStandardMaterial) : bucket.material,
      )
      mesh.matrixAutoUpdate = false
      mesh.castShadow = bucket.castShadow
      mesh.receiveShadow = bucket.receiveShadow
      replacements.push({ originals: bucket.meshes, merged: mesh, baked: bucket.bake })
    }

    if (!complete) {
      for (const { merged, baked } of replacements) {
        merged.geometry.dispose()
        if (baked) disposeBaked(merged.material as THREE.MeshStandardMaterial)
      }
      for (const bucket of buckets.values()) bucket.geometries.forEach((geometry) => geometry.dispose())
      return
    }

    for (const { originals, merged } of replacements) {
      for (const mesh of originals) {
        mesh.visible = false
        // Masqué : inutile de recalculer sa position à chaque image.
        mesh.matrixAutoUpdate = false
      }
      group.add(merged)
    }

    if (import.meta.env.DEV) {
      const before = [...buckets.values()].reduce((total, bucket) => total + bucket.meshes.length, 0)
      console.info(`[AutoMerge] ${before} pièces → ${replacements.length} meshes`)
    }

    return () => {
      for (const { originals, merged, baked } of replacements) {
        group.remove(merged)
        merged.geometry.dispose()
        if (baked) disposeBaked(merged.material as THREE.MeshStandardMaterial)
        for (const mesh of originals) {
          mesh.visible = true
          mesh.matrixAutoUpdate = true
        }
      }
    }
  }, [textures])

  return <group ref={root}>{children}</group>
}

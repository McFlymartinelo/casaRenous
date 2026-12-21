import { useEffect, useMemo, useRef } from "react"
import { useFrame, useThree } from "@react-three/fiber"
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js"
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js"
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js"
import { SSAOPass } from "three/examples/jsm/postprocessing/SSAOPass.js"
import { usePlanner } from "@/store/planner"
import { renderPacing } from "./RenderDriver"

export function Effects() {
  const gl = useThree((state) => state.gl)
  const scene = useThree((state) => state.scene)
  const camera = useThree((state) => state.camera)
  const size = useThree((state) => state.size)
  const ssao = usePlanner((state) => state.ambience.ambientOcclusion)
  const view = usePlanner((state) => state.view)
  const quality = usePlanner((state) => state.quality)
  // Le post-traitement SSAO est le poste le plus coûteux : réservé aux machines
  // qui tiennent le rythme, même si l'utilisateur l'a activé dans l'ambiance.
  const enabled = ssao && view === "3d" && quality === "high"

  const composerRatio = useRef(0)
  const compiled = useRef(-1)

  const composer = useMemo(() => {
    if (!enabled) return null
    composerRatio.current = 0
    const next = new EffectComposer(gl)
    next.addPass(new RenderPass(scene, camera))
    const pass = new SSAOPass(scene, camera, size.width, size.height)
    pass.kernelRadius = 0.32
    pass.minDistance = 0.001
    pass.maxDistance = 0.14
    pass.output = SSAOPass.OUTPUT.Default
    next.addPass(pass)
    next.addPass(new OutputPass())
    next.setSize(size.width, size.height)
    return next
  }, [camera, enabled, gl, scene, size.height, size.width])

  useEffect(() => {
    return () => {
      composer?.dispose()
    }
  }, [composer])

  useEffect(() => {
    composer?.setSize(size.width, size.height)
  }, [composer, size.height, size.width])

  useFrame((_, delta) => {
    // L'occlusion ambiante redessine toute la scène : seulement à l'arrêt.
    if (composer && !renderPacing.moving) {
      const ratio = gl.getPixelRatio()
      if (composerRatio.current !== ratio) {
        composer.setPixelRatio(ratio)
        composerRatio.current = ratio
      }
      composer.render(delta)
      // Le rendu direct (en mouvement) utilise d'autres variantes de shaders :
      // on les prépare à l'arrêt pour éviter un accroc au premier geste.
      const programs = gl.info.programs?.length ?? 0
      if (programs !== compiled.current) {
        gl.compile(scene, camera)
        compiled.current = gl.info.programs?.length ?? 0
      }
    } else {
      gl.render(scene, camera)
    }
  }, 1)

  return null
}

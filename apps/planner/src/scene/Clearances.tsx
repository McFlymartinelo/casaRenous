import { useEffect, useState } from "react"
import { Html, Line } from "@react-three/drei"
import { getLevel } from "@/config/house"
import { clearancesOf } from "@/lib/clearance"
import { distanceLabel } from "@/lib/placement"
import { usePlanner } from "@/store/planner"
import type { FurnitureItem } from "@/types"
import { getLive, subscribeLive } from "./live"

const noRaycast = () => null

/** Distances libres autour du meuble sélectionné, mises à jour en le déplaçant. */
export function Clearances() {
  const visible = usePlanner(
    (state) => state.ambience.labels && state.view !== "walk" && !state.exporting,
  )
  const furniture = usePlanner((state) => state.furniture)
  const selected = usePlanner((state) =>
    state.furniture.find((item) => item.id === state.selectedId),
  )
  const [live, setLiveItem] = useState<FurnitureItem | null>(getLive)
  useEffect(() => subscribeLive(setLiveItem), [])

  if (!visible || !selected) return null
  const item = live?.id === selected.id ? live : selected
  const y = getLevel(item.level).elevation + 0.05
  return (
    <group>
      {clearancesOf(item, furniture).map(({ side, from, to, distance }) => (
        <group key={side}>
          <Line
            points={[
              [from[0], y, -from[1]],
              [to[0], y, -to[1]],
            ]}
            color="#d18b5a"
            lineWidth={1.6}
            depthTest={false}
            transparent
            raycast={noRaycast}
          />
          <Html
            position={[(from[0] + to[0]) / 2, y, -(from[1] + to[1]) / 2]}
            center
            zIndexRange={[18, 0]}
            style={{ pointerEvents: "none", userSelect: "none" }}
          >
            <div className="clearance-label">{distanceLabel(distance)}</div>
          </Html>
        </group>
      ))}
    </group>
  )
}

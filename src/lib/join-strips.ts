import type { SimInput } from "./types"

type Polygon = SimInput["polygons"][number]
type Edge = Polygon["points"]

// The hole decomposition splits every strip at every vertex height. Rejoin
// identical shared edges after mesh generation, retaining all boundary points.
export function joinStrips(polygons: Polygon[]) {
  const ends = new Map<string, { polygon: Polygon; left: Edge; right: Edge }>()
  const out: Polygon[] = []
  for (const polygon of polygons) {
    const { z, points } = polygon
    const [a, b, c, d] = points
    if (points.length !== 4 || a[1] !== b[1] || c[1] !== d[1] || a[1] >= c[1] || a[0] >= b[0] || d[0] >= c[0]) {
      out.push(polygon)
      continue
    }
    const bottom = [z, ...a, ...b].join()
    const top = [z, ...d, ...c].join()
    const strip = ends.get(bottom)
    if (ends.has(top)) {
      out.push(polygon)
      continue
    }
    if (strip) {
      ends.delete(bottom)
      strip.left.push(d)
      strip.right.push(c)
      ends.set(top, strip)
    } else {
      const copy = { z, points }
      out.push(copy)
      ends.set(top, { polygon: copy, left: [a, d], right: [b, c] })
    }
  }
  for (const { polygon, left, right } of ends.values())
    polygon.points = [...right, ...left.reverse()]
  return out
}

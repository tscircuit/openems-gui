import type { Dielectric } from "./types"

// Circuit JSON orders its physical layers from top to bottom, in mm.
// In the solver copper is a sheet, so only the intervening dielectrics
// contribute to the distance between adjacent conductors.
export function readStackup(layers: unknown, names: string[]) {
  if (!Array.isArray(layers)) return
  const layerZ: Record<string, number> = {}
  const dielectrics: Dielectric[] = []
  let height = 0
  let total = 0
  let next = names.length - 1
  let lastCopper: number | undefined
  for (const layer of [...layers].reverse()) {
    if (layer?.layer_type === "soldermask" && (next === names.length - 1 || next < 0)) continue
    if (layer?.layer_type === "copper") {
      if (next < 0 || layer.layer !== names[next] || height === lastCopper) return
      layerZ[names[next--]] = height
      lastCopper = height
      continue
    }
    if (layer?.layer_type !== "dielectric" || lastCopper === undefined || next < 0) return
    const { thickness, relative_permittivity: epsR, loss_tangent: tanD } = layer
    if (!Number.isFinite(thickness) || thickness <= 0) return
    if (epsR !== undefined && (!Number.isFinite(epsR) || epsR < 1)) return
    if (tanD !== undefined && (!Number.isFinite(tanD) || tanD < 0)) return
    // Use the exact same six-decimal coordinates as the openEMS mesh.
    total += thickness
    const top = +total.toFixed(6)
    if (!Number.isFinite(top) || top <= height) return
    dielectrics.push({ z0: height, z1: top, epsR, tanD })
    height = top
  }
  if (next !== -1 || !dielectrics.length) return
  return { layerZ, dielectrics: dielectrics.reverse() }
}

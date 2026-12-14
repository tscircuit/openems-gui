import { failField } from "./field-error"
import type { PcbModel, SimConfig } from "../src/lib/types"

/** All lengths in mm except the sheet thickness. No desktop presets. */
export interface FieldModel {
  basis: string
  layerZMm: number[]
  epsR: number
  dielectricConductivitySm: number
  copper: { model: "pec" } | { model: "sheet"; thicknessUm: number; conductivitySm: number }
  boundary: SimConfig["boundary"]
  marginXY: number
  marginZ: number
  cellsPerWavelength: number
  substrateCells: number
  fieldHeightMm: number
  fieldStrideXY: number
  endCriteriaDb: number
  freqPoints: number
  portStartHz: number
  excitation: "gaussian-dc"
  viaModel?: "pec-cylinder"
}

export function rejectUnknown(value: object, allowed: string[], path: string) {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) failField("unsupported_model", "Unsupported input " + path + key, path + key)
}

export function validateModel(board: PcbModel, m: FieldModel) {
  if (!m || typeof m.basis !== "string" || !m.basis.trim()) failField("missing_physical_property", "Supply model and model.basis (data sources or test assumptions)", m ? "model.basis" : "model")
  rejectUnknown(m, [
    "basis", "layerZMm", "epsR", "dielectricConductivitySm", "copper", "boundary", "marginXY", "marginZ",
    "cellsPerWavelength", "substrateCells", "fieldHeightMm", "fieldStrideXY", "endCriteriaDb", "freqPoints",
    "portStartHz", "excitation", "viaModel",
  ], "model.")
  const fail = (key: keyof FieldModel, hint = ""): never =>
    failField(m[key] == null ? "missing_physical_property" : "invalid_physical_property",
      "Missing or invalid model." + key + hint, "model." + key)
  const positive = (n: number) => Number.isFinite(n) && n > 0
  for (const key of ["marginXY", "marginZ", "cellsPerWavelength", "fieldHeightMm", "portStartHz"] as const)
    if (!positive(m[key])) fail(key)
  for (const key of ["substrateCells", "freqPoints", "fieldStrideXY"] as const)
    if (!Number.isSafeInteger(m[key]) || m[key] < (key === "freqPoints" ? 2 : 1)) fail(key)
  if (m.fieldHeightMm > m.marginZ) fail("fieldHeightMm")
  if (!Number.isFinite(m.endCriteriaDb) || m.endCriteriaDb >= 0) fail("endCriteriaDb")
  if (!Number.isFinite(m.epsR) || m.epsR < 1) fail("epsR")
  if (!Number.isFinite(m.dielectricConductivitySm) || m.dielectricConductivitySm < 0) fail("dielectricConductivitySm")
  if (m.excitation !== "gaussian-dc") fail("excitation")
  if (!["PML_8", "MUR", "PEC", "PMC"].includes(m.boundary)) fail("boundary")
  const c = m.copper
  if (c?.model !== "pec" && c?.model !== "sheet") fail("copper")
  if (c.model === "sheet") {
    for (const key of ["thicknessUm", "conductivitySm"] as const)
      if (!positive(c[key])) failField(c[key] == null ? "missing_physical_property" : "invalid_physical_property",
        "Supply positive model.copper." + key, "model.copper." + key)
  }
  rejectUnknown(c, c.model === "pec" ? ["model"] : ["model", "thicknessUm", "conductivitySm"], "model.copper.")
  if ((board.barrels.length || m.viaModel !== undefined) && m.viaModel !== "pec-cylinder") fail("viaModel")
  const z = m.layerZMm
  if (!Array.isArray(z) || z.length !== board.layers.length || z.at(-1) !== 0 ||
      z.some((v, i) => !Number.isFinite(v) || v !== +v.toFixed(6) || (i && v >= z[i-1])))
    fail("layerZMm", " (top to bottom in mm, descending to zero, up to six decimals)")
  return Object.fromEntries(board.layers.map((layer, i) => [layer, z[i]]))
}

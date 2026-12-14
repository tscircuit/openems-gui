import { failField, FieldError } from "./field-error"
import { joinStrips } from "../src/lib/join-strips"
import { join } from "node:path"
import { rejectUnknown, validateModel, type FieldModel } from "./field-model"
import { buildSimulation } from "../src/lib/build-sim"
import { extractPcbModel, normalizeCircuitJson } from "../src/lib/extract"
import { type BBox, bboxIntersects, unionBBox } from "../src/lib/geom"
import type { Pad, PcbModel } from "../src/lib/types"

interface FieldJob {
  pads: [string, string]
  impedance: number
  model: FieldModel
  components: Record<string, "ideal" | "port" | "pads-only" | "outside">
  region: BBox | null | "auto"
  paddingMm?: number
  passiveRadiusMm?: number
  meshRes: number
  fStopGHz: number
  freqsGHz: number[]
  maxTimesteps: number
  threads?: number
  verifyConnectivity: boolean
  uniformXY: boolean
  snapPassives: boolean
  timestepFactor: number
}

// Include the complete feed and reference, even when that requires the whole board.
function selectRegion(model: PcbModel, a: Pad, b: Pad, { paddingMm, passiveRadiusMm }: FieldJob) {
  if (paddingMm === undefined || passiveRadiusMm === undefined || ![paddingMm, passiveRadiusMm].every(n => Number.isFinite(n) && n >= 0))
    failField("invalid_job", "Padding and passive radius must be non-negative distances in mm")
  const owners = new Set([a.componentId, b.componentId].filter(Boolean))
  const pads = new Map(model.pads.map(p => [p.id, p]))
  const passives: string[] = []
  for (const c of model.components) {
    if (!a.net || !b.net || owners.has(c.id) || !c.passive || c.padIds.length !== 2) continue
    const pair = c.padIds.map(id => pads.get(id))
    const feed = pair.find(p => p?.net === a.net)
    const ref = pair.find(p => p?.net === b.net)
    if (!feed || !ref) continue
    if (Math.min(Math.hypot(feed.x - a.x, feed.y - a.y), Math.hypot(ref.x - b.x, ref.y - b.y)) > passiveRadiusMm) continue
    owners.add(c.id)
    passives.push(c.name)
  }
  let box = unionBBox(a.bbox, b.bbox)
  for (const pad of model.pads) {
    if (pad.componentId && owners.has(pad.componentId)) box = unionBBox(box, pad.bbox)
  }
  const protectedNets = [a.net, b.net].filter((n): n is string => !!n)
  // Unlabelled conductors may also carry the return current.
  for (const c of model.copper)
    if (!c.net || protectedNets.includes(c.net)) box = unionBBox(box, c.bbox)
  const { minX, minY, maxX, maxY } = model.board
  const board = { minX, minY, maxX, maxY }
  const region = protectedNets.length !== 2 ? board : {
    minX: Math.max(model.board.minX, box.minX - paddingMm),
    maxX: Math.min(model.board.maxX, box.maxX + paddingMm),
    minY: Math.max(model.board.minY, box.minY - paddingMm),
    maxY: Math.min(model.board.maxY, box.maxY + paddingMm),
  }
  const fullBoard = region.minX === minX && region.minY === minY && region.maxX === maxX && region.maxY === maxY
  const possibleCutNets = new Set<string>()
  for (const { bbox, net } of model.copper) {
    if (fullBoard || !bboxIntersects(bbox, region)) continue
    if (bbox.minX < region.minX || bbox.maxX > region.maxX || bbox.minY < region.minY || bbox.maxY > region.maxY)
      possibleCutNets.add(net ?? "(unknown)")
  }
  return { region, fullBoard, protectedNets, paddingMm, passiveRadiusMm, passives, possibleCutNets: [...possibleCutNets].sort() }
}

export function planFields(model: PcbModel, job: FieldJob) {
  rejectUnknown(job, [
    "pads", "impedance", "model", "components", "region", "paddingMm", "passiveRadiusMm", "meshRes",
    "fStopGHz", "freqsGHz", "maxTimesteps", "threads", "verifyConnectivity", "uniformXY", "snapPassives", "timestepFactor",
  ], "job.")
  const { pads, impedance, region, meshRes, fStopGHz, freqsGHz, maxTimesteps, threads = 0 } = job
  if (!Number.isFinite(impedance) || impedance <= 0)
    failField("invalid_excitation", "Supply a positive port impedance", "impedance")
  if (![meshRes, fStopGHz].every(n => Number.isFinite(n) && n > 0) ||
      !Number.isSafeInteger(maxTimesteps) || maxTimesteps < 1 || !Number.isSafeInteger(threads) || threads < 0)
    failField("invalid_job", "Invalid mesh, band, step or thread count")
  if (!Array.isArray(freqsGHz) || !freqsGHz.length || freqsGHz.length > 3 ||
      freqsGHz.some(f => !Number.isFinite(f) || f <= 0 || f > fStopGHz))
    failField("invalid_job", "Provide one to three positive field frequencies within the excitation band")
  if (region !== "auto" && region !== null && (!region || ![region.minX, region.maxX, region.minY, region.maxY].every(Number.isFinite)))
    failField("invalid_job", "Specify region bounds in mm or null for the full board")
  if (!Array.isArray(pads) || pads.length !== 2) failField("invalid_excitation", "Specify two pad labels", "pads")
  const [a, b] = pads.map(label => {
    const matches = model.pads.filter(p => p.label === label)
    if (matches.length !== 1) failField("invalid_excitation", `Expected one pad named ${label}, found ${matches.length}`, "pads")
    return matches[0]
  })
  if (a.id === b.id || (a.net && a.net === b.net)) failField("invalid_excitation", "Source pads must be on different nets", "pads")
  if (!(Number.isFinite(job.timestepFactor) && job.timestepFactor > 0 && job.timestepFactor <= 1))
    failField("invalid_job", "Timestep factor must be positive and at most one")
  const selection = region === "auto" ? selectRegion(model, a, b, job) : undefined
  const m = job.model
  const layerZMm = validateModel(model, m)
  if (!job.components || typeof job.components !== "object" || Array.isArray(job.components))
    failField("invalid_component_model", "Provide component treatments in components", "components")
  if (model.warnings.length) failField("invalid_board", model.warnings.join("\n"))
  if (model.copper.some(c => !Object.hasOwn(layerZMm, c.layer))) failField("invalid_board", "Unknown copper layer")
  if (m.portStartHz >= fStopGHz * 1e9 || freqsGHz.some(f => f * 1e9 < m.portStartHz) || new Set(freqsGHz).size !== freqsGHz.length)
    failField("invalid_job", "Provide distinct frequencies within the port sweep")
  for (const key of ["uniformXY", "snapPassives", "verifyConnectivity"] as const)
    if (typeof job[key] !== "boolean") failField("invalid_job", "Specify " + key)
  if (job.uniformXY && !job.snapPassives) failField("invalid_job", "uniformXY requires snapPassives")
  if (job.verifyConnectivity && m.copper.model !== "pec") failField("invalid_job", "Connectivity audit requires PEC copper")
  const sheet = m.copper.model === "sheet" ? m.copper : null
  const result = buildSimulation(model, {
    layerZMm, thickness: m.layerZMm[0], epsR: m.epsR, dielectricConductivitySm: m.dielectricConductivitySm,
    tanD: 0, copperModel: m.copper.model, copperConductivity: sheet?.conductivitySm ?? 0,
    copperThicknessUm: sheet?.thicknessUm ?? 0, boundary: m.boundary, marginXY: m.marginXY, marginZ: m.marginZ,
    cellsPerWavelength: m.cellsPerWavelength, substrateCells: m.substrateCells, endCriteriaDb: m.endCriteriaDb,
    freqPoints: m.freqPoints, fieldStrideXY: m.fieldStrideXY, modelPassives: true, groundPlaneLayer: null,
    nf2ff: { enabled: false, freqGHz: 0 }, uniformXY: job.uniformXY, snapPassives: job.snapPassives, region: region === "auto" ? (selection!.fullBoard ? null : selection!.region) : region, meshRes, fStartGHz: 0, fStopGHz, maxTimesteps, threads,
    fields: { time: false, height: m.fieldHeightMm, frequency: true, freqsGHz },
    ports: [{ kind: "lateral", name: pads.join(" to "), id: "1", padA: a.id, padB: b.id, impedance, excite: true }],
  })
  if (!result.input) failField("planner_failed", result.errors.join("\n"))
  const input = result.input
  input.port_start_hz = m.portStartHz
  const included = new Set(input.lumped.map(c => c.name))
  const choices = new Map<string, string>()
  for (const c of model.components) {
    if (!c.padIds.length) continue
    if (choices.has(c.name)) failField("invalid_component_model", "Ambiguous component " + c.name, "components." + c.name)
    const port = c.padIds.length === 2 && c.padIds.includes(a.id) && c.padIds.includes(b.id)
    const outside = !model.pads.some(p => p.componentId === c.id && bboxIntersects(p.bbox, result.stats!.region))
    const choice = port ? "port" : outside ? "outside" : !c.passive ? "pads-only" : "ideal"
    if (choice === "ideal" && (!included.has(c.name) || !Number.isFinite(c.passive!.value) || c.passive!.value <= 0))
      failField("invalid_component_model", c.name + ": cannot represent this passive in the selected region", "components." + c.name)
    if (choice === "pads-only" && ["simple_inductor", "simple_capacitor", "simple_resistor"].includes(c.ftype ?? ""))
      failField("invalid_component_model", c.name + ": missing or invalid passive model", "components." + c.name)
    if (job.components?.[c.name] !== choice) failField("invalid_component_model", "Explicitly specify components." + c.name + " as " + choice + " or change the circuit/port", "components." + c.name)
    choices.set(c.name, choice)
  }
  for (const name of Object.keys(job.components ?? {}))
    if (!choices.has(name)) failField("invalid_component_model", "Unknown component " + name, "components")
  if (job.uniformXY) {
    result.input.polygons = joinStrips(result.input.polygons)
    if (result.stats) result.stats.polygons = result.input.polygons.length
  }
  if (job.verifyConnectivity) {
    if (!a.net || !b.net) failField("invalid_job", "Connectivity verification requires labelled port nets")
    result.input.verifyConnectivity = true
  }
  input.timestep_factor = job.timestepFactor
  if (result.stats) result.stats.estTimestepPs *= job.timestepFactor
  return { model: m, components: Object.fromEntries(choices), selection, input: result.input, stats: result.stats, warnings: [...model.warnings, ...result.warnings] }
}

if (import.meta.main) {
  try {
    const [board, spec, dir] = Bun.argv.slice(2)
    if (!dir) failField("invalid_job", "Usage: bun scripts/plan-fields.ts circuit.json job.json output-directory")
    const data = await Bun.file(board).json()
    let model: PcbModel
    try {
      model = extractPcbModel(normalizeCircuitJson(data), true)
    } catch (error) {
      failField("invalid_board", error instanceof Error ? error.message : String(error))
    }
    const { input, ...plan } = planFields(model, await Bun.file(spec).json())
    await Bun.write(join(dir, "sim.json"), JSON.stringify(input))
    await Bun.write(join(dir, "plan.json"), JSON.stringify(plan, null, 2))
  } catch (error) {
    const errorData = error instanceof FieldError ? error.errorData :
      { error_type: "planner_failed", message: error instanceof Error ? error.message : String(error) }
    if (process.argv.includes("--json-errors")) console.error(JSON.stringify({ errorData }))
    else console.error(errorData.error_type + ": " + errorData.message)
    process.exitCode = 1
  }
}

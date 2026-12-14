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
    throw new Error("Padding and passive radius must be non-negative distances in mm")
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
  if (![impedance, meshRes, fStopGHz].every(n => Number.isFinite(n) && n > 0) ||
      !Number.isSafeInteger(maxTimesteps) || maxTimesteps < 1 || !Number.isSafeInteger(threads) || threads < 0)
    throw new Error("Invalid impedance, mesh, band, step or thread count")
  if (!Array.isArray(freqsGHz) || !freqsGHz.length || freqsGHz.length > 3 ||
      freqsGHz.some(f => !Number.isFinite(f) || f <= 0 || f > fStopGHz))
    throw new Error("Provide one to three positive field frequencies within the excitation band")
  if (region !== "auto" && region !== null && (!region || ![region.minX, region.maxX, region.minY, region.maxY].every(Number.isFinite)))
    throw new Error("Specify region bounds in mm or null for the full board")
  if (!Array.isArray(pads) || pads.length !== 2) throw new Error("Specify two pad labels")
  const [a, b] = pads.map(label => {
    const matches = model.pads.filter(p => p.label === label)
    if (matches.length !== 1) throw new Error(`Expected one pad named ${label}, found ${matches.length}`)
    return matches[0]
  })
  if (a.id === b.id || (a.net && a.net === b.net)) throw new Error("Source pads must be on different nets")
  if (!(Number.isFinite(job.timestepFactor) && job.timestepFactor > 0 && job.timestepFactor <= 1))
    throw new Error("Timestep factor must be positive and at most one")
  const selection = region === "auto" ? selectRegion(model, a, b, job) : undefined
  const m = job.model
  const layerZMm = validateModel(model, m)
  if (!job.components || typeof job.components !== "object" || Array.isArray(job.components))
    throw new Error("Provide component treatments in components")
  if (model.warnings.length) throw new Error(model.warnings.join("\n"))
  if (model.copper.some(c => !Object.hasOwn(layerZMm, c.layer))) throw new Error("Unknown copper layer")
  if (m.portStartHz >= fStopGHz * 1e9 || freqsGHz.some(f => f * 1e9 < m.portStartHz) || new Set(freqsGHz).size !== freqsGHz.length)
    throw new Error("Provide distinct frequencies within the port sweep")
  for (const key of ["uniformXY", "snapPassives", "verifyConnectivity"] as const)
    if (typeof job[key] !== "boolean") throw new Error("Specify " + key)
  if (job.uniformXY && !job.snapPassives) throw new Error("uniformXY requires snapPassives")
  if (job.verifyConnectivity && m.copper.model !== "pec") throw new Error("Connectivity audit requires PEC copper")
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
  if (!result.input) throw new Error(result.errors.join("\n"))
  const input = result.input
  input.port_start_hz = m.portStartHz
  const included = new Set(input.lumped.map(c => c.name))
  const choices = new Map<string, string>()
  for (const c of model.components) {
    if (!c.padIds.length) continue
    if (choices.has(c.name)) throw new Error("Ambiguous component " + c.name)
    const port = c.padIds.length === 2 && c.padIds.includes(a.id) && c.padIds.includes(b.id)
    const outside = !model.pads.some(p => p.componentId === c.id && bboxIntersects(p.bbox, result.stats!.region))
    const choice = port ? "port" : outside ? "outside" : !c.passive ? "pads-only" : "ideal"
    if (choice === "ideal" && (!included.has(c.name) || !Number.isFinite(c.passive!.value) || c.passive!.value <= 0))
      throw new Error(c.name + ": cannot represent this passive in the selected region")
    if (choice === "pads-only" && ["simple_inductor", "simple_capacitor", "simple_resistor"].includes(c.ftype ?? ""))
      throw new Error(c.name + ": missing or invalid passive model")
    if (job.components?.[c.name] !== choice) throw new Error("Explicitly specify components." + c.name + " as " + choice + " or change the circuit/port")
    choices.set(c.name, choice)
  }
  for (const name of Object.keys(job.components ?? {}))
    if (!choices.has(name)) throw new Error("Unknown component " + name)
  if (job.uniformXY) {
    result.input.polygons = joinStrips(result.input.polygons)
    if (result.stats) result.stats.polygons = result.input.polygons.length
  }
  if (job.verifyConnectivity) {
    if (!a.net || !b.net) throw new Error("Connectivity verification requires labelled port nets")
    result.input.verifyConnectivity = true
  }
  input.timestep_factor = job.timestepFactor
  if (result.stats) result.stats.estTimestepPs *= job.timestepFactor
  return { model: m, components: Object.fromEntries(choices), selection, input: result.input, stats: result.stats, warnings: [...model.warnings, ...result.warnings] }
}

if (import.meta.main) {
  const [board, spec, dir] = Bun.argv.slice(2)
  if (!dir) throw new Error("Usage: bun scripts/plan-fields.ts circuit.json job.json output-directory")
  const elements = normalizeCircuitJson(await Bun.file(board).json())
  const model = extractPcbModel(elements, true)
  const { input, ...plan } = planFields(model, await Bun.file(spec).json())
  await Bun.write(join(dir, "sim.json"), JSON.stringify(input))
  await Bun.write(join(dir, "plan.json"), JSON.stringify(plan, null, 2))
}

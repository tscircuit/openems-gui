import { joinStrips } from "../src/lib/join-strips"
import { join } from "node:path"
import { buildSimulation, defaultConfig } from "../src/lib/build-sim"
import { extractPcbModel, normalizeCircuitJson } from "../src/lib/extract"
import { type BBox, bboxIntersects, unionBBox } from "../src/lib/geom"
import type { Pad, PcbModel } from "../src/lib/types"

interface FieldJob {
  pads: [string, string]
  impedance: number
  region: BBox | null | "auto"
  paddingMm?: number
  passiveRadiusMm?: number
  meshRes: number
  fStopGHz: number
  freqsGHz: number[]
  maxTimesteps: number
  threads?: number
  verifyConnectivity?: boolean
  uniformXY?: boolean
  snapPassives?: boolean
  timestepFactor?: number
}

// Include the complete feed and reference, even when that requires the whole board.
function selectRegion(model: PcbModel, a: Pad, b: Pad, { paddingMm = 2, passiveRadiusMm = 5 }: FieldJob) {
  if (![paddingMm, passiveRadiusMm].every(n => Number.isFinite(n) && n >= 0))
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
  if (job.timestepFactor !== undefined && !(Number.isFinite(job.timestepFactor) && job.timestepFactor > 0 && job.timestepFactor <= 1))
    throw new Error("Timestep factor must be positive and at most one")
  const selection = region === "auto" ? selectRegion(model, a, b, job) : undefined
  const config = defaultConfig(model)
  const result = buildSimulation(model, {
    ...config, uniformXY: job.uniformXY, snapPassives: job.snapPassives, region: region === "auto" ? (selection!.fullBoard ? null : selection!.region) : region, meshRes, fStartGHz: 0, fStopGHz, maxTimesteps, threads,
    fields: { ...config.fields, frequency: true, freqsGHz },
    ports: [{ kind: "lateral", name: pads.join(" to "), id: "1", padA: a.id, padB: b.id, impedance, excite: true }],
  })
  if (!result.input) throw new Error(result.errors.join("\n"))
  if (job.uniformXY) {
    result.input.polygons = joinStrips(result.input.polygons)
    if (result.stats) result.stats.polygons = result.input.polygons.length
  }
  if (job.verifyConnectivity) {
    if (!a.net || !b.net) throw new Error("Connectivity verification requires labelled port nets")
    result.input.verifyConnectivity = true
  }
  if (job.timestepFactor !== undefined) {
    result.input.timestep_factor = job.timestepFactor
    if (result.stats) result.stats.estTimestepPs *= job.timestepFactor
  }
  return { selection, input: result.input, stats: result.stats, warnings: [...model.warnings, ...result.warnings] }
}

if (import.meta.main) {
  const [board, spec, dir] = Bun.argv.slice(2)
  if (!dir) throw new Error("Usage: bun scripts/plan-fields.ts circuit.json job.json output-directory")
  const model = extractPcbModel(normalizeCircuitJson(await Bun.file(board).json()))
  const { input, ...plan } = planFields(model, await Bun.file(spec).json())
  await Bun.write(join(dir, "sim.json"), JSON.stringify(input))
  await Bun.write(join(dir, "plan.json"), JSON.stringify(plan, null, 2))
}

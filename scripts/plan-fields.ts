import { join } from "node:path"
import { buildSimulation, defaultConfig } from "../src/lib/build-sim"
import { extractPcbModel, normalizeCircuitJson } from "../src/lib/extract"
import type { BBox } from "../src/lib/geom"
import type { PcbModel } from "../src/lib/types"

interface FieldJob {
  pads: [string, string]
  impedance: number
  region: BBox | null
  meshRes: number
  fStopGHz: number
  freqsGHz: number[]
  maxTimesteps: number
  threads?: number
}

export function planFields(model: PcbModel, job: FieldJob) {
  const { pads, impedance, region, meshRes, fStopGHz, freqsGHz, maxTimesteps, threads = 0 } = job
  if (![impedance, meshRes, fStopGHz].every(n => Number.isFinite(n) && n > 0) ||
      !Number.isSafeInteger(maxTimesteps) || maxTimesteps < 1 || !Number.isSafeInteger(threads) || threads < 0)
    throw new Error("Invalid impedance, mesh, band, step or thread count")
  if (!Array.isArray(freqsGHz) || !freqsGHz.length || freqsGHz.length > 3 ||
      freqsGHz.some(f => !Number.isFinite(f) || f <= 0 || f > fStopGHz))
    throw new Error("Provide one to three positive field frequencies within the excitation band")
  if (region !== null && (!region || ![region.minX, region.maxX, region.minY, region.maxY].every(Number.isFinite)))
    throw new Error("Specify region bounds in mm or null for the full board")
  if (!Array.isArray(pads) || pads.length !== 2) throw new Error("Specify two pad labels")
  const [a, b] = pads.map(label => {
    const matches = model.pads.filter(p => p.label === label)
    if (matches.length !== 1) throw new Error(`Expected one pad named ${label}, found ${matches.length}`)
    return matches[0]
  })
  if (a.id === b.id || (a.net && a.net === b.net)) throw new Error("Source pads must be on different nets")
  const config = defaultConfig(model)
  const result = buildSimulation(model, {
    ...config, region, meshRes, fStartGHz: 0, fStopGHz, maxTimesteps, threads,
    fields: { ...config.fields, frequency: true, freqsGHz },
    ports: [{ kind: "lateral", name: pads.join(" to "), id: "1", padA: a.id, padB: b.id, impedance, excite: true }],
  })
  if (!result.input) throw new Error(result.errors.join("\n"))
  return { input: result.input, stats: result.stats, warnings: [...model.warnings, ...result.warnings] }
}

if (import.meta.main) {
  const [board, spec, dir] = Bun.argv.slice(2)
  if (!dir) throw new Error("Usage: bun scripts/plan-fields.ts circuit.json job.json output-directory")
  const model = extractPcbModel(normalizeCircuitJson(await Bun.file(board).json()))
  const { input, ...plan } = planFields(model, await Bun.file(spec).json())
  await Bun.write(join(dir, "sim.json"), JSON.stringify(input))
  await Bun.write(join(dir, "plan.json"), JSON.stringify(plan, null, 2))
}

import { expect, test } from "bun:test"
import { planFields } from "../scripts/plan-fields"
import { extractPcbModel } from "../src/lib/extract"
import board from "../examples/lc-lowpass.circuit.json"

const model = extractPcbModel(board)
const job = {
  pads: ["L1.pin1", "L1.pin2"] as [string, string], impedance: 50,
  region: null, meshRes: 0.2, fStopGHz: 6, freqsGHz: [0.1, 1], maxTimesteps: 50000,
}

test("full and cropped jobs use the same source and frequency-domain E/H probes", () => {
  const full = planFields(model, job)
  const pad = model.pads.find(p => p.label === job.pads[0])!
  const region = { minX: pad.x - 4, maxX: pad.x + 4, minY: pad.y - 4, maxY: pad.y + 4 }
  const local = planFields(model, { ...job, region })
  expect(local.stats!.cells).toBeLessThan(full.stats!.cells)
  expect(local.input.ports).toEqual(full.input.ports)
  expect(local.input.dumps.map(d => d.quantity)).toEqual(["E", "H"])
  expect(local.input.dumps[0].freqs).toEqual([1e8, 1e9])
})

test("rejects missing pads, out-of-band samples and unspecified bounds", () => {
  expect(() => planFields(model, { ...job, pads: ["missing", "L1.pin1"] })).toThrow("missing")
  expect(() => planFields(model, { ...job, freqsGHz: [7] })).toThrow("band")
  expect(() => planFields(model, { ...job, region: undefined as any })).toThrow("bounds")
})

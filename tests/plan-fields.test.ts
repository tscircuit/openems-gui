import { expect, test } from "bun:test"
import { planFields } from "../scripts/plan-fields"
import { extractPcbModel } from "../src/lib/extract"
import board from "../examples/lc-lowpass.circuit.json"

const model = extractPcbModel(board)
const job: Parameters<typeof planFields>[1] = {
  model: {
    basis: "Synthetic LC fixture with ideal copper and lossless dielectric",
    viaModel: "pec-cylinder", excitation: "gaussian-dc", layerZMm: [1.6, 0], epsR: 4.4, dielectricConductivitySm: 0,
    copper: { model: "pec" }, boundary: "PML_8", marginXY: 10, marginZ: 10,
    cellsPerWavelength: 15, substrateCells: 4, fieldHeightMm: 4.8, fieldStrideXY: 1,
    endCriteriaDb: -40, freqPoints: 401, portStartHz: 1,
  },
  components: { P1: "pads-only", P2: "pads-only", L1: "port", C1: "ideal", C2: "ideal" },
  paddingMm: 2, passiveRadiusMm: 5, timestepFactor: 1, verifyConnectivity: false, snapPassives: false, uniformXY: false,
  pads: ["L1.pin1", "L1.pin2"] as [string, string], impedance: 50,
  region: null, meshRes: 0.2, fStopGHz: 6, freqsGHz: [0.1, 1], maxTimesteps: 50000,
}

test("full and cropped jobs use the same source and frequency-domain E/H probes", () => {
  const full = planFields(model, job)
  const pad = model.pads.find(p => p.label === job.pads[0])!
  const region = { minX: pad.x - 6, maxX: pad.x + 4, minY: pad.y - 4, maxY: pad.y + 4 }
  const local = planFields(model, { ...job, region, components: { ...job.components, P1: "outside", P2: "outside", C2: "outside" } })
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

test("auto selects nearby parallel passives, reports possible cuts and respects board edges", () => {
  const auto = planFields(model, { ...job, region: "auto" })
  expect(auto.selection!.passives).toEqual([])
  expect(auto.selection!.protectedNets).toEqual(["N1", "N2"])
  expect(auto.selection!.possibleCutNets).not.toContain("N1")
  expect(auto.selection!.possibleCutNets).not.toContain("N2")
  expect(auto.stats!.cells).toBeLessThan(planFields(model, job).stats!.cells)
  const wide = planFields(model, { ...job, region: "auto", paddingMm: 100 })
  expect(wide.selection!.fullBoard).toBe(true)
  expect(wide.input).toEqual(planFields(model, job).input)
  const ends = { ...job, components: { ...job.components, L1: "ideal" as const }, pads: ["P1.pin1", "P2.pin1"] as [string,string], region: "auto" as const }
  expect(planFields(model, ends).selection!.passives).toEqual([])
  expect(planFields(model, { ...ends, passiveRadiusMm: 11 }).selection!.passives).toEqual(["L1"])
  expect(() => planFields(model, { ...ends, paddingMm: -1 })).toThrow("non-negative")
})

test("terminal snapping keeps the excitation and lands lumped elements on grid lines", () => {
  const base = planFields(model, job)
  const { input } = planFields(model, { ...job, snapPassives: true, timestepFactor: 0.8 })
  expect(input.timestep_factor).toBe(0.8)
  expect(input.ports).toEqual(base.input.ports)
  expect(input.lumped.length).toBeGreaterThan(0)
  for (const el of input.lumped) {
    for (const [x, y] of [el.start, el.stop]) {
      expect(input.mesh.x).toContain(x)
      expect(input.mesh.y).toContain(y)
    }
  }
  expect(() => planFields(model, { ...job, timestepFactor: 1.5 })).toThrow("Timestep factor")
})

test("uniform mesh keeps the source fixed and supports solver PEC export", () => {
  const normal = planFields(model, job)
  const uniform = planFields(model, { ...job, uniformXY: true, snapPassives: true, verifyConnectivity: true })
  expect(uniform.input.verifyConnectivity).toBe(true)
  expect(uniform.input.ports).toEqual(normal.input.ports)
  for (const p of uniform.input.ports)
    for (const [x, y] of [p.start, p.stop]) {
      expect(uniform.input.mesh.x).toContainEqual(+x.toFixed(6))
      expect(uniform.input.mesh.y).toContainEqual(+y.toFixed(6))
    }
})

test("headless jobs cannot silently use desktop material or port defaults", () => {
  for (const key of Object.keys(job.model)) {
    const missing = { ...job.model, [key]: undefined }
    expect(() => planFields(model, { ...job, model: missing })).toThrow("model")
  }
  expect(() => planFields(model, { ...job, components: { ...job.components, L1: "ideal" } })).toThrow("L1")
  expect(() => planFields(model, { ...job, model: { ...job.model, layerZMm: [1, 1] } })).toThrow("layerZMm")
  expect(() => planFields(model, { ...job, region: "auto", paddingMm: NaN })).toThrow("Padding")
})

test("explicit material and stackup reach the solver", () => {
  const { input } = planFields(model, {
    ...job,
    model: { ...job.model, epsR: 3.2, dielectricConductivitySm: 0.001, layerZMm: [0.8, 0],
      copper: { model: "sheet", conductivitySm: 5e7, thicknessUm: 18 } },
  })
  expect(input.substrate).toMatchObject({ epsilon: 3.2, kappa: 0.001 })
  expect(input.substrate.stop[2]).toBe(0.8)
  expect(input.copper.conductivity).toBe(5e7)
  expect(input.copper.thickness_m).toBeCloseTo(18e-6, 10)
  expect(input.port_start_hz).toBe(1)
})

test("never acknowledge unsupported material parameters", () => {
  const withLossTangent = { ...job.model, tanD: 0.02 }
  expect(() => planFields(model, { ...job, model: withLossTangent })).toThrow("model.tanD")
  const inconsistent = { ...job.model, copper: { model: "pec" as const, thicknessUm: 35 } }
  expect(() => planFields(model, { ...job, model: inconsistent })).toThrow("model.copper.thicknessUm")
})

test("exposes a stable error type and property path for model validation", () => {
  expect.assertions(1)
  try {
    planFields(model, { ...job, model: { ...job.model, epsR: 0 } })
  } catch (error) {
    expect(error).toMatchObject({ name: "FieldError", errorData: {
      error_type: "invalid_physical_property", property_path: "model.epsR",
    } })
  }
})

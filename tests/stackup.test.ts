import { expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { buildSimulation, defaultConfig, layerZMap, meshKey } from "../src/lib/build-sim"
import { extractPcbModel } from "../src/lib/extract"
import { ConfigPanel } from "../src/ui/ConfigPanel"

const board = { type: "pcb_board", pcb_board_id: "b", width: 16, height: 7, num_layers: 4, thickness: 1.6 }
const trace = {
  type: "pcb_trace", pcb_trace_id: "line",
  route: [-5, 5].map((x) => ({ route_type: "wire", layer: "top", x, y: 0, width: 0.2 })),
}
const via = { type: "pcb_via", pcb_via_id: "v", x: 0, y: 2, layers: ["inner1", "bottom"] }
const foil = (layer: string) => ({ layer_type: "copper", layer, thickness: 0.035 })
const prepreg = { layer_type: "dielectric", thickness: 0.0994, relative_permittivity: 4.1, loss_tangent: 0.015 }
const core = { layer_type: "dielectric", thickness: 1.265, relative_permittivity: 4.42, loss_tangent: 0 }
const mask = { layer_type: "soldermask", thickness: 0.01524 }
const layers = [mask, foil("top"), prepreg, foil("inner1"), core, foil("inner2"), prepreg, foil("bottom"), mask]
const stack = { type: "pcb_stackup", pcb_stackup_id: "s1", pcb_board_id: "b", layers }
const fixture = (...stacks: object[]) => {
  const model = extractPcbModel([board, trace, via, ...stacks])
  const cfg = defaultConfig(model)
  cfg.groundPlaneLayer = "inner1"
  cfg.ports = [{ kind: "vertical", id: "p", name: "P", layer: "top", refLayer: "inner1", x: -5, y: 0, impedance: 50, excite: true }]
  return { model, cfg }
}

test("a four-layer stack puts the first plane 99.4 µm below top copper", () => {
  const { model, cfg } = fixture({ ...stack, pcb_board_id: "another" }, stack)
  const z = layerZMap(model, cfg.thickness)
  expect(z.top - z.inner1).toBeCloseTo(0.0994, 9)
  expect(z).toEqual({ top: 1.4638, inner1: 1.3644, inner2: 0.0994, bottom: 0 })
  expect(model.layerZ).toEqual(z)
  const sim = buildSimulation(model, cfg).input!
  expect(sim.ports[0].start[2]).toBe(z.inner1)
  expect(sim.ports[0].stop[2]).toBe(z.top)
  expect(sim.vias[0]).toMatchObject({ z0: 0, z1: z.inner1 })
  expect([...new Set(sim.polygons.map((p) => p.z))].sort()).toEqual(Object.values(z).sort())
  for (const h of Object.values(z)) expect(sim.mesh.z).toContain(h)
  expect(sim.substrate.stop[2]).toBe(z.top)
  const slabs = sim.substrate.layers!
  expect(slabs.map((s) => [s.start[2], s.stop[2], s.epsilon])).toEqual([
    [z.inner1, z.top, 4.1], [z.inner2, z.inner1, 4.42], [0, z.inner2, 4.1],
  ])
  expect(slabs[1].kappa).toBe(0)
  const f0 = ((cfg.fStartGHz + cfg.fStopGHz) / 2) * 1e9
  expect(slabs[0].kappa).toBeCloseTo(0.015 * 2 * Math.PI * f0 * 8.8541878e-12 * 4.1, 8)
  expect(cfg.thickness).toBe(1.6)
})

test("multiple plies between conductors get separate cells, region clipping and material defaults", () => {
  const split = [{ layer_type: "dielectric", thickness: 0.02 }, { ...prepreg, thickness: 0.0794 }]
  const { model, cfg } = fixture({ ...stack, layers: [...layers.slice(0, 2), ...split, ...layers.slice(3)] })
  cfg.region = { minX: -6, minY: -2, maxX: 6, maxY: 3 }
  cfg.epsR = 2.5
  cfg.tanD = 0
  cfg.fields.time = true
  const sim = buildSimulation(model, cfg).input!
  const slabs = sim.substrate.layers!
  expect(slabs).toHaveLength(4)
  expect(slabs[0]).toEqual({ epsilon: 2.5, kappa: 0, start: [-6, -2, 1.4438], stop: [6, 3, 1.4638] })
  expect(slabs[1].epsilon).toBe(4.1)
  expect(slabs[1].stop).toEqual([6, 3, slabs[0].start[2]])
  expect(sim.mesh.z).toContain(1.4438)
  const dump = sim.dumps.find((d) => d.domain === "time")!
  expect(dump.start[2]).toBe(1.4538)
  expect(sim.mesh.z).toContain(dump.start[2])
})

test("changing one dielectric invalidates the mesh cache even at identical heights", () => {
  const modified = layers.map((l) => l === core ? { ...core, loss_tangent: 0.007 } : l)
  const a = fixture(stack)
  const b = fixture({ ...stack, layers: modified })
  const before = buildSimulation(a.model, a.cfg).input!
  const after = buildSimulation(b.model, b.cfg).input!
  expect(before.mesh).toEqual(after.mesh)
  expect(meshKey(before)).not.toEqual(meshKey(after))
})

test("absent, foreign or disabled stackups keep manual homogeneous jobs unchanged", () => {
  const a = fixture()
  const before = buildSimulation(a.model, a.cfg).input!
  expect(before.substrate.layers).toBeUndefined()
  expect(before.ports[0].stop[2] - before.ports[0].start[2]).toBeCloseTo(1.6 / 3, 10)
  const b = fixture({ ...stack, pcb_board_id: "other" })
  expect(buildSimulation(b.model, b.cfg).input).toEqual(before)
  const c = fixture(stack)
  expect(buildSimulation(c.model, { ...c.cfg, useStackup: false }).input).toEqual(before)
})

test("a missing board layer count can be recovered from the stack without a copper trace on each layer", () => {
  const thin = { ...prepreg, thickness: 0.06125, loss_tangent: 0, relative_permittivity: 1 }
  const model = extractPcbModel([
    { ...board, num_layers: undefined }, trace,
    { ...stack, layers: [foil("top"), thin, ...layers.slice(3)] },
  ])
  expect(model.layers).toEqual(["top", "inner1", "inner2", "bottom"])
  const preview = buildSimulation(model, defaultConfig(model)).preview!
  expect(preview.substrate.layers![0]).toMatchObject({ epsilon: 1, kappa: 0 })
  expect(preview.substrate.stop[2]).toBeCloseTo(0.0994 + 1.265 + 0.06125, 9)
})

test("the configuration panel shows imported values and keeps manual overrides separate", () => {
  const { model, cfg } = fixture(stack)
  const panel = (useStackup: boolean) => {
    const config = { ...cfg, useStackup }
    const markup = renderToStaticMarkup(createElement(ConfigPanel, {
      model, config, built: buildSimulation(model, config), selection: null,
      pickingSecondPad: false, setConfig: () => {}, setPickingSecondPad: () => {}, openMesh: () => {},
    }))
    return markup.split("Substrate &amp; copper")[1].split("Copper model")[0]
  }
  const imported = panel(true)
  expect(imported).toContain("Use imported board stackup")
  expect(imported).not.toContain("Thickness")
  expect(imported.slice(imported.indexOf("<label"), imported.lastIndexOf("<label")).trim().replaceAll("><", ">\n<")).toMatchSnapshot()
  expect(panel(false)).toContain("Thickness")
  expect(panel(false)).not.toContain("1.4638 mm")
})

test("invalid or ambiguous stacks warn and never contribute partial geometry", () => {
  const bad = [null, { ...core, thickness: -1 }, { ...core, loss_tangent: -1 },
    { ...core, relative_permittivity: Infinity }, { ...core, thickness: 1e-8 }, mask]
  const inputs = [
    [stack, stack],
    [{ ...stack, layers: [...layers].reverse() }],
    [{ ...stack, layers: layers.filter((l) => l !== core) }],
    ...bad.map((value) => [{ ...stack, layers: layers.map((l) => l === core ? value : l) }]),
  ]
  for (const group of inputs) {
    const { model, cfg } = fixture(...group)
    expect(model.warnings.join(" ")).toContain("pcb_stackup")
    expect(buildSimulation(model, cfg).input!.substrate.layers).toBeUndefined()
    expect(model.layerZ.inner1).toBeCloseTo(1.6 * 2 / 3, 9)
  }
})

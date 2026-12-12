import { expect, test } from "bun:test"
import { Circuit } from "tscircuit"
import { buildSimulation, defaultConfig } from "../src/lib/build-sim"
import { extractPcbModel } from "../src/lib/extract"

test("four-layer copper sits exactly on the exported openEMS grid", async () => {
  const circuit = new Circuit()
  circuit.add(
    <board width="8mm" height="6mm" layers={4}>
      <capacitor name="C1" capacitance="10pF" footprint="0603" />
    </board>,
  )
  await circuit.renderUntilSettled()
  const model = extractPcbModel(circuit.getCircuitJson())
  expect(model.layers).toHaveLength(4)
  const [a, b] = model.pads
  const { input, errors } = buildSimulation(model, {
    ...defaultConfig(model),
    groundPlaneLayer: "inner1",
    ports: [{ kind: "lateral", id: "1", name: "feed", padA: a.id, padB: b.id, impedance: 50, excite: true }],
  })
  expect(errors).toEqual([])
  const plane = input!.polygons.find(p => p.z > 0 && p.z < model.board.thickness)!
  expect(input!.mesh.z).toContain(plane.z)
})

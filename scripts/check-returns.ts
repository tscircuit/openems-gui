import { join } from "node:path"
import { extractPcbModel, normalizeCircuitJson } from "../src/lib/extract"
import { pointInPolygon } from "../src/lib/geom"
import type { PcbModel, SimInput } from "../src/lib/types"

// Only use the solver's actual PEC edges. One vertex per grid node in PEC_dump.vtp.
export function checkReturns(model: PcbModel, sim: SimInput, labels: string[], xyz: Float32Array, edges: Uint32Array) {
  const count = xyz.length / 3
  if (!Number.isInteger(count) || !count || !edges.length || edges.length % 2 ||
      !xyz.every(Number.isFinite) || edges.some(i => i >= count)) throw new Error("Invalid openEMS PEC graph")
  const parent = Int32Array.from({ length: count }, (_, i) => i)
  function root(i: number) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  for (let i = 0; i < edges.length; i += 2) parent[root(edges[i])] = root(edges[i + 1])
  const port = sim.ports[0]
  const contacts = model.pads.filter(p => p.net).map(p => {
    const { minX, maxX, minY, maxY } = p.bbox
    const zs = p.layers.map(l => model.layerZ[l])
    const groups = new Set<number>()
    for (let i = 0; i < count; i++) {
      const x = xyz[3*i], y = xyz[3*i+1]
      if (x < minX || x > maxX || y < minY || y > maxY) continue
      if (zs.some(z => Math.abs(xyz[3*i+2] - z) < 1e-5) && pointInPolygon({ x, y }, p.polygon)) groups.add(root(i))
    }
    return { label: p.label, net: p.net, groups }
  })
  const terminals = labels.map((label, side) => {
    const pad = contacts.find(p => p.label === label)
    if (!pad) throw new Error("Missing labelled terminal " + label)
    const end = side ? port.stop : port.start
    let group = -1
    for (let i = 0; i < count; i++) {
      if (end.every((v, k) => Math.abs(xyz[i*3+k] - v) < 1e-5)) {
        group = root(i)
        break
      }
    }
    const same = contacts.filter(p => p.net === pad.net)
    const missing = same.filter(p => p.groups.size !== 1 || !p.groups.has(group)).map(p => p.label)
    const bridged = contacts.filter(p => p.net !== pad.net && p.groups.has(group)).map(p => p.label)
    return { label, net: pad.net, pads: same.length, missing, bridged }
  })
  return { terminals, passed: terminals.length === 2 && terminals.every(t => !t.missing.length && !t.bridged.length) }
}

if (import.meta.main) {
  const [board, dir] = Bun.argv.slice(2)
  const model = extractPcbModel(normalizeCircuitJson(await Bun.file(board).json()))
  const { points, edges } = await Bun.file(join(dir, "mesh.json")).json()
  const data = await Bun.file(join(dir, "pec.bin")).arrayBuffer()
  if (points * 12 + edges * 8 !== data.byteLength) throw new Error("Truncated openEMS PEC graph")
  const sim = await Bun.file(join(dir, "sim.json")).json()
  const { pads, model: settings } = await Bun.file(join(dir, "job.json")).json()
  if (settings) model.layerZ = Object.fromEntries(model.layers.map((layer, i) => [layer, settings.layerZMm[i]]))
  const check = checkReturns(model, sim, pads, new Float32Array(data, 0, points*3), new Uint32Array(data, points*12))
  await Bun.write(join(dir, "connectivity.json"), JSON.stringify(check, null, 2))
  if (!check.passed) {
    console.error("Review missing and bridged pads in", join(dir, "connectivity.json"))
    process.exitCode = 1
  }
}

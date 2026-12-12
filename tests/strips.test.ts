import { expect, test } from "bun:test"
import { joinStrips } from "../src/lib/join-strips"

test("only join complete, matching edges in the same layer", () => {
  const strip = (x: number, y: number, z = 0) => ({
    z, points: [[x,y], [x+1,y], [x+1,y+1], [x,y+1]] as [number, number][],
  })
  const polygons = [strip(0, 0), strip(0, 1), strip(0, 2, 1), strip(0.5, 2), strip(0, 3)]
  const out = joinStrips(polygons)
  expect(out).toHaveLength(4)
  expect(out[0].points).toEqual([[1,0], [1,1], [1,2], [0,2], [0,1], [0,0]])
  expect(polygons[0].points).toHaveLength(4)
})

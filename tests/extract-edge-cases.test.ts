import { describe, expect, test } from "bun:test"
import { extractPcbModel, parseValue } from "../src/lib/extract"

describe("parseValue", () => {
  test("parses SPICE meg prefix and RKM shorthand without misreading meg as milli", () => {
    expect(parseValue("10meg")).toBe(10e6)
    expect(parseValue("4.7MEG")).toBe(4.7e6)
    expect(parseValue("2.2megohm")).toBe(2.2e6)
    expect(parseValue("100mΩ")).toBeCloseTo(0.1, 12)
    expect(parseValue("4k7")).toBe(4700)
    expect(parseValue("2u2")).toBeCloseTo(2.2e-6, 15)
    expect(parseValue("3p3")).toBeCloseTo(3.3e-12, 18)
    expect(parseValue("1R5")).toBe(1.5)
    expect(parseValue("8.2nH")).toBeCloseTo(8.2e-9, 15)
  })
})

describe("extractPcbModel plated holes and via layer spans", () => {
  test("extracts rotated_pill plated holes without skipping them", () => {
    const model = extractPcbModel([
      { type: "pcb_board", pcb_board_id: "b1", width: 20, height: 20, thickness: 1.6, num_layers: 2 },
      {
        type: "pcb_plated_hole",
        pcb_plated_hole_id: "ph_rot_pill",
        shape: "rotated_pill",
        x: 2,
        y: 3,
        outer_width: 3,
        outer_height: 1.4,
        hole_width: 1.8,
        hole_height: 0.8,
        ccw_rotation: 90,
        layers: ["top", "bottom"],
      },
    ])
    expect(model.warnings).toEqual([])
    expect(model.pads).toHaveLength(1)
    expect(model.barrels).toHaveLength(1)
    // Rotated 90 deg CCW: width (3) becomes Y span, height (1.4) becomes X span
    const pad = model.pads[0]
    expect(pad.bbox.maxX - pad.bbox.minX).toBeCloseTo(1.4, 2)
    expect(pad.bbox.maxY - pad.bbox.minY).toBeCloseTo(3, 2)
  })

  test("applies hole_offset_x and hole_offset_y to plated hole barrel coordinates", () => {
    const model = extractPcbModel([
      { type: "pcb_board", pcb_board_id: "b1", width: 20, height: 20, thickness: 1.6, num_layers: 2 },
      {
        type: "pcb_plated_hole",
        pcb_plated_hole_id: "ph_offset",
        shape: "circular_hole_with_rect_pad",
        x: 5,
        y: -2,
        hole_diameter: 0.8,
        rect_pad_width: 3,
        rect_pad_height: 2,
        hole_offset_x: 0.6,
        hole_offset_y: -0.25,
        layers: ["top", "bottom"],
      },
    ])
    expect(model.barrels).toHaveLength(1)
    expect(model.barrels[0].x).toBeCloseTo(5.6, 6)
    expect(model.barrels[0].y).toBeCloseTo(-2.25, 6)
  })

  test("spans min to max layer for pcb_via even when layers array is unordered", () => {
    const model = extractPcbModel([
      { type: "pcb_board", pcb_board_id: "b1", width: 20, height: 20, thickness: 1.6, num_layers: 4 },
      {
        type: "pcb_via",
        pcb_via_id: "via_unordered",
        x: 1,
        y: 1,
        outer_diameter: 0.6,
        hole_diameter: 0.3,
        layers: ["top", "bottom", "inner1", "inner2"],
      },
    ])
    expect(model.barrels).toHaveLength(1)
    expect(model.barrels[0].layers).toEqual(["top", "inner1", "inner2", "bottom"])
  })
})

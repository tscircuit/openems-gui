import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { createApp } from "../server/app"
import { crossingTime, fft, riseTime1090Ps } from "../src/lib/timedomain"

describe("timedomain edge cases", () => {
  test("fft rejects empty or mismatched real/imaginary arrays", () => {
    expect(() => fft(new Float64Array(0), new Float64Array(0))).toThrow()
    expect(() => fft(new Float64Array(4), new Float64Array(2))).toThrow()
  })

  test("crossingTime detects an exact crossing at the first sample", () => {
    expect(crossingTime([10, 20, 30], [0.5, 0.8, 1.0], 0.5)).toBe(10)
  })

  test("riseTime1090Ps returns null for zero/negligible final DC gain", () => {
    expect(
      riseTime1090Ps({
        t: [-10, 0, 10, 20],
        v: [-0.01, 0, 0.01, 0],
        final: 0,
        riseTimePs: 20,
      }),
    ).toBeNull()
  })
})

describe("server staticFile and job log pagination edge cases", () => {
  test("staticFile handles trailing-slash uiDir and rejects malformed percent-encoding with 400", async () => {
    const root = mkdtempSync(join(tmpdir(), "openems-gui-edge-"))
    try {
      const uiDir = join(root, "ui")
      mkdirSync(uiDir, { recursive: true })
      writeFileSync(join(uiDir, "index.html"), "<html>ok</html>")

      const app = createApp({
        dataDir: join(root, "data"),
        examplesDir: join(root, "examples"),
        engineDir: join(root, "engine"),
        uiDir: uiDir + sep,
      })

      const okRes = await app.handle(new Request("http://localhost/index.html"))
      expect(okRes.status).toBe(200)
      expect(await okRes.text()).toBe("<html>ok</html>")

      const badRes = await app.handle(new Request("http://localhost/%E0%A4%A"))
      expect(badRes.status).toBe(400)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("getJob clamps negative since offsets to 0 instead of slicing from the end", () => {
    const root = mkdtempSync(join(tmpdir(), "openems-gui-jobs-"))
    try {
      const dataDir = join(root, "data")
      const jobDir = join(dataDir, "jobs", "job-1")
      mkdirSync(jobDir, { recursive: true })
      writeFileSync(
        join(jobDir, "meta.json"),
        JSON.stringify({
          id: "job-1",
          name: "test",
          circuitName: "test",
          createdAt: 1,
          status: "done",
          engine: "test",
          messages: [],
          progress: {
            run: 1,
            totalRuns: 1,
            timestep: 1,
            maxTimesteps: 10,
            energyDb: -50,
            endCriteriaDb: -40,
            speedMCs: 1,
            cells: 10,
            stage: "Done",
          },
          resultsVersion: 1,
        }),
      )
      writeFileSync(join(jobDir, "log.txt"), "line1\nline2\nline3\n")

      const app = createApp({
        dataDir,
        examplesDir: join(root, "examples"),
        engineDir: join(root, "engine"),
      })

      const res = app.jobs.getJob("job-1", -1)
      expect(res?.log).toEqual(["line1", "line2", "line3"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

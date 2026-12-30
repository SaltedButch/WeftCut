import type { Gpu } from './gpu'
import { follow, type Box, type Frame } from './tracker'
export type Result = Box | null | 'absent' | undefined
export type Span = { from: number; to: number }
export function uncertain(results: Result[]): Span[] {
  const spans: Span[] = []
  for (let i = 0; i < results.length; i++) {
    if (results[i] !== null) continue
    const from = i
    while (results[i + 1] === null) i++
    spans.push({ from, to: i })
  }
  return spans
}
function signature(frame: Frame, box: Box) {
  const samples = []
  let mean = 0
  for (let y = 0; y < box.height; y += Math.ceil(box.height / 20)) {
    for (let x = 0; x < box.width; x += Math.ceil(box.width / 20)) {
      const offset = y * frame.width + x
      const value = frame.pixels[box.y * frame.width + box.x + offset]!
      mean += value
      samples.push({ offset, value })
    }
  }
  mean /= samples.length
  const sorted = [...samples].sort((a, b) => a.value - b.value)
  const probes = []
  for (let i = 0; i < 6; i++) {
    const j = Math.floor((i / 12) * sorted.length)
    probes.push(sorted[j]!, sorted[sorted.length - 1 - j]!)
  }
  return {
    samples,
    probes,
    contrast: samples.reduce((sum, p) => sum + Math.abs(p.value - mean), 0) / samples.length,
  }
}
function distance(
  frame: Frame,
  base: number,
  points: ReturnType<typeof signature>['samples'],
  limit: number,
) {
  let sum = 0
  for (let j = 0; j < points.length; j++) {
    const p = points[j]!
    sum += Math.abs(frame.pixels[base + p.offset]! - p.value)
    if (sum > limit * points.length) return Infinity
  }
  return sum / points.length
}

function locate(
  frame: Frame,
  box: Box,
  ref: ReturnType<typeof signature>,
  scores?: Uint32Array,
): Box | null {
  if (ref.contrast < 5) return null
  let best = Infinity,
    runnerUp = Infinity
  let found: Box | null = null
  const gap = Math.min(4, Math.floor(Math.min(box.width, box.height) / 5))
  for (let y = 0; y <= frame.height - box.height; y++) {
    for (let x = 0; x <= frame.width - box.width; x++) {
      const base = y * frame.width + x
      if (!scores && distance(frame, base, ref.probes, 22) > 22) continue
      const score = scores
        ? scores[y * (frame.width - box.width + 1) + x]! / ref.samples.length
        : distance(frame, base, ref.samples, Math.min(best + 2, 18))
      if (score > 18) continue
      const separate = found && Math.max(Math.abs(x - found.x), Math.abs(y - found.y)) > gap
      if (score < best) {
        if (separate) runnerUp = Math.min(best, runnerUp)
        best = score
        found = { ...box, x, y }
      } else if (separate) runnerUp = Math.min(runnerUp, score)
      if (runnerUp < 2) return null
    }
  }
  return best <= Math.min(16, ref.contrast * 0.7) && runnerUp - best >= 2 ? found : null
}

export type Engine = { gpu?: Gpu | undefined; onFailure?: (error: unknown) => void }
export function tracker(first: Frame, initial: Box, engine: Engine = {}, startLost = false) {
  const reference = signature(first, initial)
  let previous = first,
    last = initial,
    lost = startLost
  return async (frame: Frame): Promise<Box | null> => {
    async function run(gpu?: Gpu) {
      let box = lost
        ? null
        : gpu
          ? await gpu.follow(previous, frame, last)
          : follow(previous, frame, last, 12)
      if (box && distance(frame, box.y * frame.width + box.x, reference.samples, 42) > 42) box = null
      if (box || reference.contrast < 5) return box
      const scores = gpu
        ? await gpu.match(
            first,
            frame,
            initial,
            reference.probes.map((p) => p.offset),
          )
        : undefined
      return locate(frame, initial, reference, scores)
    }
    let box: Box | null
    try {
      box = await run(engine.gpu)
    } catch (e) {
      if (!engine.gpu) throw e
      engine.gpu = undefined
      engine.onFailure?.(e)
      box = await run()
    }
    lost = !box
    if (box) {
      last = box
      previous = frame
    }
    return box
  }
}
type ScanRequest = {
  i: number
  direction: number
  recheck?: { position: number; total: number }
}

export async function* scan(
  results: Result[],
  anchors: Set<number>,
  seed: number,
  frame: Frame,
  box: Box,
  repair: boolean,
  engine: Engine = {},
): AsyncGenerator<ScanRequest, void, Frame> {
  const gaps = repair ? uncertain(results) : []
  const local = gaps.find((gap) => gap.from <= seed && seed <= gap.to)
  results[seed] = box
  anchors.add(seed)
  for (const direction of [1, -1]) {
    let same = 0
    const next = tracker(frame, box, engine)
    for (let i = seed + direction; i >= 0 && i < results.length; i += direction) {
      const old = results[i]
      if (anchors.has(i) || old === 'absent') break
      // A different gap is a discontinuity. Do not carry a nearby position
      // across it or replace the accepted track on its far side.
      if (repair && old === null && (!local || i < local.from || i > local.to)) break
      const current: Frame = yield { i, direction }
      const candidate = await next(current)
      if (repair && !candidate && old) break
      results[i] = candidate
      same =
        old && candidate && Math.abs(old.x - candidate.x) <= 1 && Math.abs(old.y - candidate.y) <= 1
          ? same + 1
          : 0
      if (repair && same >= 3) break
    }
  }

  const others = gaps.filter((gap) => gap !== local)
  const total = others.reduce((sum, gap) => sum + gap.to - gap.from + 1, 0)
  let position = 0
  for (const { from, to } of others) {
    // Start with a full-frame, ambiguity-checked match against the user's
    // correction. Only follow locally once that subject has been reacquired.
    const next = tracker(frame, box, engine, true)
    for (let i = from; i <= to; i++) {
      if (results[i] !== null || anchors.has(i)) continue
      const current: Frame = yield { i, direction: 1, recheck: { position: ++position, total } }
      results[i] = await next(current)
    }
  }
}

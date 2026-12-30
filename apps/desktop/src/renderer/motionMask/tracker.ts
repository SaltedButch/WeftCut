export type Frame = { width: number; height: number; pixels: Uint8Array }
export type Box = { x: number; y: number; width: number; height: number }

function fits(frame: Frame, box: Box) {
  return (
    box.x >= 0 && box.y >= 0 && box.x + box.width <= frame.width && box.y + box.height <= frame.height
  )
}

function difference(a: Frame, b: Frame, box: Box, x: number, y: number) {
  let sum = 0
  let count = 0
  const step = Math.max(1, Math.ceil(Math.max(box.width, box.height) / 24))
  for (let row = 0; row < box.height; row += step) {
    const from = (box.y + row) * a.width + box.x
    const to = (y + row) * b.width + x
    for (let col = 0; col < box.width; col += step) {
      sum += Math.abs(a.pixels[from + col]! - b.pixels[to + col]!)
      count++
    }
  }
  return sum / count
}

function search(a: Frame, b: Frame, box: Box, radius: number): Box | null {
  let best = Infinity
  let second = Infinity
  let candidate = box
  const scores = []
  for (let y = Math.max(0, box.y - radius); y <= Math.min(b.height - box.height, box.y + radius); y++) {
    for (let x = Math.max(0, box.x - radius); x <= Math.min(b.width - box.width, box.x + radius); x++) {
      const score = difference(a, b, box, x, y)
      scores.push({ x, y, score })
      if (score < best) {
        best = score
        candidate = { ...box, x, y }
      }
    }
  }
  const gap = Math.min(3, Math.floor(Math.min(box.width, box.height) / 6))
  for (const { x, y, score } of scores) {
    if (Math.max(Math.abs(x - candidate.x), Math.abs(y - candidate.y)) > gap)
      second = Math.min(second, score)
  }
  return best <= 20 && second < Infinity && second - best >= 2 ? candidate : null
}

export function follow(a: Frame, b: Frame, box: Box, radius = 8): Box | null {
  for (const frame of [a, b]) {
    if (
      ![frame.width, frame.height].every((n) => Number.isSafeInteger(n) && n > 0) ||
      frame.width * frame.height !== frame.pixels.length
    )
      throw new RangeError('Invalid frame')
  }
  if (
    a.width !== b.width ||
    a.height !== b.height ||
    ![box.x, box.y, box.width, box.height, radius].every(Number.isSafeInteger) ||
    box.width <= 0 ||
    box.height <= 0 ||
    radius < 1 ||
    !fits(a, box)
  ) {
    throw new RangeError('Invalid search')
  }
  const forward = search(a, b, box, radius)
  if (!forward) return null
  const reverse = search(b, a, forward, radius)
  return reverse?.x === box.x && reverse.y === box.y ? forward : null
}

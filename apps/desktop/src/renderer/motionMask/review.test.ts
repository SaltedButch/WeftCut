import { test } from 'vitest'
import assert from 'node:assert/strict'
import { scan, tracker, uncertain, type Result } from './review'

function image(...xs: number[]) {
  const width = 152,
    height = 48
  const pixels = new Uint8Array(width * height)
  for (const x of xs) {
    for (let i = 0; i < 12; i++)
      for (let j = 0; j < 12; j++) pixels[(8 + j) * width + x + i] = 50 + ((17 * i + j * 29) % 200)
  }
  return { pixels, width, height }
}
const box = (x: number) => ({ x, y: 8, width: 12, height: 12 })

test('covers a full clip in both directions and reacquires the subject after a gap', async () => {
  const results: Result[] = new Array(1680).fill(undefined)
  function pos(i: number) {
    return (i < 600 ? 12 : 105) + Math.round(Math.sin(i / 15) * 8)
  }
  const iterator = scan(results, new Set(), 900, image(pos(900)), box(pos(900)), false)
  let step = await iterator.next()
  while (!step.done) {
    const { i } = step.value
    step = await iterator.next(i >= 500 && i < 600 ? image() : image(pos(i)))
  }
  assert.deepEqual(uncertain(results), [{ from: 500, to: 599 }])
  for (const [i, result] of results.entries())
    assert.deepEqual(result, i >= 500 && i < 600 ? null : box(pos(i)))
})
test('rejects ambiguous matches and tracks absence through the end', async () => {
  const next = tracker(image(7), box(7))
  assert.equal(await next(image()), null)
  assert.equal(await next(image(30, 100)), null)
  assert.deepEqual(await next(image(100)), box(100))
  assert.equal(await next(image()), null)
  assert.deepEqual(uncertain([box(1), null, null, 'absent', box(2), null]), [
    { from: 1, to: 2 },
    { from: 5, to: 5 },
  ])
})
test('corrections stop at user anchors and confirmed absences', async () => {
  const results: Result[] = [box(19), 'absent', null, null, null, box(55), box(74)]
  const anchors = new Set([5])
  const correction = scan(results, anchors, 3, image(80), box(80), true)
  let step = await correction.next()
  while (!step.done) step = await correction.next(image(80 + step.value.i - 3))
  assert.deepEqual(results, [box(19), 'absent', box(79), box(80), box(81), box(55), box(74)])
  assert.ok(anchors.has(3))
})

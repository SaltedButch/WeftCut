import { describe, it, expect } from 'vitest'
import { maskTracks } from './tracks'
import { resolveAnimated } from '../render/animated'

const box = { x: 5, y: 10, width: 20, height: 30 }
describe('motion mask', () => {
  it('hides only on confirmed gaps and holds between clip-local keys', () => {
    const p = maskTracks([box, 'absent', { ...box, x: 80 }], [0, 33367, 66733], 100, 100, 5, '#ff0000')
    expect(resolveAnimated(p.visible, 33366, 0)).toBe(1)
    expect(resolveAnimated(p.visible, 33367, 1)).toBe(0)
    expect(resolveAnimated(p.visible, 66733, 0)).toBe(1)
    expect(resolveAnimated(p.x, 66733, 0)).toBeCloseTo(0.7)
    expect(resolveAnimated(p.width, 0, 0)).toBeCloseTo(0.3)
    expect(resolveAnimated(p.red, 0, 0)).toBe(1)
  })
  it('rejects lost or unprocessed frames', () => {
    for (const missing of [null, undefined])
      expect(() => maskTracks([box, missing], [0, 40000], 100, 100, 0, '#000000')).toThrow()
  })
})

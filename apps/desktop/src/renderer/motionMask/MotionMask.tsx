import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { addEffect, type LayerSummary, type VideoClipView } from '../ipc'
import { refreshProjectStore, useProjectStore, useProjectSummary } from '../state/projectStore'
import { seekLocalUs } from '../state/playheadProjection'
import { transportPause, usePlaybackStore } from '../state/playbackStore'
import { useAppSettingsStore } from '../settings/appSettingsStore'
import { notify } from '../pack/packJobs'
import { refusalText } from '../errors/tryMutate'
import { frameIndexRound, timeUsAtFrame } from '../frames'
import { createGpu } from './gpu'
import { follow } from './tracker'
import { scan, uncertain, type Engine, type Result } from './review'
import type { Box, Frame } from './tracker'
import { useReviewPlayer } from './useReviewPlayer'
import type { Span } from './review'
import { maskTracks } from './tracks'
import { resolveAnimated } from '../render/animated'
import { VISUAL_EFFECT_PARAMS } from '../../shared/effects/params'
import { paintMask } from './emoji'
import { EmojiPicker } from './EmojiPicker'
import './motionMask.css'

type Props = {
  layer: LayerSummary
  clip: VideoClipView
  num: number
  den: number
  onMutated: () => Promise<void>
}

export function MotionMask(props: Props) {
  const { t } = useTranslation()
  const media = useProjectSummary()?.media.find((m) => m.id === props.clip.media_id)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="motion-launch"
        disabled={!media?.available || props.layer.locked}
        onClick={() => setOpen(true)}
      >
        {t('effects.motionMask.name')}…
      </button>
      {open && media && (
        <MotionMaskDialog {...props} path={media.path} close={() => setOpen(false)} />
      )}
    </>
  )
}

type DialogProps = Props & { path: string; close: () => void }

export function MotionMaskDialog(props: DialogProps) {
  const { layer, clip, path } = props
  const key = [layer.id, layer.t_start_us, layer.t_end_us, clip.src_in_us, props.num, props.den, path].join(':')
  return createPortal(<Editor key={key} {...props} />, document.body)
}

function Editor({
  layer,
  clip,
  path,
  num,
  den,
  close,
  onMutated,
}: DialogProps) {
  const { t } = useTranslation()
  const label = (key: string) => t('effects.motionMask.' + key)
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState('')
  const [job, setJob] = useState<'tracking' | 'saving' | null>(null)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const saving = useRef(false)
  const [progress, setProgress] = useState(0)
  const [recheck, setRecheck] = useState<{ position: number; total: number } | null>(null)
  const [recovered, setRecovered] = useState<number | null>(null)
  const [action, setAction] = useState<'correct' | Span | null>(null)
  const [mode, setMode] = useState('auto')
  const [active, setActive] = useState('')
  const [pad, setPad] = useState(6)
  const [color, setColor] = useState('#111111')
  const [emoji, setEmoji] = useState(0)
  const [showOthers, setShowOthers] = useState(true)
  const addAnother = useRef(false)
  const masks = useMemo(() => layer.effects.filter((effect) => effect.kind === 'motionMask'), [layer.effects])
  const [show, setShow] = useState(true)
  const [checked, setChecked] = useState(false)
  const start = frameIndexRound(layer.t_start_us, num, den)
  const count = frameIndexRound(layer.t_end_us, num, den) - start
  const [times] = useState(() =>
    Array.from({ length: count }, (_, i) => timeUsAtFrame(start + i, num, den) - layer.t_start_us),
  )
  const player = useReviewPlayer(path, clip, times, 1000 * den / num, label('decode'))
  const { index, source, playing, target, seek, pause } = player
  type Snapshot = { results: Result[]; anchors: Set<number>; seed: number }
  const [trackState, setTrackState] = useState<Snapshot | null>(null)
  const [history, setHistory] = useState<Snapshot[]>([])
  const [scratch] = useState(() => document.createElement('canvas'))
  const origin = useRef<{ x: number; y: number } | null>(null)
  const cancelled = useRef(false)
  const gaps = useMemo(() => trackState ? uncertain(trackState.results) : [], [trackState])
  const gap = gaps.find((g) => index >= g.from && index <= g.to)
  const selected = useMemo(() => trackState?.results.find((r): r is Box => !!r && r !== 'absent'), [trackState])
  const busy = !player.ready || !!job
  const locked = busy || target !== null
  const correcting = action === 'correct'
  const range = action && action !== 'correct' ? action : null
  const canDraw = !locked && !playing && (!trackState || correcting)
  const canApply = !locked && !playing && !action && !gaps.length && !!selected
  const current = trackState?.results[index]

  function commit(next: Snapshot) {
    setRecovered(null)
    if (trackState) setHistory((prev) => [...prev.slice(-19), trackState])
    setTrackState(next)
    setAction(null)
    setChecked(false)
    setError('')
  }

  function paint(i: number, outline?: Box) {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.drawImage(source, 0, 0)
    // Only composite onto the review canvas. Tracking always samples the original.
    if (showOthers) {
      const defaults = VISUAL_EFFECT_PARAMS.motionMask!
      for (const effect of masks) {
        const value = (key: string) => resolveAnimated(effect.params[key], times[i]!, defaults[key]!.default)
        if (!effect.enabled || value('visible') < 0.5) continue
        const rgb = ['red', 'green', 'blue'].map((channel) => value(channel) * 255)
        paintMask(ctx, value('x') * source.width, value('y') * source.height,
          value('width') * source.width, value('height') * source.height,
          'rgb(' + rgb.join(',') + ')', value('emoji'))
      }
    }
    const b = outline ?? (correcting ? null : trackState?.results[i])
    if (!b || b === 'absent') return
    if (show && !outline) {
      const x = Math.max(0, Math.min(source.width - b.width - 2 * pad, b.x - pad))
      const y = Math.max(0, Math.min(source.height - b.height - 2 * pad, b.y - pad))
      paintMask(ctx, x, y, Math.min(source.width, b.width + 2 * pad),
        Math.min(source.height, b.height + 2 * pad), color, emoji)
    }
    ctx.strokeStyle = '#67ffca'
    ctx.strokeRect(b.x, b.y, b.width, b.height)
  }
  function gray(image: CanvasImageSource): Frame {
    const { width, height } = source
    if (scratch.width !== width || scratch.height !== height) {
      scratch.width = width
      scratch.height = height
    }
    const pixels = scratch.getContext('2d', { willReadFrequently: true })!
    pixels.drawImage(image, 0, 0)
    const data = pixels.getImageData(0, 0, width, height).data
    const out = new Uint8Array(width * height)
    for (let j = 0; j < out.length; j++)
      out[j] = (77 * data[j * 4]! + 150 * data[j * 4 + 1]! + 29 * data[j * 4 + 2]!) >> 8
    return { width, height, pixels: out }
  }
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => {
      cancelled.current = true
      element.close()
    }
  }, [])
  useLayoutEffect(() => {
    if (!player.ready || !canvas.current) return
    if (canvas.current.width !== source.width || canvas.current.height !== source.height) {
      canvas.current.width = source.width
      canvas.current.height = source.height
    }
    paint(index)
  }, [player.ready, show, color, emoji, showOthers, masks, pad, index, trackState, correcting, job, pendingId])

  async function runTracking(box: Box) {
    if (locked) return
    setRecheck(null)
    setRecovered(null)
    setJob('tracking')
    setError('')
    cancelled.current = false
    try {
      await track(box)
    } catch (e) {
      if (!cancelled.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setJob(null)
    }
  }

  async function track(box: Box) {
    // Keep the reviewed frame and the last accepted track intact until completion.
    const results: Result[] = trackState?.results.slice() ?? Array(count).fill(undefined)
    const anchors = new Set(trackState?.anchors)
    setProgress(index)
    const engine: Engine = { onFailure: () => setActive('CPU') }
    let device: Awaited<ReturnType<typeof createGpu>> | undefined
    const first = gray(source)
    if (mode !== 'cpu') {
      try {
        device = await createGpu()
        if (mode === 'gpu') engine.gpu = device
        else {
          const start = performance.now()
          for (let i = 0; i < 5; i++) follow(first, first, box, 12)
          const cpu = performance.now() - start
          await device.follow(first, first, box)
          const t = performance.now()
          for (let i = 0; i < 5; i++) await device.follow(first, first, box)
          if (performance.now() - t < cpu) engine.gpu = device
        }
      } catch {
        setActive('CPU')
      }
    }
    setActive(engine.gpu ? 'WebGPU' : 'CPU')
    try {
      const iterator = scan(results, anchors, index, first, box, !!trackState, engine)
      let step = await iterator.next()
      let matched = 0
      let lastUpdate = performance.now()
      while (!step.done && !cancelled.current) {
        const { i, direction, recheck } = step.value
        if (recheck?.position === 1) setRecheck(recheck)
        const frame = await player.read(i, direction)
        if (cancelled.current) return
        step = await iterator.next(gray(frame))
        if (recheck && results[i]) matched++
        // Scattered one-frame gaps may never land on a multiple of eight.
        if (performance.now() - lastUpdate >= 50) {
          if (recheck) setRecheck(recheck)
          else setProgress(i)
          await new Promise((r) => setTimeout(r, 0))
          lastUpdate = performance.now()
        }
      }
      if (cancelled.current) return
      commit({ results, anchors, seed: index })
      if (gaps.some((span) => index < span.from || index > span.to)) setRecovered(matched)
      setShow(true)
    } finally {
      device?.dispose()
    }
  }
  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    return {
      x: Math.min(
        source.width,
        Math.max(0, Math.round(((e.clientX - r.left) * source.width) / r.width)),
      ),
      y: Math.min(
        source.height,
        Math.max(0, Math.round(((e.clientY - r.top) * source.height) / r.height)),
      ),
    }
  }
  function selection(e: React.PointerEvent<HTMLCanvasElement>) {
    const a = origin.current!,
      b = point(e)
    if (selected)
      return {
        ...selected,
        x: Math.max(0, Math.min(source.width - selected.width, Math.round(b.x - selected.width / 2))),
        y: Math.max(0, Math.min(source.height - selected.height, Math.round(b.y - selected.height / 2))),
      }
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y),
    }
  }
  function undo() {
    const previous = history.at(-1)
    if (!previous || !trackState) return
    seek(trackState.seed)
    setTrackState(previous)
    setRecovered(null)
    setHistory(history.slice(0, -1))
    setChecked(false)
    setError('')
  }

  function confirmAbsence() {
    if (!range || !trackState) return
    const results = trackState.results.slice()
    const anchors = new Set(trackState.anchors)
    results.fill('absent', range.from, range.to + 1)
    for (const i of anchors) if (i >= range.from && i <= range.to) anchors.delete(i)
    commit({ results, anchors, seed: index })
  }

  function cancelAction() {
    pause()
    origin.current = null
    setAction(null)
    setError('')
  }

  function report() {
    pause()
    setRecovered(null)
    setAction('correct')
    setChecked(false)
    setError('')
  }

  async function applyMask(another = false) {
    if (!trackState || saving.current || (!pendingId && (!checked || !canApply))) return
    saving.current = true
    if (!pendingId) addAnother.current = another
    setJob('saving')
    setError('')
    let id = pendingId
    try {
      // Once the command has returned an id, retries only refresh the project.
      const params = maskTracks(trackState.results, times, source.width, source.height, pad, color, emoji)
      if (!id) {
        id = await addEffect(layer.id, 'motionMask', params)
        setPendingId(id)
        await onMutated()
      }
      const findMask = () => useProjectStore.getState().layerById.get(layer.id)?.effects
        .find((effect) => effect.id === id && effect.kind === 'motionMask')
      if (pendingId || !findMask()) await refreshProjectStore()
      const effect = findMask()
      if (!effect) throw Error(label('missingEffect'))
      if (!effect.enabled) throw Error(label('disabledEffect'))
      for (const [name, expected] of Object.entries(params)) {
        const actual = effect.params[name]
        const detail = label('unverified') + ' · ' + label('params.' + name)
        if (!actual || actual.mode !== expected.mode) throw Error(detail)
        if (expected.mode === 'Static') {
          if (actual.value !== expected.value) throw Error(detail)
          continue
        }
        if (actual.mode !== 'Keyframed' || actual.value.length !== expected.value.length) throw Error(detail)
        for (const [i, key] of expected.value.entries()) {
          const saved = actual.value[i]
          if (!saved || saved.t_us !== key.t_us || saved.value !== key.value || saved.segment.kind !== 'Hold') {
            throw Error(detail + ' · ' + (key.t_us / 1e6).toFixed(3) + ' s')
          }
        }
      }

      const compId = useProjectStore.getState().compositionIdByLayerId.get(layer.id)
      const frame = current && current !== 'absent' ? index
        : trackState.results.findIndex((r) => !!r && r !== 'absent')
      if (compId && frame >= 0) {
        if (usePlaybackStore.getState().requestedPlaying) transportPause()
        seekLocalUs(compId, layer.t_start_us + times[frame]!)
      }
      const enabled = useAppSettingsStore.getState().settings.preview_effects_enabled
      notify({
        id: 'motion-mask-' + id, outcome: 'ok', title: label('added'),
        body: enabled ? label('checkPreview') : label('previewOff'),
      })
      if (addAnother.current) {
        setPendingId(null)
        setTrackState(null)
        setRecovered(null)
        setHistory([])
        setChecked(false)
        setShowOthers(true)
        setShow(true)
        setEmoji(0)
        setActive('')
        setAction(null)
      } else close()
    } catch (e) {
      setError((id ? label('refreshFailed') : label('saveFailed')) + ' ' + refusalText(e))
    } finally {
      saving.current = false
      setJob(null)
    }
  }

  function jump(direction: number) {
    const next = direction > 0
      ? gaps.find((g) => g.from > index) ?? gaps[0]
      : gaps.slice().reverse().find((g) => g.to < index) ?? gaps.at(-1)
    if (next) seek(next.from)
  }

  const spanText = (span: Span) => (span.from + 1) + '–' + (span.to + 1)
  const status = job === 'tracking' && recheck ? label('rechecking') + ' ' + recheck.position + ' / ' + recheck.total
    : job === 'tracking' ? label('working') + ' ' + (progress + 1) + ' / ' + count
    : busy ? label('working')
    : correcting ? label('correct')
    : range ? label('warning') + ' ' + spanText(range)
    : !trackState ? label('select')
    : !selected ? label('empty')
    : gap ? label('unresolved') + ' ' + spanText(gap)
    : current === 'absent' ? label('hidden')
    : label('review')

  return (
    <dialog
      ref={dialog}
      className="motion-editor"
      aria-label={label('name')}
      onCancel={(e) => {
        if (job || action) {
          e.preventDefault()
          if (job === 'tracking') cancelled.current = true
          else if (!job) cancelAction()
        } else close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (busy || pendingId || correcting || origin.current || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          seek((target ?? index) + (e.key === 'ArrowLeft' ? -1 : 1))
        }
      }}
    >
      <header>
        <b>{label('name')} {masks.length + (pendingId && masks.some((m) => m.id === pendingId) ? 0 : 1)}</b>
        <span>{index + 1} / {count} · {((times[index] ?? 0) / 1e6).toFixed(2)} s</span>
        <button disabled={job === 'saving'} aria-label={label('close')} onClick={close}>×</button>
      </header>
      {pendingId ? <div className="motion-receipt">
        {job === 'saving' ? <p role="status">{label('saving')}</p> : <>
          <p role="alert">{error}</p>
          <button onClick={() => void applyMask()}>{label('retryRefresh')}</button>
        </>}
      </div> : <>
      <canvas
        ref={canvas}
        className={canDraw ? 'motion-draw' : ''}
        onPointerDown={(e) => {
          if (canDraw && e.isPrimary && e.button === 0) {
            origin.current = point(e)
            e.currentTarget.setPointerCapture(e.pointerId)
            if (correcting) paint(index, selection(e))
          }
        }}
        onPointerMove={(e) => {
          if (origin.current && e.isPrimary && canDraw) paint(index, selection(e))
        }}
        onPointerCancel={() => {
          origin.current = null
          paint(index)
        }}
        onPointerUp={(e) => {
          if (!origin.current || !e.isPrimary) return
          const box = selection(e)
          origin.current = null
          if (canDraw && box.width >= 6 && box.height >= 6) void runTracking(box)
          else paint(index)
        }}
      />
      <div className="motion-timeline">
        {gaps.map((g) => (
          <span key={g.from} style={{ left: g.from * 100 / count + '%', width: (g.to - g.from + 1) * 100 / count + '%' }} />
        ))}
        <input type="range" min={0} max={count - 1} value={target ?? index}
          aria-label={label('frame')} disabled={busy || correcting}
          onChange={(e) => seek(e.target.valueAsNumber)} />
      </div>
      <div className="motion-transport">
        <button disabled={busy || correcting || (target ?? index) === 0} aria-label={label('back')}
          onClick={() => seek((target ?? index) - 1)}>−1</button>
        <button disabled={locked || correcting} onClick={playing ? pause : () => player.play()}>
          {playing ? label('pause') : label('play')}
        </button>
        <button disabled={busy || correcting || (target ?? index) === count - 1} aria-label={label('forward')}
          onClick={() => seek((target ?? index) + 1)}>+1</button>
        {trackState && <>
          <button disabled={locked || !!action || !gaps.length} onClick={() => jump(-1)}>{label('previous')}</button>
          <button disabled={locked || !!action || !gaps.length} onClick={() => jump(1)}>{label('next')} ({gaps.length})</button>
        </>}
      </div>
      <p role="status">
        {recovered !== null && !job && !action && !playing && !player.error &&
          <>{label('recovered')} {recovered} · {label('remaining')} {gaps.length}<br /></>}
        {player.error || (!trackState && error) || status}
      </p>
      <div className="motion-actions">
        {job === 'tracking' ? (
          <button onClick={() => { cancelled.current = true }}>{label('stop')}</button>
        ) : correcting ? (
          <button onClick={cancelAction}>{label('cancel')}</button>
        ) : range ? (
          <>
            <button disabled={locked || playing} onClick={() => player.play(range.from, range.to)}>
              {label('previewRange')}
            </button>
            <button disabled={locked || playing || index > range.to} onClick={() => setAction({ ...range, from: index })}>
              {label('start')} · {range.from + 1}
            </button>
            <button disabled={locked || playing || index < range.from} onClick={() => setAction({ ...range, to: index })}>
              {label('end')} · {range.to + 1}
            </button>
            <button disabled={locked || playing} className="motion-confirm" onClick={confirmAbsence}>
              {label('absent')} {spanText(range)}
            </button>
            <button onClick={cancelAction}>{label('cancel')}</button>
          </>
        ) : trackState && (
          <>
            <button className="motion-primary" disabled={locked || !selected} onClick={report}>{label('miss')}</button>
            <button disabled={locked || !selected} onClick={() => {
              pause()
              setError('')
              setChecked(false)
              setAction(gap ?? { from: index, to: index })
            }}>{label('mark')}</button>
            <button disabled={locked || playing || !history.length} onClick={undo}>
              {label('undo')} ({history.length})
            </button>
          </>
        )}
      </div>
      <div className="motion-settings">
        <select className="motion-engine" value={mode} disabled={busy || !!action} onChange={(e) => setMode(e.target.value)}>
          <option value="auto">Auto</option>
          <option value="cpu">CPU</option>
          <option value="gpu">WebGPU</option>
        </select>
        <span>{active}</span>
        <EmojiPicker value={emoji} disabled={busy || !!action} onChange={(value) => {
          setEmoji(value)
          setChecked(false)
        }} />
        <input
          type="color"
          disabled={busy || !!action}
          value={color}
          onChange={(e) => {
            setColor(e.target.value)
            setChecked(false)
          }}
        />
        <label>
          {label('margin')}{' '}
          <input
            type="range"
            min={0}
            max={48}
            value={pad}
            disabled={busy || !!action}
            onChange={(e) => {
              setPad(e.target.valueAsNumber)
              setChecked(false)
            }}
          />{' '}
          {pad}
        </label>
        <label>
          <input type="checkbox" checked={show} disabled={busy || !!action} onChange={() => setShow(!show)} />
          {label('show')}
        </label>
        {masks.length > 0 && <label>
          <input type="checkbox" checked={showOthers} disabled={busy} onChange={() => setShowOthers(!showOthers)} />
          {label('others')} ({masks.length})
        </label>}
      </div>
      {trackState && <div className="motion-footer">
        <label>
          <input type="checkbox" checked={checked} disabled={!canApply}
            onChange={(e) => setChecked(e.target.checked)} />
          {label('checked')}
        </label>
        {error && <strong role="alert">{error}</strong>}
        {gaps.length > 0 ? <span>{label('remaining')} · {gaps.length}</span>
          : playing ? <span>{label('pauseFirst')}</span>
          : canApply && !checked ? <span>{label('reviewFirst')}</span> : null}
        <button disabled={!checked || !canApply} onClick={() => void applyMask(true)}>
          {label('another')}
        </button>
        <button className="motion-save" disabled={!checked || !canApply}
          onClick={() => void applyMask()}
        >{label(job === 'saving' ? 'saving' : 'apply')}</button>
      </div>}
      </>}
    </dialog>
  )
}

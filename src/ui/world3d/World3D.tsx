// The 3D view: the same game, the same save, drawn as a floating world. The
// scene (scene.ts) only reads the game; clicks on it and on the bar below run
// the real actions. Loaded on its own (App.tsx), so the panels view never
// downloads three.js.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ITEMS, REGIONS, STAGES, type ItemId, type RegionId, type StageId } from '../../engine/content'
import { fmt, fmtCompact, fmtShort } from '../../engine/format'
import { clickDeliver, clickStage, cookAll, missingForCookAll } from '../../engine/actions'
import { chapterNumber, clickAmount, furthestPlace, getMods, stageInputs } from '../../engine/rules'
import { store, useGame } from '../../game/store'
import { HintButton } from '../HintButton'
import { floatText } from '../juice'
import { sfx } from '../sound'
import { StatusSidebar } from '../StatusSidebar'
import { TabContent } from '../TabContent'
import { visibleTabs, type TabId } from '../tabList'
import { GO_TO_EVENT, type GoTo } from '../goTo'
import { SchnitzelWorld, type CameraShot, type Pick } from './scene'

/** What the side drawer shows: one of the game's tabs, or the status sidebar. */
type Drawer = TabId | 'status'

const STOCK: ItemId[] = ['cutlet', 'breaded', 'hot']
const ORBIT_KEY = 'schnitzelverse-3d-orbit'

function loadOrbit(): boolean {
  try {
    return localStorage.getItem(ORBIT_KEY) !== 'off'
  } catch {
    return true
  }
}

export default function World3D({ onExit }: { onExit: () => void }) {
  const game = useGame()
  const s = game.state
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const worldRef = useRef<SchnitzelWorld | null>(null)
  const [failed, setFailed] = useState(() => !webglWorks())
  const [orbit, setOrbit] = useState(loadOrbit)
  const [note, setNote] = useState<string | null>(null)
  const noteTimer = useRef(0)
  /** The place the camera is touring right now. */
  const [touring, setTouring] = useState<RegionId | null>(null)
  const [drawer, setDrawer] = useState<Drawer | null>(null)
  const drawerRef = useRef<HTMLElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const tabs = visibleTabs(s)
  const effects = s.settings.effects

  const say = (text: string) => {
    setNote(text)
    window.clearTimeout(noteTimer.current)
    noteTimer.current = window.setTimeout(() => setNote(null), 2600)
  }

  /** Run what was clicked in the world: a station, the big schnitzel, or a place. */
  const actOn = (p: Pick, at: { clientX: number; clientY: number }) => {
    const e = { ...at, currentTarget: null }
    const world = worldRef.current
    if (p.kind === 'hero') {
      const ok = game.act((st) => cookAll(st))
      world?.pulse(p, ok)
      if (ok) {
        floatText(e, `+${ITEMS.hot.emoji}`)
        sfx('cook')
      } else {
        const missing = missingForCookAll(store.state)
        say(`Not enough for a whole schnitzel (missing ${missing.map((i) => ITEMS[i].emoji).join(' ')}). Restock in the 🛒 corner shop (Panels view).`)
      }
    } else if (p.kind === 'stage') {
      const ok = game.act((st) => clickStage(st, p.id))
      world?.pulse(p, ok)
      if (ok) {
        floatText(e, `+${fmt(clickAmount(p.id, getMods(store.state)))} ${ITEMS[STAGES[p.id].output].emoji}`)
        sfx(p.id)
      } else say(`${STAGES[p.id].name}: missing ${missingFor(p.id).map((i) => ITEMS[i].emoji).join(' ')}.`)
    } else if (p.kind === 'open') {
      setDrawer(p.tab)
      sfx('buy')
    } else {
      const def = REGIONS.find((r) => r.id === p.id)!
      if (!store.state.regions[p.id].unlocked) {
        // Not open yet: show where it's opened.
        world?.pulse(p, false)
        setDrawer('distribution')
        say(`🔒 ${def.emoji} ${def.name} isn’t open yet: it opens from here.`)
        return
      }
      const ok = game.act((st) => clickDeliver(st, p.id))
      world?.pulse(p, ok)
      if (ok) {
        floatText(e, `🍖 → ${def.emoji}`)
        sfx('sale')
      } else say(store.state.items.hot.lt(1) ? 'No hot schnitzel ready to carry: fry some first.' : `${def.emoji} ${def.name}: too far to carry by hand, or no orders right now.`)
    }
  }
  const actRef = useRef(actOn)
  const sayRef = useRef(say)
  useLayoutEffect(() => {
    actRef.current = actOn
    sayRef.current = say
  })

  // The scene: made once per effects level, fed the game every frame.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let world: SchnitzelWorld
    try {
      world = new SchnitzelWorld(canvas, effects)
    } catch {
      queueMicrotask(() => setFailed(true))
      return
    }
    worldRef.current = world
    world.setAutoRotate(loadOrbit())
    // A place opened: the furthest-ever gets the fly-through (and its banner), the rest a line.
    world.onNewPlace = (p) => {
      if (!p) return setTouring(null)
      const def = REGIONS.find((r) => r.id === p.id)!
      if (world.touring) setTouring(p.id)
      else sayRef.current(p.first ? `📍 New place: ${def.emoji} ${def.name}!` : `📍 ${def.emoji} ${def.name} is open again.`)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') world.skipTour()
    }
    window.addEventListener('keydown', onKey)

    const resize = () => {
      const r = canvas.getBoundingClientRect()
      world.setSize(Math.max(1, Math.floor(r.width)), Math.max(1, Math.floor(r.height)))
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    let raf = 0
    let last = -1
    const loop = (now: number) => {
      const dt = last < 0 ? 0 : (now - last) / 1000
      last = now
      world.update(dt, store.state, store.rates, chapterNumber(store.state))
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)

    // A click is a press and release without dragging (dragging turns the camera).
    let down: { x: number; y: number } | null = null
    const ndc = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect()
      return [((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1] as const
    }
    const onDown = (e: PointerEvent) => {
      // A click during a fly-through skips it.
      if (world.touring) {
        world.skipTour()
        down = null
        return
      }
      down = { x: e.clientX, y: e.clientY }
    }
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return (down = null)
      down = null
      const p = world.pick(...ndc(e))
      if (p) actRef.current(p, { clientX: e.clientX, clientY: e.clientY })
    }
    const onMove = (e: PointerEvent) => {
      if (e.buttons) return
      const p = world.pick(...ndc(e))
      world.hover(p)
      canvas.style.cursor = p ? 'pointer' : 'grab'
    }
    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerleave', () => world.hover(null))

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKey)
      world.onNewPlace = null
      ro.disconnect()
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointermove', onMove)
      world.dispose()
      worldRef.current = null
    }
  }, [effects])

  useEffect(() => () => window.clearTimeout(noteTimer.current), [])

  // The island's buildings carry the tabs' names (they change with the chapter).
  const tabNames = tabs.map((t) => `${t.id}=${t.emoji} ${t.label}`).join('|')
  useEffect(() => {
    const names: Partial<Record<TabId, string>> = {}
    for (const part of tabNames.split('|')) {
      const [id, name] = part.split('=') as [TabId, string]
      names[id] = name
    }
    worldRef.current?.setTabs(names)
  }, [tabNames, effects])

  // Links from elsewhere (Grandma's tips, the managers) open their tab in the drawer and scroll to the spot.
  useEffect(() => {
    const onGoTo = (e: Event) => {
      const { tab, anchor } = (e as CustomEvent<GoTo>).detail
      setDrawer(tab)
      if (anchor) window.setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80)
    }
    window.addEventListener(GO_TO_EVENT, onGoTo)
    return () => window.removeEventListener(GO_TO_EVENT, onGoTo)
  }, [])

  // Escape closes the drawer (a running fly-through takes Escape first).
  useEffect(() => {
    if (!drawer) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !worldRef.current?.touring) setDrawer(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawer])

  // A side drawer covers the right of the picture: slide the world left so the island stays in the middle of what's left.
  useEffect(() => {
    const el = drawerRef.current
    const root = rootRef.current
    const measure = () => {
      const w = el?.getBoundingClientRect().width ?? 0
      const full = root?.getBoundingClientRect().width ?? 1
      worldRef.current?.setShift(el && w < full * 0.8 ? w / 2 : 0)
    }
    measure()
    if (!el) return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [drawer, failed])

  const toggleOrbit = () => {
    const next = !orbit
    setOrbit(next)
    worldRef.current?.setAutoRotate(next)
    try {
      localStorage.setItem(ORBIT_KEY, next ? 'on' : 'off')
    } catch {
      // only a convenience
    }
  }
  const fly = (shot: CameraShot) => worldRef.current?.fly(shot, store.state)

  const place = REGIONS[furthestPlace(s)]
  const tourDef = touring ? REGIONS.find((r) => r.id === touring) : undefined
  const missing = missingForCookAll(s)

  if (failed) {
    return (
      <div className="world3d world3d-failed">
        <div className="panel">
          <h2>🎬 3D needs WebGL</h2>
          <p>This browser (or its settings) can’t draw 3D right now. The game carries on as normal in the panels view.</p>
          <button className="primary" onClick={onExit}>
            📋 Back to the panels
          </button>
        </div>
      </div>
    )
  }

  return (
    <div ref={rootRef} className={`world3d${touring ? ' is-touring' : ''}${drawer ? ' has-drawer' : ''}`}>
      <canvas ref={canvasRef} className="world3d-canvas" aria-label="The Schnitzelverse in 3D: drag to look around, click a station, the big schnitzel or a place." />

      <div className="w3-hud w3-top-left">
        <div className="w3-money">💰 {fmtCompact(s.money, true)}</div>
        <div className="w3-line">
          📈 {fmtCompact(game.rates.income, true)}/s · 🍖 {fmtCompact(s.run.served, true)} served
        </div>
        <div className="w3-line muted">
          📍 {place.emoji} {place.name}
        </div>
      </div>

      <nav className="w3-hud w3-dock" aria-label="Open a part of the business">
        {tabs.map((t) => (
          <button
            key={t.id}
            className={drawer === t.id ? 'active' : ''}
            aria-pressed={drawer === t.id}
            onClick={() => setDrawer(drawer === t.id ? null : t.id)}
            title={`Open ${t.label}`}
          >
            <span aria-hidden>{t.emoji}</span> {t.label}
            {t.alert && (
              <span className={`tab-alert ${t.alert === '!' ? 'warn' : ''}`} title={t.alertTitle}>
                {t.alert}
              </span>
            )}
          </button>
        ))}
        <button className={drawer === 'status' ? 'active' : ''} aria-pressed={drawer === 'status'} onClick={() => setDrawer(drawer === 'status' ? null : 'status')} title="Money, the family’s managers and Grandma’s tips">
          <span aria-hidden>📊</span> Status
        </button>
      </nav>

      <div className="w3-hud w3-top-right">
        <button className="ghost" onClick={() => fly('kitchen')} title="Back to the kitchen">
          🍳 Kitchen
        </button>
        <button className="ghost" onClick={() => fly('world')} title="Zoom out to every place you sell to">
          🔭 Whole world
        </button>
        <button className="ghost" aria-pressed={orbit} onClick={toggleOrbit} title="Slowly circle the kitchen">
          🔄 {orbit ? 'Circling' : 'Still'}
        </button>
        <button className="primary" onClick={onExit} title="Back to the normal panels: everything to buy and set up is there">
          📋 Panels
        </button>
      </div>

      {note && (
        <div className="w3-note" role="status">
          {note}
        </div>
      )}

      {tourDef && (
        <div className="w3-tour" role="status">
          <div className="w3-tour-kicker">📍 New place</div>
          <div className="w3-tour-name">
            {tourDef.emoji} {tourDef.name}
          </div>
          <p className="w3-tour-flavor">{tourDef.flavor}</p>
          <button className="ghost" onClick={() => worldRef.current?.skipTour()}>
            ⏩ Skip
          </button>
        </div>
      )}

      <div className="w3-hud w3-bar">
        <div className="w3-stock">
          {STOCK.map((id) => (
            <span key={id} className="chip" title={ITEMS[id].name}>
              {ITEMS[id].emoji} <b>{fmtCompact(s.items[id].floor(), true)}</b>
            </span>
          ))}
        </div>
        <div className="w3-actions">
          {(['pound', 'bread', 'fry'] as StageId[]).map((id) => {
            const miss = missingFor(id)
            return (
              <HintButton
                key={id}
                whyNot={miss.length ? `Missing ${miss.map((m) => `${ITEMS[m].emoji} ${ITEMS[m].name.toLowerCase()}`).join(', ')}.` : null}
                onClick={(e) => actOn({ kind: 'stage', id }, e)}
              >
                {STAGES[id].emoji} {STAGES[id].verb} ×{fmtShort(clickAmount(id, getMods(s)))}
              </HintButton>
            )
          })}
          <HintButton
            className="primary"
            title="Cook all three"
            explain="Pounds, breads and fries in one go. Clicking the big schnitzel does the same."
            whyNot={missing.length ? `Missing ${missing.map((i) => ITEMS[i].emoji).join(' ')} for a whole schnitzel.` : null}
            onClick={(e) => actOn({ kind: 'hero' }, e)}
          >
            🍳 Cook all three
          </HintButton>
        </div>
        <p className="w3-tip muted small">Drag to look around · scroll to zoom · click a station, the big schnitzel, a place, the 🛒 shop or the 🚶 depot</p>
      </div>

      {drawer && (
        <aside ref={drawerRef} className="w3-drawer" aria-label={drawerTitle(drawer, tabs)}>
          <div className="w3-drawer-head">
            <h2>{drawerTitle(drawer, tabs)}</h2>
            <button className="ghost" onClick={() => setDrawer(null)} aria-label="Close" title="Close (Esc)">
              ✕
            </button>
          </div>
          <div className="w3-drawer-body">{drawer === 'status' ? <StatusSidebar /> : <TabContent tab={drawer} />}</div>
        </aside>
      )}
    </div>
  )
}

function drawerTitle(d: Drawer, tabs: ReturnType<typeof visibleTabs>): string {
  if (d === 'status') return '📊 Status'
  const t = tabs.find((x) => x.id === d)
  return t ? `${t.emoji} ${t.label}` : ''
}

/** Can this browser draw 3D at all? */
function webglWorks(): boolean {
  try {
    const c = document.createElement('canvas')
    const gl = c.getContext('webgl2') ?? c.getContext('webgl')
    // Hand the test context straight back: browsers allow only a few at once.
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    return !!gl
  } catch {
    return false
  }
}

/** What a step is short of right now. */
function missingFor(id: StageId): ItemId[] {
  const st = store.state
  return (Object.entries(stageInputs(st, id)) as [ItemId, number][]).filter(([item, qty]) => st.items[item].lt(qty)).map(([item]) => item)
}

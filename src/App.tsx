import { lazy, Suspense, useEffect, useState } from 'react'
import { Header } from './ui/Header'
import { OfflineDialog } from './ui/OfflineDialog'
import { BadgeToasts } from './ui/BadgeToasts'
import { Moments } from './ui/Moments'
import { setEffectsLevel } from './ui/juice'
import { setSoundSettings } from './ui/sound'
import { StatusSidebar } from './ui/StatusSidebar'
import { preloadLazyParts } from './ui/lazyParts'
import { IntroDialog } from './ui/IntroDialog'
import { FinaleDialog } from './ui/FinaleDialog'
import { LemonDialog } from './ui/LemonDialog'
import { TabBar } from './ui/Tabs'
import { TabContent } from './ui/TabContent'
import { visibleTabs, type TabId } from './ui/tabList'
import { chapterNumber } from './engine/rules'
import { useGame } from './game/store'
import { setNotation } from './engine/format'
import { GO_TO_EVENT, type GoTo } from './ui/goTo'
import { getView, load3D, setView, useView } from './ui/view'

const TAB_KEY = 'schnitzelverse-tab'
const HOME: TabId = 'making'

// The 3D view brings three.js with it: fetched only when you switch to it.
const World3D = lazy(load3D)

function loadTab(): TabId {
  try {
    return (localStorage.getItem(TAB_KEY) as TabId | null) ?? HOME
  } catch {
    return HOME
  }
}

export default function App() {
  const game = useGame()
  // Number format for everything rendered below.
  setNotation(game.state.settings.notation)
  const [tab, setTab] = useState<TabId>(loadTab)
  const view = useView()
  // A remembered tab may not exist (yet, or any more) in this save: fall back to the kitchen.
  const current: TabId = visibleTabs(game.state).some((t) => t.id === tab) ? tab : HOME

  // Interface size (Settings): the whole layout is in rem, so it scales with the root font.
  const scale = game.state.settings.uiScale
  useEffect(() => {
    document.documentElement.dataset.scale = scale
  }, [scale])

  // Effects (Settings): the juice functions and CSS (sizzle, pulse) follow it.
  const effects = game.state.settings.effects
  setEffectsLevel(effects)
  // Sound (Settings and the header's mute button).
  setSoundSettings(game.state.settings)
  useEffect(() => {
    document.documentElement.dataset.effects = effects
  }, [effects])

  // Chapter skins (Settings): the page takes the colours of the chapter you're in.
  const skin = game.state.settings.chapterColours ? chapterNumber(game.state) : 1
  useEffect(() => {
    document.documentElement.dataset.chapter = String(skin)
  }, [skin])

  // The Records tab and the menu's dialogs: fetched once the game is running.
  useEffect(preloadLazyParts, [])

  // Links elsewhere (the sidebar) can open a tab and scroll to a spot on it.
  useEffect(() => {
    const onGoTo = (e: Event) => {
      // The 3D view opens the tab in its own side drawer (World3D.tsx).
      if (getView() === '3d') return
      const { tab: to, anchor } = (e as CustomEvent<GoTo>).detail
      setTab(to)
      if (anchor) {
        // Wait for the tab to render before scrolling to the spot.
        window.setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
      }
    }
    window.addEventListener(GO_TO_EVENT, onGoTo)
    return () => window.removeEventListener(GO_TO_EVENT, onGoTo)
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(TAB_KEY, current)
    } catch {
      // ignore: the tab is only a convenience
    }
  }, [current])

  return (
    <div className={view === '3d' ? 'app app-3d' : 'app'}>
      <Header view={view} onView={setView} />
      {view === '3d' && (
        <Suspense fallback={<p className="muted lazy-wait world3d-wait">🎬 Building the Schnitzelverse in 3D…</p>}>
          <World3D onExit={() => setView('panels')} />
        </Suspense>
      )}
      {view === 'panels' && (
        <div className="layout">
          <StatusSidebar />
          <div className="content">
            <TabBar active={current} onSelect={setTab} />
            <TabContent tab={current} />
          </div>
        </div>
      )}

      <BadgeToasts />
      <Moments />
      <OfflineDialog />
      <IntroDialog />
      <FinaleDialog />
      <LemonDialog />
    </div>
  )
}

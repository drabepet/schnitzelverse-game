// Two big cards at the top of the welcome (and welcome-back) page: play in the
// classic 2D panels (recommended) or in the 3D world (experimental). Either one
// starts the game; the choice is remembered, and the header's 🎬 3D / 📋 Panels
// button switches any time.
import { useEffect } from 'react'
import { preload3D, setView, useView, type View } from './view'

export function ViewChoice({ onPick, start }: { onPick: () => void; start: string }) {
  const current = useView()
  // Fetch the 3D view while the page is being read, so picking it opens at once.
  useEffect(preload3D, [])
  const pick = (v: View) => {
    setView(v)
    onPick()
  }
  return (
    <div className="view-choice" role="group" aria-label="How do you want to play?">
      <button className={`view-card view-card-panels ${current === 'panels' ? 'last' : ''}`} onClick={() => pick('panels')}>
        <span className="view-card-art" aria-hidden>
          <span className="vc-panel" />
          <span className="vc-panel" />
          <span className="vc-panel" />
        </span>
        <span className="view-card-tag recommended">Recommended</span>
        <b>📋 {start} in 2D</b>
        <span>The classic panels: every number and every button at a glance. The whole game, tried and tested.</span>
        {current === 'panels' && <span className="view-card-last">Last time</span>}
      </button>
      <button className={`view-card view-card-3d ${current === '3d' ? 'last' : ''}`} onClick={() => pick('3d')}>
        <span className="view-card-art" aria-hidden>
          <span className="vc-island" />
          <span className="vc-schnitzel">🍖</span>
        </span>
        <span className="view-card-tag experimental">🧪 Experimental</span>
        <b>🎬 {start} in 3D</b>
        <span>Your kitchen, family and every place you sell to, live. New and still being worked on: it needs a good graphics card, and the panels slide in when you need them.</span>
        {current === '3d' && <span className="view-card-last">Last time</span>}
      </button>
    </div>
  )
}

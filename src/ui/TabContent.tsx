// What each tab shows. The panels view lays it out under the tab bar; the 3D
// view slides the same thing in from the side, so both play exactly the same game.
import { Suspense } from 'react'
import { SupplyPanel } from './SupplyPanel'
import { KitchenPage } from './KitchenPage'
import { DistributionPanel } from './DistributionPanel'
import { StaffPanel } from './StaffPanel'
import { UpgradesPanel } from './UpgradesPanel'
import { FranchisePanel } from './FranchisePanel'
import { FarmPanel } from './FarmPanel'
import { FleetPanel } from './FleetPanel'
import { RecordsTab } from './lazyParts'
import { chapter2Unlocked } from '../engine/rules'
import { useGame } from '../game/store'
import type { TabId } from './tabList'

export function TabContent({ tab }: { tab: TabId }) {
  const game = useGame()
  const farm = chapter2Unlocked(game.state)
  switch (tab) {
    case 'prep':
      return farm ? (
        <FarmPanel />
      ) : (
        <div className="tab-grid">
          <SupplyPanel />
          <UpgradesPanel pillar="prep" />
        </div>
      )
    case 'making':
      return <KitchenPage />
    case 'distribution':
      return (
        <div className="tab-grid">
          <DistributionPanel />
          <div className="stack">
            <StaffPanel />
            <FleetPanel />
            <UpgradesPanel pillar="distribution" />
          </div>
        </div>
      )
    case 'franchise':
      return (
        <div className="stack">
          <FranchisePanel />
        </div>
      )
    case 'records':
      return (
        <Suspense fallback={<p className="muted lazy-wait">Opening the records…</p>}>
          <RecordsTab />
        </Suspense>
      )
  }
}

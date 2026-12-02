// Which view the game is shown in: the classic panels or the 3D world. Kept in
// this browser only (like the open tab); the save doesn't know about it.
import { useSyncExternalStore } from 'react'

export type View = 'panels' | '3d'

const KEY = 'schnitzelverse-view'
const listeners = new Set<() => void>()

function load(): View {
  try {
    return localStorage.getItem(KEY) === '3d' ? '3d' : 'panels'
  } catch {
    return 'panels'
  }
}

let view: View = load()

export function getView(): View {
  return view
}

export function setView(next: View): void {
  if (next === view) return
  view = next
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // only a convenience
  }
  for (const l of listeners) l()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useView(): View {
  return useSyncExternalStore(subscribe, getView)
}

/** The 3D view (and three.js with it), fetched on its own. Calling it early makes switching instant. */
export const load3D = () => import('./world3d/World3D')
export function preload3D(): void {
  void load3D().catch(() => {})
}

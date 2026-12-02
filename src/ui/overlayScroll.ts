// While a pop-up (welcome back, the welcome page, settings, saves…) is open, the
// mouse wheel scrolls the pop-up wherever the pointer is: over its dimmed
// background too, not the page behind it (or the 3D camera). A wheel over
// something inside the pop-up that can scroll itself keeps working as usual.

/** Does `el` (or anything between it and `stop`) scroll by itself in this direction? */
function scrollsNatively(el: Element | null, stop: Element, dy: number): boolean {
  for (let n = el; n && n !== stop.parentElement; n = n.parentElement) {
    if (!(n instanceof HTMLElement)) continue
    const oy = getComputedStyle(n).overflowY
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) {
      if (dy > 0 ? n.scrollTop + n.clientHeight < n.scrollHeight - 1 : n.scrollTop > 0) return true
    }
  }
  return false
}

/** What scrolls in this pop-up: the overlay itself (the welcome page) or the dialog in it. */
function scrollerOf(overlay: HTMLElement): HTMLElement | null {
  const candidates = [overlay, ...overlay.querySelectorAll<HTMLElement>('.dialog')]
  return candidates.find((c) => c.scrollHeight > c.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(c).overflowY)) ?? null
}

function onWheel(e: WheelEvent): void {
  const overlays = document.querySelectorAll<HTMLElement>('.overlay')
  if (!overlays.length || e.ctrlKey) return // ctrl + wheel is the browser's zoom
  const top = overlays[overlays.length - 1]
  const target = e.target instanceof Element ? e.target : null
  // Inside the pop-up, over something that can still scroll this way: leave it to the browser.
  if (target && top.contains(target) && scrollsNatively(target, top, e.deltaY)) return
  // Anywhere else: nothing behind the pop-up moves (not the page, not the 3D world)…
  e.preventDefault()
  e.stopPropagation()
  // …and the pop-up scrolls instead.
  const scroller = scrollerOf(top)
  if (!scroller) return
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroller.clientHeight : 1
  scroller.scrollTop += e.deltaY * unit
}

/** Called once at start-up (main.tsx). */
export function initOverlayScroll(): void {
  // Capture, on the window: before the 3D view's camera controls see the wheel.
  window.addEventListener('wheel', onWheel, { passive: false, capture: true })
}

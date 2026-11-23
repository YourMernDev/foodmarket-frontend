import { useEffect, useRef } from 'react'

// Closes a popup (dropdown menu, popover) when the user presses or taps outside
// `containerRef`, or hits Escape.
//
// Deliberately NOT done with a full-screen invisible overlay behind the popup:
// this app's shell is `height: 100vh; overflow: hidden` and the page scrolls in an
// inner container, and Chrome sends wheel scrolling over a `position: fixed`
// layer to the window — so an open overlay would freeze scrolling of the page.
export function useDismiss(containerRef, active, onDismiss) {
  const latest = useRef(onDismiss)
  latest.current = onDismiss

  useEffect(() => {
    if (!active) return undefined
    const dismissIfOutside = e => {
      if (containerRef.current && !containerRef.current.contains(e.target)) latest.current()
    }
    const dismissOnEscape = e => { if (e.key === 'Escape') latest.current() }
    document.addEventListener('mousedown', dismissIfOutside)
    document.addEventListener('touchstart', dismissIfOutside)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('mousedown', dismissIfOutside)
      document.removeEventListener('touchstart', dismissIfOutside)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [containerRef, active])
}

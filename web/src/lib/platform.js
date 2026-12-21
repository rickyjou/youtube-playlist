export function isIOS(nav = navigator) {
  // iPadOS reports itself as a Mac, so tell it apart by its touchscreen.
  return /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)
}

// iPhone and iPod only: iPad gets the desktop layout, which fits its screen.
export function isIPhone(nav = navigator) {
  return /iPhone|iPod/.test(nav.userAgent)
}

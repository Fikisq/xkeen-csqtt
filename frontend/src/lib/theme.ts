import type { ThemeMode } from './types'

export const THEME_STORAGE_KEY = 'theme'
export const FONT_STORAGE_KEY = 'font'
export const THEME_MEDIA_QUERY = '(prefers-color-scheme: dark)'

export type FontId = 'golos-text' | 'manrope' | 'onest' | 'ibm-plex-sans' | 'inter' | 'source-sans-3'

export const FONT_OPTIONS: Array<{ id: FontId; label: string }> = [
  { id: 'golos-text', label: 'Golos Text' },
  { id: 'manrope', label: 'Manrope' },
  { id: 'onest', label: 'Onest' },
  { id: 'ibm-plex-sans', label: 'IBM Plex Sans' },
  { id: 'inter', label: 'Inter' },
  { id: 'source-sans-3', label: 'Source Sans 3' },
]

export type PaletteId = 'dark' | 'oled'

export const THEME_OPTIONS: Array<{ id: PaletteId; label: string }> = [
  { id: 'dark', label: 'Тёмная' },
  { id: 'oled', label: 'OLED' },
]

function normalizeTheme(theme: string | null | undefined): PaletteId {
  if (theme === 'oled') return 'oled'
  return 'dark'
}

export function getStoredTheme(): ThemeMode {
  return normalizeTheme(window.localStorage.getItem(THEME_STORAGE_KEY))
}

export function applyTheme(theme: ThemeMode) {
  const resolved = normalizeTheme(theme)
  document.documentElement.dataset.palette = resolved
  document.documentElement.classList.add('dark')
  window.localStorage.setItem(THEME_STORAGE_KEY, resolved)
  window.dispatchEvent(new CustomEvent('xkeen-mockup-theme', { detail: resolved }))
}

export function getStoredFont(): FontId {
  const stored = window.localStorage.getItem(FONT_STORAGE_KEY)
  return FONT_OPTIONS.some((item) => item.id === stored) ? (stored as FontId) : 'golos-text'
}

export function applyFont(font: FontId) {
  const resolved = FONT_OPTIONS.some((item) => item.id === font) ? font : 'golos-text'
  document.documentElement.dataset.font = resolved
  window.localStorage.setItem(FONT_STORAGE_KEY, resolved)
  window.dispatchEvent(new CustomEvent('xkeen-mockup-font', { detail: resolved }))
}

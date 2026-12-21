import { Button } from '@/components/ui/button'
import { Empty, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  IconAdjustmentsHorizontal,
  IconChevronDown,
  IconDownload,
  IconFile,
  IconFilter,
  IconList,
  IconMaximize,
  IconMinimize,
  IconPlayerPause,
  IconPlayerPlay,
  IconTable,
  IconTrash,
  IconX,
} from '@tabler/icons-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useSettings } from '../../lib/store'
import { cn } from '../../lib/utils'
import type { WsMessage } from '../../lib/websocket'
import { useWebSocket } from '../../lib/websocket'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '../ui/input-group'

const WATCH_LOG = 'russia-vpn-watch.log'
const LOG_FILES = ['access.log', 'error.log', 'mihomo.log', 'csqtt.log', 'wdtt-plus.log', 'nfqws2.log']
const MAX_LINES = 500
const STORAGE_KEY = 'xkeen-mockup-log-state-v1'

type LogLevel = 'ALL' | 'ERROR' | 'WARN' | 'INFO' | 'DEBUG'
type ViewMode = 'raw' | 'table'

interface ParsedLogRow {
  raw: string
  time: string
  level: 'ERROR' | 'WARN' | 'INFO' | 'DEBUG' | ''
  ip: string
  outbound: string
  message: string
}

function loadSavedLogState() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as Partial<{
      file: string
      filter: string
      level: LogLevel
      ip: string
      outbound: string
      view: ViewMode
      autoScroll: boolean
    }>
  } catch {
    return null
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function highlightHtml(escaped: string, term: string): string {
  const clean = term.trim()
  if (!clean) return escaped
  const escapedTerm = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return escaped.replace(
    new RegExp(`(?![^<]*>)(${escapedTerm})`, 'gi'),
    '<mark class="bg-amber-400/35 text-foreground rounded px-0.5">$1</mark>',
  )
}

function parseLogLine(raw: string): ParsedLogRow {
  const clean = raw.replace(/<[^>]+>/g, '').trim()
  const timeMatch = clean.match(/^(\d{4}[/-]\d{2}[/-]\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?)/)
  const time = timeMatch ? timeMatch[1] : ''
  const rest = timeMatch ? clean.slice(timeMatch[0].length).trim() : clean

  let level: ParsedLogRow['level'] = ''
  if (/\[?(ERROR|FATAL)\]?/i.test(rest) || /\brejected\b/i.test(rest)) level = 'ERROR'
  else if (/\[?(WARN|WARNING)\]?/i.test(rest)) level = 'WARN'
  else if (/\[?INFO\]?/i.test(rest) || /\baccepted\b/i.test(rest)) level = 'INFO'
  else if (/\[?DEBUG\]?/i.test(rest)) level = 'DEBUG'

  const ipMatch = rest.match(/\b((?:10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3})\b/)
  const ip = ipMatch ? ipMatch[1] : ''

  const outMatch = rest.match(/->\s*([^\]]+)\]|outbound[=:\s]+([a-zA-Z0-9._-]+)/i)
  const outbound = outMatch ? (outMatch[1] || outMatch[2] || '').trim() : ''

  const message = rest
    .replace(/^\[?(ERROR|FATAL|WARN|WARNING|INFO|DEBUG)\]?\s*/i, '')
    .trim()

  return { raw: clean, time, level, ip, outbound, message }
}

function decorateLogText(raw: string, highlight: string): string {
  let html = escapeHtml(raw)
  html = html
    .replace(/^(\d{4}[/-]\d{2}[/-]\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?)/, '<span class="text-muted-foreground">$1</span>')
    .replace(/\[?(ERROR|FATAL)\]?/gi, (m) => `<span class="log-badge log-badge-error">${m.replace(/[\[\]]/g, '').toUpperCase()}</span>`)
    .replace(/\[?(WARN|WARNING)\]?/gi, (m) => `<span class="log-badge log-badge-warn">${m.replace(/[\[\]]/g, '').toUpperCase()}</span>`)
    .replace(/\[?INFO\]?/gi, () => `<span class="log-badge log-badge-info">INFO</span>`)
    .replace(/\[?DEBUG\]?/gi, () => `<span class="log-badge log-badge-debug">DEBUG</span>`)
    .replace(/\b(accepted)\b/g, '<span class="text-emerald-400 font-medium">$1</span>')
    .replace(/\b(rejected)\b/g, '<span class="text-red-400 font-medium">$1</span>')
    .replace(/(->\s*block)\]/g, '<span class="text-red-400 font-medium">$1</span>]')
    .replace(/(->\s*direct)\]/g, '<span class="text-sky-400 font-medium">$1</span>]')
  return highlightHtml(html, highlight)
}

export function LogPanel({
  inDialog = false,
  fullHeight = false,
  initialFile = 'access.log',
  active = true,
}: {
  inDialog?: boolean
  fullHeight?: boolean
  initialFile?: string
  active?: boolean
} = {}) {
  const timezone = useSettings((s) => s.timezone)
  const saved = useMemo(() => loadSavedLogState(), [])

  const [filter, setFilter] = useState(saved?.filter ?? '')
  const [levelFilter, setLevelFilter] = useState<LogLevel>(saved?.level ?? 'ALL')
  const [ipFilter, setIpFilter] = useState(saved?.ip ?? '')
  const [outboundFilter, setOutboundFilter] = useState(saved?.outbound ?? '')
  const [showFilters, setShowFilters] = useState(false)
  const [viewMode, setViewMode] = useState<ViewMode>(saved?.view ?? 'raw')
  const [isPaused, setIsPaused] = useState(false)
  const [pausedCount, setPausedCount] = useState(0)
  const [autoScroll, setAutoScroll] = useState(saved?.autoScroll ?? true)
  const [currentFile, setCurrentFile] = useState(saved?.file || initialFile)
  const [availableFiles, setAvailableFiles] = useState([...new Set([saved?.file || initialFile, initialFile, 'access.log', 'error.log'])])
  const [rawLines, setRawLines] = useState<string[]>([])
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [showScrollBtn, setShowScrollBtn] = useState(false)
  const [isAnimating, setIsAnimating] = useState(false)

  const logRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const isFullscreenRef = useRef(false)
  const isAnimatingRef = useRef(false)
  const isPausedRef = useRef(false)
  const pausedBufferRef = useRef<string[]>([])
  const autoScrollRef = useRef(autoScroll)
  const filterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrollTickingRef = useRef(false)

  useEffect(() => {
    isPausedRef.current = isPaused
  }, [isPaused])

  useEffect(() => {
    autoScrollRef.current = autoScroll
  }, [autoScroll])

  useEffect(() => {
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          file: currentFile,
          filter,
          level: levelFilter,
          ip: ipFilter,
          outbound: outboundFilter,
          view: viewMode,
          autoScroll,
        }),
      )
    } catch { /* ignore */ }
  }, [currentFile, filter, levelFilter, ipFilter, outboundFilter, viewMode, autoScroll])

  useEffect(() => {
    return () => {
      if (filterTimerRef.current) clearTimeout(filterTimerRef.current)
      if (isFullscreenRef.current) document.body.style.overflow = ''
    }
  }, [])

  const scrollToBottom = useCallback(() => {
    const el = logRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])

  const handleMessage = useCallback((data: WsMessage) => {
    if (data.files) setAvailableFiles(LOG_FILES.filter((file) => data.files!.includes(file)))
    if (data.type === 'files') return
    if (data.error) {
      setRawLines([`[ERROR] ${data.error}`])
      return
    }
    if (data.type === 'initial' || data.type === 'filtered') {
      const incoming = (data.lines || []).filter((l) => l.trim())
      setRawLines(incoming.length > MAX_LINES ? incoming.slice(incoming.length - MAX_LINES) : incoming)
      pausedBufferRef.current = []
      setPausedCount(0)
      return
    }
    if (data.type === 'clear') {
      setRawLines([])
      pausedBufferRef.current = []
      setPausedCount(0)
      return
    }
    if (data.type === 'append' && data.content) {
      const incoming = data.content.split('\n').filter((l) => l.trim())
      if (!incoming.length) return
      if (isPausedRef.current) {
        pausedBufferRef.current = [...pausedBufferRef.current, ...incoming].slice(-MAX_LINES)
        setPausedCount(pausedBufferRef.current.length)
        return
      }
      setRawLines((prev) => {
        const merged = [...prev, ...incoming]
        return merged.length > MAX_LINES ? merged.slice(merged.length - MAX_LINES) : merged
      })
    }
  }, [])

  const ws = useWebSocket(handleMessage, currentFile)

  useEffect(() => {
    if (active) ws.reload(filter)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timezone])

  const parsedRows = useMemo(() => rawLines.map(parseLogLine), [rawLines])

  const knownIps = useMemo(
    () => Array.from(new Set(parsedRows.map((r) => r.ip).filter(Boolean))).sort(),
    [parsedRows],
  )
  const knownOutbounds = useMemo(
    () => Array.from(new Set(parsedRows.map((r) => r.outbound).filter(Boolean))).sort(),
    [parsedRows],
  )

  const filteredRows = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const ipQ = ipFilter.trim().toLowerCase()
    const outQ = outboundFilter.trim().toLowerCase()
    return parsedRows.filter((row) => {
      if (levelFilter !== 'ALL' && row.level !== levelFilter) return false
      if (ipQ && !row.ip.toLowerCase().includes(ipQ) && !row.raw.toLowerCase().includes(ipQ)) return false
      if (outQ && !row.outbound.toLowerCase().includes(outQ) && !row.raw.toLowerCase().includes(outQ)) return false
      if (q && !row.raw.toLowerCase().includes(q)) return false
      return true
    })
  }, [parsedRows, filter, levelFilter, ipFilter, outboundFilter])

  const activeExtraFiltersCount =
    (levelFilter !== 'ALL' ? 1 : 0) + (ipFilter.trim() ? 1 : 0) + (outboundFilter.trim() ? 1 : 0)

  useEffect(() => {
    if (autoScrollRef.current && !isPaused) {
      requestAnimationFrame(scrollToBottom)
    }
  }, [filteredRows, viewMode, isPaused, scrollToBottom])

  function togglePause() {
    if (isPaused) {
      const buffered = pausedBufferRef.current
      pausedBufferRef.current = []
      setPausedCount(0)
      setIsPaused(false)
      if (buffered.length > 0) {
        setRawLines((prev) => {
          const merged = [...prev, ...buffered]
          return merged.length > MAX_LINES ? merged.slice(merged.length - MAX_LINES) : merged
        })
      }
    } else {
      setIsPaused(true)
    }
  }

  function switchFile(filename: string) {
    if (filename === currentFile) return
    setCurrentFile(filename)
    setRawLines([])
    pausedBufferRef.current = []
    setPausedCount(0)
    ws.switchFile(filename)
  }

  function handleFilterChange(value: string) {
    setFilter(value)
    if (filterTimerRef.current) clearTimeout(filterTimerRef.current)
    filterTimerRef.current = setTimeout(() => ws.applyFilter(value), 120)
  }

  function resetExtraFilters() {
    setLevelFilter('ALL')
    setIpFilter('')
    setOutboundFilter('')
  }

  const downloadLog = () => {
    const content = filteredRows.map((r) => r.raw).join('\n')
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = currentFile || 'xkeen.log'
    a.click()
    URL.revokeObjectURL(url)
  }

  const checkScrollPosition = useCallback(() => {
    const el = logRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.clientHeight <= el.scrollTop + 40
    setShowScrollBtn(!atBottom)
  }, [])

  function handleScroll() {
    if (isAnimating || scrollTickingRef.current) return
    scrollTickingRef.current = true
    requestAnimationFrame(() => {
      checkScrollPosition()
      scrollTickingRef.current = false
    })
  }

  function handleScrollToBottom() {
    setAutoScroll(true)
    setShowScrollBtn(false)
    scrollToBottom()
  }

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current
    if (!el) {
      setIsFullscreen((v) => {
        const next = !v
        isFullscreenRef.current = next
        document.body.style.overflow = next ? 'hidden' : ''
        return next
      })
      return
    }

    const first = el.getBoundingClientRect()
    const nextFullscreen = !isFullscreenRef.current
    isFullscreenRef.current = nextFullscreen

    if (nextFullscreen) document.body.style.overflow = 'hidden'

    const backdrop = backdropRef.current
    if (backdrop) {
      if (!isAnimatingRef.current) {
        backdrop.style.transition = 'none'
        backdrop.style.opacity = nextFullscreen ? '0' : '1'
      }
      requestAnimationFrame(() => {
        backdrop.style.transition = 'opacity 0.2s'
        backdrop.style.opacity = nextFullscreen ? '1' : '0'
      })
    }

    el.style.transition = 'none'

    flushSync(() => {
      setIsFullscreen(nextFullscreen)
      setIsAnimating(true)
    })

    isAnimatingRef.current = true
    el.style.willChange = 'transform, border-radius'
    el.style.transform = ''
    const last = el.getBoundingClientRect()

    const dx = first.left - last.left
    const dy = first.top - last.top
    const scaleX = first.width / last.width
    const scaleY = first.height / last.height

    el.style.transform = `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})`
    el.style.transformOrigin = 'top left'
    void el.offsetHeight

    el.style.transition = 'transform 0.35s cubic-bezier(0.16, 1, 0.3, 1)'
    el.style.transform = ''

    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.target !== el || e.propertyName !== 'transform') return
      el.removeEventListener('transitionend', onTransitionEnd)
      if (!isFullscreenRef.current) document.body.style.overflow = ''
      el.style.transition = ''
      el.style.transformOrigin = ''
      el.style.willChange = ''
      isAnimatingRef.current = false
      setIsAnimating(false)
      checkScrollPosition()
    }

    if ((el as any)._onTransitionEnd) {
      el.removeEventListener('transitionend', (el as any)._onTransitionEnd)
    }
    ;(el as any)._onTransitionEnd = onTransitionEnd
    el.addEventListener('transitionend', onTransitionEnd)
  }, [checkScrollPosition])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.code === 'Escape' && isFullscreenRef.current) {
        toggleFullscreen()
        return
      }
      if (!(e.ctrlKey || e.metaKey) || e.code !== 'KeyA') return
      const el = logRef.current
      if (el && (el.contains(document.activeElement) || document.activeElement === el)) {
        e.preventDefault()
        window.getSelection()?.selectAllChildren(el)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [toggleFullscreen])

  return (
    <TooltipProvider delayDuration={400}>
      <div className={cn('relative w-full', inDialog ? 'h-[80dvh]' : fullHeight ? 'h-[calc(100dvh-28px)]' : 'h-70 pb-3 md:shrink-0')}>
        <div
          ref={backdropRef}
          className="fixed inset-0 z-40 bg-black/50 opacity-0"
          style={{ display: isFullscreen || isAnimating ? 'block' : 'none' }}
          onClick={toggleFullscreen}
        />

        <div
          ref={containerRef}
          className={cn(
            'border-border bg-card flex flex-col overflow-hidden rounded-xl border',
            isFullscreen ? 'fixed inset-x-3 bottom-3 z-50 shadow-2xl sm:inset-x-4 sm:mx-auto sm:max-w-400' : 'absolute inset-0 z-10 w-full',
          )}
          style={{ height: isFullscreen ? 'calc(100dvh - 1.25rem)' : '100%' }}
        >
          {/* Main toolbar */}
          <div className={cn('flex shrink-0 flex-wrap items-center justify-between gap-2 px-3.5 pt-3', inDialog && 'pr-16')}>
            {!fullHeight && <h2 className="text-lg font-semibold select-none">Журнал</h2>}
            <div className={cn('flex flex-wrap items-center gap-1.5', fullHeight && 'w-full justify-between')}>
              <div className="flex min-w-0 flex-1 max-sm:basis-full flex-wrap items-center gap-1.5 sm:flex-none">
                <div className="relative flex min-w-40 max-sm:basis-full flex-1 items-center sm:w-56 sm:flex-none">
                  <InputGroup className="w-full">
                    <InputGroupInput
                      placeholder="Поиск по журналу…"
                      className="right-2"
                      value={filter}
                      onChange={(e) => handleFilterChange(e.target.value)}
                    />
                    <InputGroupAddon>
                      <IconFilter />
                    </InputGroupAddon>
                    <InputGroupAddon align="inline-end">
                      {filter && (
                        <InputGroupButton
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Очистить поиск"
                          onClick={() => {
                            if (filterTimerRef.current) clearTimeout(filterTimerRef.current)
                            setFilter('')
                            ws.applyFilter('')
                          }}
                          className="text-muted-foreground hover:text-destructive hover:bg-transparent!"
                        >
                          <IconX className="size-3.25" />
                        </InputGroupButton>
                      )}
                    </InputGroupAddon>
                  </InputGroup>
                </div>

                <Select value={currentFile} onValueChange={switchFile}>
                  <SelectTrigger popper className="w-40 max-sm:min-w-32 sm:w-44" aria-label="Файл журнала">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      {availableFiles.map((f) => (
                        <SelectItem key={f} value={f} className="text-sm">
                          {f}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>

                <Button
                  variant={showFilters || activeExtraFiltersCount > 0 ? 'secondary' : 'outline'}
                  size="sm"
                  onClick={() => setShowFilters((v) => !v)}
                  aria-expanded={showFilters}
                >
                  <IconAdjustmentsHorizontal size={15} />
                  <span>Фильтры</span>
                  {activeExtraFiltersCount > 0 && (
                    <span className="bg-primary text-primary-foreground ml-0.5 inline-flex size-4.5 items-center justify-center rounded-full text-[11px] font-semibold">
                      {activeExtraFiltersCount}
                    </span>
                  )}
                </Button>
              </div>

              <div className="ml-auto flex flex-wrap items-center gap-1.5 sm:ml-0">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant={isPaused ? 'secondary' : 'outline'}
                        size="sm"
                        onClick={togglePause}
                        aria-label={isPaused ? 'Возобновить обновление журнала' : 'Поставить журнал на паузу'}
                      >
                        {isPaused ? <IconPlayerPlay size={15} /> : <IconPlayerPause size={15} />}
                        <span className="hidden sm:inline">{isPaused ? 'Возобновить' : 'Пауза'}</span>
                        {isPaused && pausedCount > 0 && (
                          <span className="text-amber-400 font-mono text-xs">+{pausedCount}</span>
                        )}
                      </Button>
                    }
                  />
                  <TooltipContent>{isPaused ? 'Возобновить автообновление' : 'Приостановить автообновление'}</TooltipContent>
                </Tooltip>

                <div className="border-border bg-input-background inline-flex items-center rounded-lg border p-0.5" role="group" aria-label="Представление журнала">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          onClick={() => setViewMode('raw')}
                          aria-label="Исходный журнал"
                          aria-pressed={viewMode === 'raw'}
                          className={cn(
                            'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors',
                            viewMode === 'raw' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <IconList size={15} />
                        </button>
                      }
                    />
                    <TooltipContent>Исходный журнал</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          onClick={() => setViewMode('table')}
                          aria-label="Структурированная таблица"
                          aria-pressed={viewMode === 'table'}
                          className={cn(
                            'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors',
                            viewMode === 'table' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <IconTable size={15} />
                        </button>
                      }
                    />
                    <TooltipContent>Структурированная таблица</TooltipContent>
                  </Tooltip>
                </div>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button variant="outline" size="icon-sm" onClick={downloadLog} aria-label="Скачать журнал">
                        <IconDownload size={15} />
                      </Button>
                    }
                  />
                  <TooltipContent>Скачать {currentFile}</TooltipContent>
                </Tooltip>

                {currentFile !== WATCH_LOG && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="outline"
                          size="icon-sm"
                          className="hover:text-destructive"
                          aria-label="Очистить журнал"
                          onClick={() => ws.clearLog()}
                        >
                          <IconTrash size={15} />
                        </Button>
                      }
                    />
                    <TooltipContent>Очистить лог</TooltipContent>
                  </Tooltip>
                )}

                {!inDialog && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="outline"
                          size="icon-sm"
                          aria-label={isFullscreen ? 'Выйти из полноэкранного режима' : 'Развернуть журнал на весь экран'}
                          onClick={toggleFullscreen}
                        >
                          {isFullscreen ? <IconMinimize size={15} /> : <IconMaximize size={15} />}
                        </Button>
                      }
                    />
                    <TooltipContent>{isFullscreen ? 'Свернуть' : 'Развернуть'}</TooltipContent>
                  </Tooltip>
                )}
              </div>
            </div>
          </div>

          {/* Collapsible extra filters */}
          {showFilters && (
            <div className="border-border/60 mx-3.5 mt-2.5 flex flex-wrap items-center gap-2.5 rounded-lg border bg-input-background/50 px-3 py-2 text-xs">
              <label className="flex items-center gap-1.5">
                <span className="text-muted-foreground">Уровень:</span>
                <select
                  aria-label="Фильтр по уровню события"
                  value={levelFilter}
                  onChange={(e) => setLevelFilter(e.target.value as LogLevel)}
                  className="bg-card border-border h-8 rounded-md border px-2 text-xs"
                >
                  <option value="ALL">Все</option>
                  <option value="ERROR">ERROR</option>
                  <option value="WARN">WARN</option>
                  <option value="INFO">INFO</option>
                  <option value="DEBUG">DEBUG</option>
                </select>
              </label>

              <label className="flex items-center gap-1.5">
                <span className="text-muted-foreground">IP:</span>
                <input
                  list="log-filter-ips"
                  aria-label="Фильтр по IP устройства"
                  value={ipFilter}
                  onChange={(e) => setIpFilter(e.target.value)}
                  placeholder="Любой IP"
                  className="bg-card border-border h-8 w-32 rounded-md border px-2 font-mono text-xs"
                />
                <datalist id="log-filter-ips">
                  {knownIps.map((ip) => (
                    <option key={ip} value={ip} />
                  ))}
                </datalist>
              </label>

              <label className="flex items-center gap-1.5">
                <span className="text-muted-foreground">Исходящий:</span>
                <input
                  list="log-filter-outbounds"
                  aria-label="Фильтр по исходящему подключению"
                  value={outboundFilter}
                  onChange={(e) => setOutboundFilter(e.target.value)}
                  placeholder="Любой"
                  className="bg-card border-border h-8 w-32 rounded-md border px-2 font-mono text-xs"
                />
                <datalist id="log-filter-outbounds">
                  {knownOutbounds.map((out) => (
                    <option key={out} value={out} />
                  ))}
                </datalist>
              </label>

              <label className="ml-auto flex items-center gap-2">
                <Switch
                  checked={autoScroll}
                  onCheckedChange={setAutoScroll}
                  aria-label="Автопрокрутка к новым событиям"
                />
                <span className="text-muted-foreground">Автопрокрутка</span>
              </label>

              {activeExtraFiltersCount > 0 && (
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={resetExtraFilters}>
                  Сбросить
                </Button>
              )}
            </div>
          )}

          {currentFile === 'nfqws2.log' && (
            <p className="text-muted-foreground px-4 pt-2 text-xs">
              Запуск, остановка и ошибки запуска nfqws2. Трафик сайтов не записывается; просмотр видео не добавляет записей.
            </p>
          )}

          {/* Log body */}
          <div className="relative min-h-0 flex-1">
            <div className="bg-input-background/60 absolute inset-3 overflow-hidden rounded-lg">
              {filteredRows.length === 0 ? (
                <Empty className="h-full gap-0">
                  <EmptyMedia variant="icon" className="size-8.5">
                    <IconFile className="text-muted-foreground size-5" />
                  </EmptyMedia>
                  <EmptyTitle className="text-muted-foreground font-mono text-[13px] tracking-normal">
                    {rawLines.length === 0 ? 'Журнал пуст' : 'По заданным фильтрам записей нет'}
                  </EmptyTitle>
                </Empty>
              ) : (
                <div
                  ref={logRef}
                  tabIndex={0}
                  className={cn(
                    'text-foreground scrollbar-width:thin h-full overflow-y-auto px-3 py-1.5 font-mono text-[13px] leading-[1.6] wrap-anywhere contain-content',
                    isAnimating && 'pointer-events-none',
                  )}
                  onScroll={handleScroll}
                >
                  {viewMode === 'raw' ? (
                    filteredRows.map((row, idx) => (
                      <div
                        key={idx}
                        className="log-line max-sm:border-border/30 max-sm:border-b max-sm:py-1.5"
                        dangerouslySetInnerHTML={{ __html: decorateLogText(row.raw, filter) }}
                      />
                    ))
                  ) : (
                    <table className="w-full border-collapse text-left text-xs max-sm:table-fixed">
                      <thead className="bg-card/95 sticky top-0 z-10 border-b border-border/70 text-muted-foreground">
                        <tr>
                          <th className="py-1.5 pr-3 font-medium whitespace-nowrap max-sm:w-[9ch]">Время</th>
                          <th className="py-1.5 pr-3 font-medium whitespace-nowrap max-sm:w-[8ch]">Уровень</th>
                          <th className="py-1.5 pr-3 font-medium whitespace-nowrap max-sm:hidden">IP</th>
                          <th className="py-1.5 pr-3 font-medium whitespace-nowrap max-md:hidden">Исходящий</th>
                          <th className="py-1.5 font-medium">Сообщение</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/35">
                        {filteredRows.map((row, idx) => (
                          <tr key={idx} className="align-top hover:bg-muted/30">
                            <td className="text-muted-foreground py-1.5 pr-3 whitespace-nowrap"><span className="max-sm:hidden">{row.time || '—'}</span><span className="sm:hidden" title={row.time}>{row.time?.split(' ').pop() || '—'}</span></td>
                            <td className="py-1.5 pr-3 whitespace-nowrap">
                              {row.level ? (
                                <span
                                  className={cn(
                                    'log-badge',
                                    row.level === 'ERROR'
                                      ? 'log-badge-error'
                                      : row.level === 'WARN'
                                        ? 'log-badge-warn'
                                        : row.level === 'INFO'
                                          ? 'log-badge-info'
                                          : 'log-badge-debug',
                                  )}
                                >
                                  {row.level}
                                </span>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="text-muted-foreground py-1.5 pr-3 whitespace-nowrap max-sm:hidden">{row.ip || '—'}</td>
                            <td className="text-sky-400 py-1.5 pr-3 whitespace-nowrap max-md:hidden">{row.outbound || '—'}</td>
                            <td
                              className="py-1.5 break-words max-sm:[overflow-wrap:anywhere] text-foreground/95"
                              dangerouslySetInnerHTML={{ __html: highlightHtml(escapeHtml(row.message || row.raw), filter) }}
                            />
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>

            {showScrollBtn && !isAnimating && (
              <Button
                variant="outline"
                size="sm"
                aria-label="Перейти к последним событиям"
                className="bg-background/90 absolute right-6 bottom-6 z-10 shadow-lg backdrop-blur!"
                onClick={handleScrollToBottom}
              >
                <IconChevronDown size={15} />
                <span>К последним</span>
              </Button>
            )}
          </div>
        </div>
      </div>
    </TooltipProvider>
  )
}

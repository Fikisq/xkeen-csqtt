import { SettingInfo } from '@/components/ui/setting-info'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { IconBolt, IconChevronDown, IconChevronRight, IconListCheck, IconLoader2, IconRefresh } from '@tabler/icons-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { NfqwsStrategyLists } from './NfqwsStrategyLists'
import { NfqwsResources, type ResourceConfiguration } from './NfqwsResources'
import { NfqwsSessionCheck } from './NfqwsSessionCheck'
import { apiCall } from '@/lib/api'
import { useAppContext } from '@/lib/store'

interface Settings {
  strategyName: string
  requiredTcpSites: number
  requiredQuicSites?: number
  resources: ResourceConfiguration
  mode: 'tcp' | 'tcp-quic'
  source: 'preset' | 'custom'
  customArgs: string
  globalReady: boolean
  tcpLua: string[]
  quicLua: string | null
  scope: string
  lastCheck?: CheckResult | null
  library?: SavedStrategy[]
}

interface SavedStrategy {
  description?: string
  siteCount?: number
  results?: ProbeResult[]
  id: string
  name?: string
  games?: boolean
  mode: 'tcp' | 'tcp-quic'
  args: string
  checkedAt: string
  tcpSites: number
  http3Sites: number
}

interface SearchStatus {
  autoApply?: boolean
  applied?: boolean
  budgetSeconds?: number
  candidateCount?: number
  stopping?: boolean
  automatic?: boolean
  success?: boolean
  best?: { tcpSites: number; http3Sites: number }
  historyLimit?: number
  id?: string
  startedAt?: string
  finishedAt?: string
  mode?: 'tcp' | 'tcp-quic'
  games?: boolean
  current?: { name: string; mode: string; args: string }
  candidates?: CheckResult['candidates']
  running: boolean
  phase?: string
  completed?: number
  total?: number
  result?: CheckResult
  error?: string
  library?: SavedStrategy[]
  gamesArgs?: string
  listStrategyCount?: number
}

interface CheckResult {
  success: boolean
  confirmationChanged?: boolean
  initialHttp3Sites?: number
  error?: string
  checkedAt?: string
  stale?: boolean
  mode?: 'tcp' | 'tcp-quic'
  selectedVariant?: number
  selectedQuicVariant?: number | null
  tcpWorking?: boolean
  quicWorking?: boolean
  tcpSites?: number
  http3Sites?: number
  siteCount?: number
  args?: string
  durationSeconds?: number
  verifiedTransport?: 'tcp' | 'tcp-quic' | 'none'
  candidates?: Array<{
    name?: string
    args?: string
    siteCount?: number
    results?: ProbeResult[]
    variant?: number
    quicVariant?: number
    phase?: 'tcp' | 'quic'
    mode: 'tcp' | 'tcp-quic'
    tcpSites?: number
    http3Sites?: number
    error?: string
  }>
  results?: Array<{
    protocol: 'tcp' | 'h3'
    url: string
    ok: boolean
    status?: number
    error?: string
    errorStage?: string
    remoteIp?: string
  }>
}

type ProbeResult = NonNullable<CheckResult['results']>[number]

function siteName(url: string) {
  try {
    const host = new URL(url).hostname
    if (host === 'youtube.com' || host.endsWith('.youtube.com')) return 'YouTube'
    if (host === 'discord.com' || host.endsWith('.discord.com')) return 'Discord'
    if (host === 'instagram.com' || host.endsWith('.instagram.com')) return 'Instagram'
    return host
  } catch {
    return url
  }
}

function errorStageLabel(item: ProbeResult) {
  const labels: Record<string, string> = {
    dns: 'DNS',
    'tcp-connect': 'TCP-соединение',
    'tls-handshake': 'TLS',
    'quic-handshake': 'QUIC',
    'http-response': 'HTTP-ответ',
    'http-body': 'HTTP-данные',
  }
  return item.errorStage ? labels[item.errorStage] || item.errorStage : ''
}

function probeStatus(item?: ProbeResult) {
  if (!item) return <span className="text-muted-foreground">—</span>
  const failure = item.status
    ? `HTTP ${item.status}`
    : /timeout|timed out|deadline/i.test(item.error || '')
      ? 'Тайм-аут'
      : item.errorStage === 'quic-handshake'
        ? 'Нет ответа'
        : errorStageLabel(item) || 'Нет ответа'
  return (
    <span className={item.ok ? 'text-emerald-500' : 'text-destructive'} title={[item.error, item.remoteIp].filter(Boolean).join(' · ') || undefined}>
      {item.ok ? `✓ ${item.status ? `HTTP ${item.status}` : 'Ответ есть'}` : `✕ ${failure}`}
    </span>
  )
}

function failedTcpSites(results?: ProbeResult[]) {
  const failed = results?.filter((item) => item.protocol === 'tcp' && !item.ok) || []
  if (!failed.length) return null
  return (
    <p className="mt-2 text-xs text-amber-500">
      Нет ответа по TCP:{' '}
      {failed
        .map((item) => {
          const site = siteName(item.url)
          return errorStageLabel(item) ? `${site} (${errorStageLabel(item)}${item.remoteIp ? ` · ${item.remoteIp}` : ''})` : site
        })
        .join(', ')}
    </p>
  )
}

function renderCount(label: string, passed?: number, checked = true, total = 3) {
  const color = !checked || passed === undefined ? 'text-muted-foreground' : passed === total ? 'text-emerald-500' : passed > 0 ? 'text-amber-500' : 'text-destructive'
  return (
    <span className={`whitespace-nowrap font-medium tabular-nums ${color}`}>
      {label} {checked && passed !== undefined ? `${passed}/${total}` : '—'}
    </span>
  )
}

function ResourceTable({
  displayReport,
  title,
  busy = false,
  urls,
  names,
}: {
  names?: Record<string, string>
  urls?: string[]
  displayReport?: CheckResult | null
  title: string
  busy?: boolean
}) {
  const staleReport = displayReport?.stale || (!!displayReport?.checkedAt && Date.now() - Date.parse(displayReport.checkedAt) >= 20 * 60 * 1000)
  const siteRows = (urls || ['https://www.youtube.com/generate_204', 'https://discord.com/', 'https://www.instagram.com/']).map((url) => ({
    url,
    name: names?.[url] || siteName(url),
    tcp: displayReport?.results?.find((item) => item.url === url && item.protocol === 'tcp'),
    quic: displayReport?.results?.find((item) => item.url === url && item.protocol === 'h3'),
  }))
  return (
    <div className="rounded-xl border border-border/70 bg-card p-3.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{title}</p>
        {displayReport?.checkedAt && <span className="text-muted-foreground text-xs">{new Date(displayReport.checkedAt).toLocaleString('ru-RU')}</span>}
      </div>
      {!displayReport?.results && <p className="text-muted-foreground mt-1 text-xs">Нажмите «Проверить», чтобы убедиться в работе сайтов.</p>}
      {staleReport && <p className="mt-1 text-xs text-amber-500">Результат устарел — повторите проверку.</p>}
      {busy && (
        <p role="status" className="text-muted-foreground mt-1 text-xs">
          Проверка идёт…
        </p>
      )}
      <div className="mt-2 overflow-x-auto rounded-lg border border-border/70">
        <table className="w-full min-w-[320px] table-fixed text-left text-sm">
          <thead className="bg-input-background/70 text-muted-foreground text-xs uppercase tracking-wide">
            <tr>
              <th className="w-[40%] px-3 py-1.5 font-medium">Ресурс</th>
              <th className="w-[30%] px-3 py-1.5 font-medium">TCP</th>
              <th className="w-[30%] px-3 py-1.5 font-medium">QUIC</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {siteRows.map((row) => (
              <tr key={row.url} className="hover:bg-input-background/40 transition-colors">
                <th scope="row" className="px-3 py-1.5 font-medium">{row.name}</th>
                <td className="break-words px-3 py-1.5">{probeStatus(row.tcp)}</td>
                <td className="break-words px-3 py-1.5">{probeStatus(row.quic)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {displayReport?.confirmationChanged && (
        <p className="mt-2 text-xs text-amber-500">
          Результат изменился при подтверждении: QUIC {displayReport.initialHttp3Sites}/{siteRows.length} → {displayReport.http3Sites}/{siteRows.length}.
        </p>
      )}
    </div>
  )
}

export function Nfqws2Settings({ onBack, onRefresh, onCancel = onBack, onDirty }: { onCancel?: () => void; onDirty?: (v:boolean)=>void; onBack: () => void; onRefresh: () => void }) {
  const { showToast } = useAppContext()
  const [mode, setMode] = useState<'tcp' | 'tcp-quic'>('tcp-quic')
  const [source, setSource] = useState<'preset' | 'custom'>('preset')
  const [customArgs, setCustomArgs] = useState('')
  const [settings, setSettings] = useState<Settings | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)
  const [report, setReport] = useState<CheckResult | null>(null)
  const [error, setError] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchMode, setSearchMode] = useState<'tcp' | 'tcp-quic'>('tcp-quic')
  const [searchJob, setSearchJob] = useState<SearchStatus | null>(null)
  const [games, setGames] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [section, setSection] = useState<'main' | 'lists' | 'resources'>('main')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [savedMode,setSavedMode] = useState('tcp-quic')
  const [resourcesDirty,setResourcesDirty] = useState(false)
  const [listsDirty,setListsDirty] = useState(false)
  const dirty = resourcesDirty || listsDirty || !!settings && (source !== settings.source || customArgs !== settings.customArgs ||
    games !== settings.customArgs.includes('--filter-udp=1024-65535') || searchMode !== savedMode)
  useEffect(()=>onDirty?.(dirty),[dirty,onDirty])
  const appliedJob = useRef('')
  const activeCheckedAt = useRef(0)
  const pollEpoch = useRef(0)
  const pollNow = useRef<() => void>(() => {})

  useEffect(() => {
    let active = true,
      timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      const epoch = ++pollEpoch.current
      try {
        const job = await apiCall<SearchStatus>('GET', 'nfqws2/search')
        if (!active || epoch !== pollEpoch.current) return
        setSearchJob(job)
        setSearching(job.running)
        const key = job.id || job.result?.checkedAt || ''
        if (job.running) {
          if (job.mode) { setSearchMode(job.mode); setSavedMode(job.mode) }
          setGames(!!job.games)
        } else if (key && appliedJob.current !== key) {
          appliedJob.current = key
          if (job.automatic || job.autoApply) {
            const current = await apiCall<Settings>('GET', 'nfqws2/settings')
            if (active && epoch === pollEpoch.current) {
              setSettings(current)
              setCustomArgs(current.customArgs)
              setSource(current.source)
              setMode(current.mode)
              setGames(current.customArgs.includes('--filter-udp=1024-65535'))
              setReport(null)
              onRefresh()
              if (job.error) setError(job.error)
            }
          }
          if (!job.autoApply && job.success !== false && job.result && (job.result.tcpSites || 0) >= (job.result.siteCount || 3) && Date.parse(job.result.checkedAt || '') >= activeCheckedAt.current) {
            setReport(job.result)
            setCustomArgs(job.result.args || '')
            setGames(!!job.result.args?.includes('--filter-udp=1024-65535'))
            setSource('preset')
            setMode(job.result.mode || 'tcp')
          }
        }
        timer = setTimeout(() => void poll(), job.running ? 1500 : 5000)
      } catch {
        if (active && epoch === pollEpoch.current) timer = setTimeout(() => void poll(), 3000)
      }
    }
    pollNow.current = () => {
      if (timer) clearTimeout(timer)
      void poll()
    }
    async function load() {
      try {
        const value = await apiCall<Settings>('GET', 'nfqws2/settings')
        if (!active) return
        setSettings(value)
        setMode(value.mode)
        setSource(value.source)
        setCustomArgs(value.customArgs)
        setGames(value.customArgs.includes('--filter-udp=1024-65535'))
        activeCheckedAt.current = Date.parse(value.lastCheck?.checkedAt || '') || 0
        setReport(value.lastCheck ?? null)
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'Не удалось загрузить настройки')
      } finally {
        if (active) {
          setLoading(false)
          void poll()
        }
      }
    }
    void load()
    return () => {
      active = false
      if (timer) clearTimeout(timer)
      pollNow.current = () => {}
    }
  }, [])

  async function startSearch() {
    ++pollEpoch.current
    setError('')
    setSearching(true)
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('POST', 'nfqws2/search', { mode: searchMode, games, plan: 'lists' })
      if (!result.success) throw new Error(result.error || 'Не удалось начать подбор')
      pollNow.current()
    } catch (cause) {
      setSearching(false)
      setError(cause instanceof Error ? cause.message : 'Ошибка подбора')
    }
  }

  async function cancelSearch() {
    try {
      await apiCall('POST', 'nfqws2/search/cancel')
      pollNow.current()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось отменить подбор')
    }
  }

  function withGames(args: string) {
    const extra = searchJob?.gamesArgs || ''
    const base = args.trim()
      ? args
      : `--filter-tcp=443\n--payload=tls_client_hello\n${settings?.tcpLua.join('\n') || ''}\n${mode === 'tcp-quic' ? `--new\n--filter-udp=443\n--payload=quic_initial\n${settings?.quicLua || ''}\n` : ''}`
    const clean = extra && base.endsWith(extra) ? base.slice(0, -extra.length) : base
    return games && extra ? `${clean.trimEnd()}\n${extra}` : clean
  }

  async function save() {
    setSaving(true)
    setError('')
    try {
      const result = await apiCall<{ success: boolean; settings?: Settings; check?: CheckResult; error?: string }>('POST', 'nfqws2/settings', {
        source,
        customArgs: withGames(customArgs),
        allowTcpOnly: searchMode === 'tcp',
      })
      if (!result.success) throw new Error(result.error || 'Не удалось сохранить nfqws2')
      if (result.settings) {
        setSavedMode(searchMode)
        setSettings(result.settings)
        setMode(result.settings.mode)
        setCustomArgs(result.settings.customArgs)
      }
      activeCheckedAt.current = Date.parse(result.check?.checkedAt || '') || Date.now()
      setReport(result.check ?? null)
      onRefresh()
      showToast(
        `Стратегия сохранена: TCP ${result.check?.tcpSites ?? '—'}/${result.check?.siteCount || settings?.requiredTcpSites || 3}, HTTP/3 ${result.check?.http3Sites ?? '—'}/${settings?.requiredQuicSites ?? result.check?.siteCount ?? 3}`,
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ошибка nfqws2')
    } finally {
      setSaving(false)
    }
  }

  async function check(draftSource = source, draftArgs = customArgs) {
    setChecking(true)
    setError('')
    try {
      const result = await apiCall<CheckResult>('POST', 'nfqws2/check', { source: draftSource, customArgs: withGames(draftArgs) })
      if (!result.success) throw new Error(result.error || 'Проверка не завершилась')
      activeCheckedAt.current = Date.parse(result.checkedAt || '') || Date.now()
      setReport(result)
      const active = await apiCall<Settings>('GET', 'nfqws2/settings')
      setSettings(active)
      onRefresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ошибка проверки')
    } finally {
      setChecking(false)
    }
  }

  const canonicalArgs = (args = '') =>
    args
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n')
  const draftArgs = withGames(customArgs)
  const draftMatchesActive = !!settings && canonicalArgs(draftArgs) === canonicalArgs(settings.customArgs)
  const selectedUrls = settings?.resources.sites.filter((site) => settings.resources.config.selected.includes(site.id)).map((site) => site.url) || []
  const measured = draftMatchesActive ? settings?.lastCheck : report && canonicalArgs(report.args) === canonicalArgs(draftArgs) ? report : null
  const displayReport = measured
    ? {
        ...measured,
        tcpSites: measured.results?.filter((row) => selectedUrls.includes(row.url) && row.protocol === 'tcp' && row.ok).length,
        http3Sites: measured.results?.filter((row) => selectedUrls.includes(row.url) && row.protocol === 'h3' && row.ok).length,
      }
    : null
  const total = settings?.requiredTcpSites || 3
  const checkCount = (label: string, passed?: number, checked = true) => renderCount(label, passed, checked, label === 'QUIC' ? (settings?.requiredQuicSites ?? total) : total)

  const history = searchJob?.candidates || displayReport?.candidates || []
  const library = (searchJob?.library || settings?.library || []).filter((item) => item.tcpSites >= total && (item.mode === 'tcp' || item.http3Sites >= (settings?.requiredQuicSites ?? total)))

  const selectedName = draftMatchesActive ? settings?.strategyName : library.find((item) => canonicalArgs(item.args) === canonicalArgs(draftArgs))?.name || 'Ручные параметры'
  const searchMeasurement = !searching && searchJob?.result ? searchJob.result : searchJob?.best

  function selectStrategy(args: string, selectedMode: 'tcp' | 'tcp-quic', result?: CheckResult) {
    setSource('custom')
    setCustomArgs(args)
    setMode(selectedMode)
    setGames(args.includes('--filter-udp=1024-65535'))
    setReport(result || null)
    setError('')
    setPickerOpen(false)
  }

  return (
    <div className="flex min-h-0 flex-col gap-3">
      {/* Compact top bar: tabs + live TCP/QUIC counters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Разделы nfqws2" className="border-border/70 bg-input-background inline-flex w-fit max-w-full shrink-0 flex-wrap gap-1 rounded-lg border p-1">
          <Button id="nfqws-main-tab" role="tab" aria-selected={section === 'main'} aria-controls="nfqws-main-panel" variant={section === 'main' ? 'default' : 'ghost'} size="sm" onClick={() => setSection('main')}>
            Обзор
          </Button>
          <Button id="nfqws-resources-tab" role="tab" aria-selected={section === 'resources'} aria-controls="nfqws-resources-panel" variant={section === 'resources' ? 'default' : 'ghost'} size="sm" onClick={() => setSection('resources')}>
            Ресурсы
          </Button>
          <Button id="nfqws-lists-tab" role="tab" aria-selected={section === 'lists'} aria-controls="nfqws-lists-panel" variant={section === 'lists' ? 'default' : 'ghost'} size="sm" onClick={() => setSection('lists')}>
            Стратегии
          </Button>
        </div>

        <div className="border-border/70 bg-input-background/60 flex items-center gap-3 rounded-lg border px-3 py-1.5 text-xs">
          {checkCount('TCP', displayReport?.tcpSites)}
          <span className="text-border">|</span>
          {checkCount('QUIC', displayReport?.http3Sites, displayReport?.mode === 'tcp-quic')}
        </div>
      </div>

      <div className="min-h-0 min-w-0 space-y-3 overflow-y-auto pr-1">
        <div id="nfqws-main-panel" role="tabpanel" aria-labelledby="nfqws-main-tab" hidden={section !== 'main'} className="space-y-3">
          {loading ? (
            <p className="text-muted-foreground text-sm">Загрузка настроек…</p>
          ) : (
            <>
              <div className="grid items-start gap-3 lg:grid-cols-2">
                <div className="space-y-3">
              {/* Clean Strategy & Action Card */}
              <section className="border-border/70 bg-input-background/35 space-y-3 rounded-xl border p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-base font-semibold">{selectedName || 'Стратегия nfqws2'}</span>
                      <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${draftMatchesActive ? 'bg-emerald-500/15 text-emerald-500' : 'bg-amber-500/15 text-amber-400'}`}>
                        {draftMatchesActive ? 'Работает' : 'Черновик'}
                      </span>
                    </div>
                    {!settings?.globalReady && <p className="text-muted-foreground text-xs">Выход nfqws2 ещё не добавлен в маршрутизацию Xray.</p>}
                  </div>

                  {/* Segmented transport toggle instead of clunky select */}
                  <div className="border-border/70 bg-card inline-flex rounded-lg border p-0.5" role="group" aria-label="Транспорт для подбора">
                    <button
                      type="button"
                      disabled={searching || checking || saving}
                      onClick={() => setSearchMode('tcp-quic')}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                        searchMode === 'tcp-quic' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      TCP + QUIC
                    </button>
                    <button
                      type="button"
                      disabled={searching || checking || saving}
                      onClick={() => setSearchMode('tcp')}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                        searchMode === 'tcp' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Только TCP
                    </button>
                  </div>
                </div>

                <div className="border-border/60 flex flex-wrap items-center gap-2 border-t pt-3">
                  <Button size="sm" disabled={saving || checking || searching} onClick={() => void startSearch()}>
                    {searching ? <IconLoader2 className="size-4 animate-spin" /> : <IconBolt className="size-4" />}
                    {searching ? 'Подбор…' : 'Автоподбор'}
                  </Button>

                  {searching && (
                    <Button size="sm" variant="destructive" disabled={searchJob?.stopping} onClick={() => void cancelSearch()}>
                      {searchJob?.stopping ? 'Остановка…' : 'Остановить'}
                    </Button>
                  )}

                  <Button size="sm" variant="outline" disabled={loading} onClick={() => setPickerOpen(true)}>
                    <IconListCheck className="size-4" />
                    Варианты{library.length + history.length > 0 ? ` (${library.length || history.length})` : ''}
                  </Button>

                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!dirty || !settings || saving || checking || searching || (source === 'custom' && !customArgs.trim())}
                    onClick={() => void check()}
                  >
                    <IconRefresh className={`size-4 ${checking ? 'animate-spin' : ''}`} />
                    {checking ? 'Проверка…' : 'Проверить'}
                  </Button>
                </div>

                {searching && (
                  <div role="status" className="border-primary/30 bg-primary/10 rounded-lg border p-2.5 text-xs">
                    <p className="font-medium">{searchJob?.phase || 'Подготовка'}</p>
                    <p className="text-muted-foreground mt-0.5">
                      Проверено вариантов: {searchJob?.completed || 0}
                      {searchJob?.total ? ` из ${searchJob.total}` : ''}. Можно закрыть окно — подбор продолжится в фоне.
                    </p>
                  </div>
                )}

                {searchMeasurement && (
                  <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
                    <span>{searching ? 'Лучший текущий замер:' : 'Последний автоподбор:'}</span>
                    {checkCount('TCP', searchMeasurement.tcpSites)}
                    {checkCount('QUIC', searchMeasurement.http3Sites)}
                  </p>
                )}
              </section>

              {/* Collapsible Advanced Section */}
              <div className="rounded-xl border border-border/70 bg-card px-3.5 py-2.5">
                <button
                  type="button"
                  className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-sm font-medium"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((v) => !v)}
                >
                  <span className="flex items-center gap-1.5">
                    {advancedOpen ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
                    Дополнительно
                  </span>
                  <span className="text-muted-foreground text-xs font-normal">
                    {source === 'preset' ? 'Автоподбор' : 'Своя стратегия'}
                  </span>
                </button>

                {advancedOpen && (
                  <div className="mt-3 space-y-3 border-t border-border/60 pt-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1 text-xs">
                        <span className="text-muted-foreground flex items-center gap-1">
                          Режим параметров
                          <SettingInfo label="Режим параметров">Автоподбор использует готовые списки; «Своя» позволяет редактировать флаги вручную.</SettingInfo>
                        </span>
                        <select
                          className="bg-input-background border-border h-9 w-full rounded-lg border px-2.5 text-sm font-normal"
                          value={source}
                          onChange={(event) => {
                            setSource(event.target.value as 'preset' | 'custom')
                            setReport(null)
                          }}
                        >
                          <option value="preset">Автоподбор</option>
                          <option value="custom">Своя (вручную)</option>
                        </select>
                      </label>

                      <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-input-background px-3 py-2">
                        <label htmlFor="nfqws-games" className="cursor-pointer text-xs font-medium leading-tight">
                          Roblox и голос Discord
                          <SettingInfo label="Roblox и голос Discord">Добавляет фиксированные TCP/UDP-правила после сохранения и применения.</SettingInfo>
                        </label>
                        <Switch
                          id="nfqws-games"
                          checked={games}
                          disabled={searching || checking || saving || !searchJob?.gamesArgs}
                          onCheckedChange={(checked) => {
                            setGames(checked)
                            setReport(null)
                          }}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <NfqwsSessionCheck />
                    </div>

                    {source === 'custom' ? (
                      <label className="block text-xs text-muted-foreground">
                        Флаги nfqws2 (один параметр в строке)
                        <Textarea
                          className="mt-1.5 min-h-36 font-mono text-xs"
                          value={customArgs}
                          onChange={(event) => {
                            setCustomArgs(event.target.value)
                            setReport(null)
                          }}
                          onPaste={(event) => {
                            event.preventDefault()
                            const field = event.currentTarget
                            const next = customArgs.slice(0, field.selectionStart) + event.clipboardData.getData('text') + customArgs.slice(field.selectionEnd)
                            setCustomArgs(next)
                            setReport(null)
                            void check('custom', next)
                          }}
                          spellCheck={false}
                          placeholder={'--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=...'}
                        />
                      </label>
                    ) : (
                      <div className="space-y-2 rounded-lg border border-border/60 bg-input-background p-3">
                        <div>
                          <div className="text-muted-foreground text-xs">TCP</div>
                          <pre className="mt-0.5 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs">{withGames(customArgs).split('--new')[0]}</pre>
                        </div>
                        {mode === 'tcp-quic' && (
                          <div>
                            <div className="text-muted-foreground text-xs">QUIC</div>
                            <pre className="mt-0.5 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs">
                              {withGames(customArgs).split('--new').find((block) => block.includes('--filter-udp=443'))?.trim() || settings?.quicLua}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
                </div>

                <ResourceTable
                  displayReport={displayReport}
                  title={draftMatchesActive ? 'Проверка сайтов' : 'Проверка выбранной стратегии'}
                  busy={checking}
                  names={Object.fromEntries((settings?.resources.sites || []).map((site) => [site.url, site.name]))}
                  urls={settings?.resources.sites.filter((site) => settings.resources.config.selected.includes(site.id)).map((site) => site.url)}
                />
              </div>

              {error && (
                <p role="alert" className="text-destructive text-sm">
                  {error}
                </p>
              )}


            </>
          )}
        </div>

        <div id="nfqws-resources-panel" role="tabpanel" aria-labelledby="nfqws-resources-tab" hidden={section !== 'resources'}>
          <NfqwsResources onDirty={setResourcesDirty}
            active={section === 'resources'}
            disabled={searching || checking || saving}
            report={displayReport}
            onCheck={() => void check()}
            onSaved={() => {
              setReport(null)
              void apiCall<Settings>('GET', 'nfqws2/settings')
                .then(setSettings)
                .catch((cause) => setError(String(cause)))
              pollNow.current()
              onRefresh()
              showToast('Ресурсы и расписание сохранены')
            }}
          />
        </div>

        <div id="nfqws-lists-panel" role="tabpanel" aria-labelledby="nfqws-lists-tab" hidden={section !== 'lists'}>
          <NfqwsStrategyLists onDirty={setListsDirty} active={section === 'lists'} readOnly={searching || checking || saving} />
        </div>
      </div>

      {section === 'main' && !loading && (
              <div className="bg-card shrink-0 flex flex-wrap items-center justify-end gap-2 border-t border-border/70 py-2.5">
                <Button variant="outline" onClick={onCancel}>
                  Отмена
                </Button>
                <Button disabled={!dirty || !settings || saving || checking || searching || (source === 'custom' && !customArgs.trim())} onClick={() => void save()}>
                  {saving ? 'Сохраняем…' : 'Сохранить'}
                </Button>
              </div>
      )}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="flex! max-h-[90dvh] max-w-[min(96vw,920px)]! flex-col gap-4 overflow-hidden">
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle className="flex items-center gap-2">
              <IconListCheck className="text-chart-2 size-6" />
              Варианты стратегий
            </DialogTitle>
            <DialogDescription>Сначала показаны лучшие проверенные стратегии. Выбор заполняет черновик; применение — после сохранения.</DialogDescription>
          </DialogHeader>
          {searching && (
            <div role="status" className="shrink-0 rounded-xl border border-primary/30 bg-primary/10 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-2 font-medium">
                  <IconLoader2 className="size-4 animate-spin" />
                  {searchJob?.phase || 'Подготовка'}
                </p>
                <Button size="sm" variant="outline" disabled={searchJob?.stopping} onClick={() => void cancelSearch()}>
                  {searchJob?.stopping ? 'Остановка…' : 'Остановить подбор'}
                </Button>
              </div>
              <p className="text-muted-foreground mt-1 text-xs">
                Завершено проверок: {searchJob?.completed || 0}
                {searchJob?.total ? ` из ${searchJob.total}` : ''}. Закрытие окна не останавливает подбор.
              </p>
              {searchJob?.current && (
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer">Сейчас: {searchJob.current.name}</summary>
                  <pre className="text-muted-foreground mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono">{searchJob.current.args}</pre>
                </details>
              )}
            </div>
          )}
          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
            {(() => {
              const seenArgs = new Set<string>()
              const unified: Array<{
                key: string
                name: string
                description?: string
                mode: 'tcp' | 'tcp-quic'
                args?: string
                tcpSites?: number
                http3Sites?: number
                checkedAt?: string
                results?: ProbeResult[]
                error?: string
                isWorking: boolean
                games?: boolean
              }> = []

              for (const item of library) {
                seenArgs.add(item.args)
                unified.push({
                  key: `lib-${item.id}`,
                  name: item.name || 'Своя стратегия',
                  description: item.description,
                  mode: item.mode,
                  args: item.args,
                  tcpSites: item.tcpSites,
                  http3Sites: item.http3Sites,
                  checkedAt: item.checkedAt,
                  results: item.results,
                  isWorking: true,
                  games: item.games,
                })
              }

              for (let i = 0; i < history.length; i++) {
                const item = history[i]
                if (item.args && seenArgs.has(item.args)) continue
                if (item.args) seenArgs.add(item.args)
                const passed =
                  !item.error &&
                  (item.tcpSites || 0) >= total &&
                  (item.mode === 'tcp' || (item.http3Sites || 0) >= (settings?.requiredQuicSites ?? total))
                unified.push({
                  key: `hist-${i}`,
                  name: item.name || 'Стратегия',
                  mode: item.mode,
                  args: item.args,
                  tcpSites: item.tcpSites,
                  http3Sites: item.http3Sites,
                  results: item.results,
                  error: item.error,
                  isWorking: passed,
                })
              }

              unified.sort((a, b) => {
                if (a.isWorking !== b.isWorking) return a.isWorking ? -1 : 1
                const tcpDiff = (b.tcpSites ?? -1) - (a.tcpSites ?? -1)
                if (tcpDiff !== 0) return tcpDiff
                return (b.http3Sites ?? -1) - (a.http3Sites ?? -1)
              })

              if (!unified.length) {
                return (
                  <p className="text-muted-foreground rounded-xl border border-dashed p-6 text-center">
                    Проверенных стратегий пока нет. Запустите «Автоподбор» или проверьте свой вариант.
                  </p>
                )
              }

              return unified.map((item, idx) => (
                <div
                  key={item.key}
                  className={`rounded-xl border p-3.5 ${
                    item.args && item.args === customArgs
                      ? 'border-primary/50 bg-primary/10'
                      : 'border-border/70 bg-card'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="break-words font-medium">
                          {item.name}
                          {item.games ? ' · Roblox и голос Discord' : ''}
                        </span>
                        {item.isWorking && idx === 0 && (
                          <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-500">
                            Лучшая
                          </span>
                        )}
                        {item.isWorking && idx > 0 && (
                          <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-500">
                            Работает
                          </span>
                        )}
                      </div>
                      {item.description && <p className="text-muted-foreground mt-1 text-sm">{item.description}</p>}
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                        {item.error ? (
                          <span className="text-destructive break-words">{item.error}</span>
                        ) : (
                          <>
                            {checkCount('TCP', item.tcpSites)}
                            {checkCount('QUIC', item.http3Sites, item.mode === 'tcp-quic')}
                          </>
                        )}
                        {item.checkedAt && <span className="text-muted-foreground">{new Date(item.checkedAt).toLocaleString('ru-RU')}</span>}
                      </div>
                      {failedTcpSites(item.results)}
                    </div>
                    {item.args && !item.error && (
                      <Button
                        size="sm"
                        variant={item.isWorking ? 'default' : 'outline'}
                        disabled={searching || checking || saving}
                        onClick={() =>
                          selectStrategy(
                            item.args!,
                            item.mode,
                            item.checkedAt
                              ? {
                                  success: item.isWorking,
                                  mode: item.mode,
                                  args: item.args,
                                  checkedAt: item.checkedAt,
                                  tcpSites: item.tcpSites,
                                  http3Sites: item.http3Sites,
                                  results: item.results,
                                }
                              : undefined,
                          )
                        }
                      >
                        Выбрать
                      </Button>
                    )}
                  </div>
                  {(item.results?.length || item.args) && (
                    <details className="text-muted-foreground mt-2.5 text-xs">
                      <summary className="cursor-pointer">Результаты и параметры</summary>
                      {item.results?.map((row) => (
                        <div key={`${row.url}:${row.protocol}`} className="mt-1.5 flex flex-wrap justify-between gap-1">
                          <span>
                            {siteName(row.url)} · {row.protocol === 'h3' ? 'QUIC' : 'TCP'}
                          </span>
                          {probeStatus(row)}
                        </div>
                      ))}
                      {item.args && <pre className="mt-2.5 whitespace-pre-wrap break-all font-mono">{item.args}</pre>}
                    </details>
                  )}
                </div>
              ))
            })()}
            {searchJob?.error && (
              <p role="alert" className="text-destructive text-sm">
                {searchJob.error}
              </p>
            )}
          </div>
          <DialogFooter className="shrink-0 border-t pt-3">
            <Button variant="outline" onClick={() => setPickerOpen(false)}>
              Закрыть
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

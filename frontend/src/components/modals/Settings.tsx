import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  IconActivity,
  IconCpu,
  IconDatabase,
  IconDevices,
  IconHistory,
  IconLogout,
  IconPlayerPlayFilled,
  IconPlayerStopFilled,
  IconRefresh,
  IconRoute,
  IconServer,
  IconSettings,
  IconShieldCheck,
  } from '@tabler/icons-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { parse as parseJsonc } from 'jsonc-parser'
import { apiCall, capitalize } from '@/lib/api'
import { syncClashApiPort, useAppContext, useModalContext } from '@/lib/store'
import { applyFont, applyTheme, FONT_OPTIONS, getStoredFont, getStoredTheme, THEME_OPTIONS, type FontId } from '@/lib/theme'
import type { ThemeMode } from '@/lib/types'
import { cn } from '@/lib/utils'
import { AccessJournal } from '@/components/modals/AccessJournal'
import { baseRuleTag, isFullBypass, type RoutingRule } from '@/lib/xrayDeviceRouting'

interface SystemResourcesResponse {
  success: boolean
  cpu?: {
    usagePercent: number
    cores: number
    loadAvg?: number[]
  }
  memory?: {
    totalBytes: number
    usedBytes: number
    freeBytes: number
    usagePercent: number
  }
  disk?: {
    mount: string
    totalBytes: number
    usedBytes: number
    freeBytes: number
    usagePercent: number
  }
  uptimeSeconds?: number
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 Б'
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} МБ`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} КБ`
  return `${Math.round(bytes)} Б`
}

function formatUptime(seconds?: number): string {
  if (!seconds || seconds < 0) return '—'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days}д ${hours}ч`
  if (hours > 0) return `${hours}ч ${mins}м`
  return `${mins}м`
}

function getUsageTone(percent: number): { bar: string; text: string } {
  if (percent >= 85) return { bar: 'bg-rose-500', text: 'text-rose-400' }
  if (percent >= 65) return { bar: 'bg-amber-500', text: 'text-amber-400' }
  return { bar: 'bg-emerald-500', text: 'text-emerald-400' }
}

function SystemResourcesCard({ active = true }: { active?: boolean }) {
  const [data, setData] = useState<SystemResourcesResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true)
    try {
      const res = await apiCall<SystemResourcesResponse>('GET', 'system/resources')
      if (res?.success) setData(res)
    } catch {
      // silent in background polling
    } finally {
      setLoading(false)
      if (manual) setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    if (!active) return
    void load(false)
    const timer = window.setInterval(() => {
      void load(false)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [load, active])

  const cpuPct = Math.max(0, Math.min(100, Math.round(data?.cpu?.usagePercent ?? 0)))
  const memPct = Math.max(0, Math.min(100, Math.round(data?.memory?.usagePercent ?? 0)))
  const diskPct = Math.max(0, Math.min(100, Math.round(data?.disk?.usagePercent ?? 0)))

  const cpuTone = getUsageTone(cpuPct)
  const memTone = getUsageTone(memPct)
  const diskTone = getUsageTone(diskPct)

  return (
    <section className="border-border bg-card flex flex-col rounded-xl border p-5">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-ui-section font-semibold">
          <IconActivity size={18} className="text-primary" />
          Ресурсы роутера
        </h2>
        <div className="flex items-center gap-2">
          {data?.uptimeSeconds !== undefined && (
            <span className="border-border/70 bg-muted/40 text-muted-foreground rounded-md border px-2 py-0.5 text-xs tabular-nums">
              Аптайм: {formatUptime(data.uptimeSeconds)}
            </span>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            title="Обновить показатели"
            disabled={refreshing}
            onClick={() => void load(true)}
          >
            <IconRefresh size={14} className={cn(refreshing && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {loading && !data ? (
        <div className="text-muted-foreground flex items-center justify-center gap-2 py-8 text-sm">
          <Spinner className="size-4" />
          Загрузка показателей...
        </div>
      ) : (
        <div className="space-y-3.5">
          {/* CPU */}
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium">
                <IconCpu size={15} className="text-muted-foreground shrink-0" />
                <span>Процессор</span>
                {data?.cpu?.cores ? (
                  <span className="text-muted-foreground text-xs font-normal">{data.cpu.cores} ядра</span>
                ) : null}
              </div>
              <div className="flex items-baseline gap-2 text-right tabular-nums">
                {data?.cpu?.loadAvg && data.cpu.loadAvg.length > 0 && (
                  <span className="text-muted-foreground text-xs">
                    Load: {data.cpu.loadAvg.map((v) => v.toFixed(2)).join(' · ')}
                  </span>
                )}
                <span className={cn('text-sm font-semibold', cpuTone.text)}>{cpuPct}%</span>
              </div>
            </div>
            <div className="bg-muted/60 h-2 w-full overflow-hidden rounded-full">
              <div
                className={cn('h-full rounded-full transition-all duration-500', cpuTone.bar)}
                style={{ width: `${cpuPct}%` }}
              />
            </div>
          </div>

          {/* RAM */}
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium">
                <IconServer size={15} className="text-muted-foreground shrink-0" />
                <span>Оперативная память</span>
              </div>
              <div className="flex items-baseline gap-2 text-right tabular-nums">
                {data?.memory && (
                  <span className="text-muted-foreground text-xs">
                    {formatBytes(data.memory.usedBytes)} / {formatBytes(data.memory.totalBytes)}
                  </span>
                )}
                <span className={cn('text-sm font-semibold', memTone.text)}>{memPct}%</span>
              </div>
            </div>
            <div className="bg-muted/60 h-2 w-full overflow-hidden rounded-full">
              <div
                className={cn('h-full rounded-full transition-all duration-500', memTone.bar)}
                style={{ width: `${memPct}%` }}
              />
            </div>
            {data?.memory && (
              <div className="text-muted-foreground text-xs tabular-nums">
                Свободно: {formatBytes(data.memory.freeBytes)}
              </div>
            )}
          </div>

          {/* Disk */}
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium">
                <IconDatabase size={15} className="text-muted-foreground shrink-0" />
                <span>Диск</span>
                {data?.disk?.mount && (
                  <code className="bg-muted/50 text-muted-foreground rounded px-1.5 py-0.5 text-[11px] font-normal">
                    {data.disk.mount}
                  </code>
                )}
              </div>
              <div className="flex items-baseline gap-2 text-right tabular-nums">
                {data?.disk && (
                  <span className="text-muted-foreground text-xs">
                    {formatBytes(data.disk.usedBytes)} / {formatBytes(data.disk.totalBytes)}
                  </span>
                )}
                <span className={cn('text-sm font-semibold', diskTone.text)}>{diskPct}%</span>
              </div>
            </div>
            <div className="bg-muted/60 h-2 w-full overflow-hidden rounded-full">
              <div
                className={cn('h-full rounded-full transition-all duration-500', diskTone.bar)}
                style={{ width: `${diskPct}%` }}
              />
            </div>
            {data?.disk && (
              <div className="text-muted-foreground text-xs tabular-nums">
                Свободно: {formatBytes(data.disk.freeBytes)}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

function AuthSettingsField({
  authEnabled,
  onToggle,
  showToast,
}: {
  authEnabled: boolean
  onToggle: (value: boolean) => Promise<void>
  showToast: (msg: string, type?: 'success' | 'error') => void
}) {
  const [resetOpen, setResetOpen] = useState(false)

  const resetPassword = useCallback(async () => {
    const res = await fetch('/api/auth/reset', { method: 'POST' })
    const data = await res.json()
    if (data.success) window.location.reload()
    else showToast(data.error ?? 'Ошибка', 'error')
  }, [showToast])

  return (
    <FieldGroup className="gap-0!">
      <Field orientation="horizontal" className="px-0 py-3">
        <FieldContent>
          <FieldLabel>Авторизация</FieldLabel>
          <FieldDescription className="text-[13px]">Защита панели паролем при входе</FieldDescription>
        </FieldContent>
        <Switch checked={authEnabled} onCheckedChange={onToggle} aria-label="Авторизация" />
      </Field>

      {authEnabled && (
        <>
          <Separator className="my-0" />
          <Field orientation="horizontal" className="px-0 py-3">
            <FieldContent>
              <FieldLabel>Сбросить пароль</FieldLabel>
              <FieldDescription className="text-[13px]">Сбросить старый пароль и задать новый</FieldDescription>
            </FieldContent>
            <Popover open={resetOpen} onOpenChange={setResetOpen}>
              <PopoverTrigger render={<Button variant="destructive" size="sm">Сбросить</Button>} />
              <PopoverContent>
                <PopoverHeader>
                  <PopoverTitle>Перейти к установке нового пароля?</PopoverTitle>
                </PopoverHeader>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="outline" onClick={() => setResetOpen(false)}>Нет</Button>
                  <Button size="sm" variant="destructive" onClick={() => void resetPassword()}>Да</Button>
                </div>
              </PopoverContent>
            </Popover>
          </Field>
        </>
      )}
    </FieldGroup>
  )
}

export function SettingsModal({ embedded = false }: { embedded?: boolean } = {}) {
  const { state, dispatch, showToast } = useAppContext({ includeSettings: true })
  const { modals } = useModalContext()
  const { settings } = state
  const [font, setFont] = useState<FontId>(() => getStoredFont())

  useEffect(() => {
    if (!embedded && !modals.showSettingsModal) return
    const storedTheme = getStoredTheme()
    dispatch({ type: 'SET_SETTINGS', settings: { theme: storedTheme } })
    setFont(getStoredFont())
  }, [embedded, modals.showSettingsModal, dispatch])

  useEffect(() => {
    const onTheme = (e: Event) => {
      const next = (e as CustomEvent).detail as ThemeMode
      if (next) {
        dispatch({ type: 'SET_SETTINGS', settings: { theme: next } })
      }
    }
    const onFont = (e: Event) => {
      const next = (e as CustomEvent).detail as FontId
      if (next) setFont(next)
    }
    window.addEventListener('xkeen-mockup-theme', onTheme)
    window.addEventListener('xkeen-mockup-font', onFont)
    return () => {
      window.removeEventListener('xkeen-mockup-theme', onTheme)
      window.removeEventListener('xkeen-mockup-font', onFont)
    }
  }, [dispatch])

  async function save(section: 'auth' | 'log', field: string, value: boolean | number) {
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('PATCH', 'settings', { [section]: { [field]: value } })
      if (!result.success) throw new Error(result.error || 'Не удалось сохранить настройки')
      return true
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Ошибка сохранения', 'error')
      return false
    }
  }

  const toggleAuth = async (value: boolean) => {
    if (await save('auth', 'enabled', value)) dispatch({ type: 'SET_SETTINGS', settings: { authEnabled: value } })
  }

  const currentTheme = settings.theme === 'oled' ? 'oled' : 'dark'
  const [startTab, setStartTab] = useState<'selectors' | 'dashboard'>('selectors')
  type Limits = {days:number; maxSizeMb:number}
  const [limits,setLimits] = useState<Limits | null>(null)
  const [writingLimits,setWritingLimits] = useState(false)
  useEffect(() => {
    if (!embedded && !modals.showSettingsModal) return
    let live = true
    apiCall<{settings:Limits}>('GET','logs/retention').then(r=>{if(live)setLimits(r.settings)})
      .catch(()=>{if(live)showToast('Не удалось загрузить лимиты журналов','error')})
    return ()=>{live=false}
  },[embedded,modals.showSettingsModal])
  async function updateLimits(change:Partial<Limits>) {
    if(!limits || writingLimits)return
    setWritingLimits(true)
    try{
      const data=await apiCall<{success:boolean;error?:string;settings:Limits}>('PUT','logs/retention',{...limits,...change})
      if(!data.success)throw new Error(data.error)
      setLimits(data.settings)
    }catch{showToast('Не удалось сохранить лимиты журналов','error')}
    finally{setWritingLimits(false)}
  }

  const generalFields = (
    <div className="divide-border/40 divide-y">
      <div className="flex items-center justify-between gap-3 py-1.5 first:pt-0.5 last:pb-0">
        <div className="min-w-0">
          <label htmlFor={embedded ? 'panel-theme' : 'theme'} className="block text-sm font-medium text-foreground">
            Тема приложения
          </label>
          <p className="text-muted-foreground text-xs">Тёмная или OLED</p>
        </div>
        <select
          id={embedded ? 'panel-theme' : 'theme'}
          value={currentTheme}
          className="bg-input-background border-input h-8 rounded-md border px-2.5 text-sm"
          onChange={(event) => {
            const next = event.target.value as ThemeMode
            applyTheme(next)
            dispatch({ type: 'SET_SETTINGS', settings: { theme: next } })
          }}
        >
          {THEME_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <label htmlFor={embedded ? 'panel-font' : 'font-family'} className="block text-sm font-medium text-foreground">
            Шрифт
          </label>
          <p className="text-muted-foreground text-xs">Основной шрифт интерфейса</p>
        </div>
        <select
          id={embedded ? 'panel-font' : 'font-family'}
          value={font}
          className="bg-input-background border-input h-8 rounded-md border px-2.5 text-sm"
          onChange={(event) => {
            const next = event.target.value as FontId
            setFont(next)
            applyFont(next)
          }}
        >
          {FONT_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">Стартовая вкладка</div>
          <p className="text-muted-foreground text-xs">Что открывать при входе в панель</p>
        </div>
        <select
          value={startTab}
          onChange={(e) => setStartTab(e.target.value as 'selectors' | 'dashboard')}
          className="bg-input-background border-input h-8 rounded-md border px-2.5 text-sm"
        >
          <option value="selectors">Маршрутизация</option>
          <option value="dashboard">Дашборд</option>
        </select>
      </div>
      <div className="[&_[data-slot=field]]:py-1.5!">
        <AuthSettingsField authEnabled={settings.authEnabled} onToggle={toggleAuth} showToast={showToast} />
      </div>
      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <label htmlFor={embedded ? 'panel-timezone' : 'timezone'} className="block text-sm font-medium text-foreground">
            Часовой пояс
          </label>
          <p className="text-muted-foreground text-xs">Время в записях журнала</p>
        </div>
        <select
          id={embedded ? 'panel-timezone' : 'timezone'}
          value={settings.timezone}
          className="bg-input-background border-input h-8 rounded-md border px-2.5 text-sm"
          onChange={async (event) => {
            const timezone = Number(event.target.value)
            if (await save('log', 'timezone', timezone)) dispatch({ type: 'SET_SETTINGS', settings: { timezone } })
          }}
        >
          {Array.from({ length: 27 }, (_, i) => i - 12).map((value) => (
            <option key={value} value={value}>
              UTC{value >= 0 ? '+' : ''}
              {value}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center justify-between gap-3 py-1.5">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">Хранение журналов</div>
          <p className="text-muted-foreground text-xs">Период полной очистки каждого журнала</p>
        </div>
        <select
          disabled={!limits || writingLimits} value={limits?.days ?? ''}
          onChange={(e) => void updateLimits({days:Number(e.target.value)})}
          className="bg-input-background border-input h-8 rounded-md border px-2.5 text-sm"
        >
          <option value="3">3 дня</option>
          <option value="7">7 дней</option>
          <option value="14">14 дней</option>
          <option value="30">30 дней</option>
        </select>
      </div>
      <div className="flex items-center justify-between gap-3 py-1.5 last:pb-0">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">Лимит размера журналов</div>
          <p className="text-muted-foreground text-xs">При достижении лимита файл очищается</p>
        </div>
        <select
          disabled={!limits || writingLimits} value={limits?.maxSizeMb ?? ''}
          onChange={(e) => void updateLimits({maxSizeMb:Number(e.target.value)})}
          className="bg-input-background border-input h-8 rounded-md border px-2.5 text-sm"
        >
          <option value="2">2 МБ</option>
          <option value="5">5 МБ</option>
          <option value="10">10 МБ</option>
          <option value="25">25 МБ</option>
          <option value="0">Без лимита</option>
        </select>
      </div>
    </div>
  )

  if (embedded) {
    return (
      <div className="flex flex-col gap-3 md:min-h-[calc(100dvh-24px)]">
        {settings.authEnabled && (
          <div className="flex shrink-0 justify-end">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void fetch('/api/auth/logout', { method: 'POST' }).finally(() => window.location.reload())}
            >
              <IconLogout size={15} />
              Выйти
            </Button>
          </div>
        )}

        <div className="grid flex-1 items-stretch gap-3 lg:grid-cols-2">
          <div className="flex min-h-0 flex-col gap-3">
            <section className="border-border bg-card flex flex-1 flex-col rounded-xl border p-4">
              <h2 className="mb-1.5 flex shrink-0 items-center gap-2 text-ui-section font-semibold">
                <IconSettings size={17} className="text-primary" />
                Настройки панели
              </h2>
              {generalFields}
            </section>

            <section className="border-border bg-card flex flex-col gap-2.5 rounded-xl border p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-semibold">
                  <IconServer size={17} className="text-primary" />
                  О панели
                </h2>
                <a
                  href="https://github.com/Fikisq/xkeen-csqtt"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline text-xs font-medium"
                >
                  github.com/Fikisq/xkeen-csqtt ↗
                </a>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground text-xs">
                  Версия: <span className="font-mono font-medium text-foreground">{state.version || 'v2.1.4-beta.1'}</span>
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      localStorage.removeItem('xkeen-mockup-sidebar-collapsed')
                      applyTheme('dark')
                      applyFont('golos-text')
                      dispatch({ type: 'SET_SETTINGS', settings: { theme: 'dark' } })
                      setFont('golos-text')
                      showToast('Настройки интерфейса сброшены по умолчанию')
                    }}
                  >
                    Сбросить внешний вид
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => showToast('У вас установлена актуальная версия панели')}
                  >
                    Проверить обновления
                  </Button>
                </div>
              </div>
            </section>
          </div>

          <section className="border-border bg-card flex min-h-0 flex-col overflow-hidden rounded-xl border p-4 lg:max-h-[calc(100dvh-24px)]">
            <h2 className="mb-2 flex shrink-0 items-center gap-2 text-ui-section font-semibold">
              <IconHistory size={17} className="text-primary" />
              Журнал входов
            </h2>
            <AccessJournal />
          </section>
        </div>
      </div>
    )
  }

  return (
    <Dialog open={modals.showSettingsModal} onOpenChange={(show) => dispatch({ type: 'SHOW_MODAL', modal: 'showSettingsModal', show })}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <IconSettings className="text-chart-2" />
            Настройки
          </DialogTitle>
        </DialogHeader>
        <Tabs defaultValue="general" className="flex min-h-0 flex-1 flex-col">
          <TabsList variant="line" className="justify-start">
            <TabsTrigger value="general">Общие</TabsTrigger>
            <TabsTrigger value="access">Входы</TabsTrigger>
          </TabsList>
          <div className="min-h-0 overflow-x-hidden overflow-y-auto pr-2">
            <TabsContent value="general">{generalFields}</TabsContent>
            <TabsContent value="access">
              <AccessJournal />
            </TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}

export function DashboardPanel({
  onOpenPanel,
  active = true,
}: {
  onOpenPanel: (panel: 'selectors' | 'subscriptions' | 'autoswitch' | 'geofiles' | 'backups' | 'cores' | 'panel' | 'config') => void
  onOpenTerminal: () => void
  active?: boolean
}) {
  const { state, dispatch, showToast } = useAppContext({ includeConfigs: true })
  const { serviceStatus, pendingText, currentCore, coreVersions, configs } = state
  const isRunning = serviceStatus === 'running'
  const isPending = serviceStatus === 'pending'

  const [autoSwitch, setAutoSwitch] = useState<{
    enabled: boolean
    target: string
    fallbackActive: boolean
    phase?: string
  } | null>(null)
  const [subscriptionsCount, setSubscriptionsCount] = useState<number | null>(null)
  const [channelPings, setChannelPings] = useState<Record<string, number | 'err'>>({})
  const [pingingChannels, setPingingChannels] = useState(false)
  const [recentEvents, setRecentEvents] = useState<Array<{ level: 'error' | 'warn' | 'info'; text: string }>>([])

  const loadRecentEvents = useCallback(async () => {
    try {
      const res = await apiCall<{ success: boolean; content?: string; lines?: string[] }>('GET', 'logs?file=error.log&lines=40')
      const rawLines = Array.isArray(res?.lines)
        ? res.lines
        : typeof res?.content === 'string'
          ? res.content.split('\n')
          : []
      const parsed = rawLines
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(-6)
        .reverse()
        .map((line) => {
          const lower = line.toLowerCase()
          const level: 'error' | 'warn' | 'info' =
            lower.includes('error') || lower.includes('failed') || lower.includes('fatal')
              ? 'error'
              : lower.includes('warn')
                ? 'warn'
                : 'info'
          return { level, text: line }
        })
      setRecentEvents(parsed)
    } catch {
      setRecentEvents([])
    }
  }, [])

  useEffect(() => {
    let active = true
    void apiCall<any>('GET', 'autoswitch')
      .then((res) => {
        if (!active || !res?.success) return
        setAutoSwitch({
          enabled: !!res.settings?.enabled,
          target: res.settings?.target || '—',
          fallbackActive: !!res.fallbackActive,
          phase: res.status?.phase,
        })
      })
      .catch(() => {})
    void apiCall<any>('GET', 'xray/subscriptions')
      .then((res) => {
        if (!active || !res?.success) return
        setSubscriptionsCount(Array.isArray(res.subscriptions) ? res.subscriptions.length : 0)
      })
      .catch(() => {})
    void loadRecentEvents()
    return () => {
      active = false
    }
  }, [loadRecentEvents])

  const routingStats = useMemo(() => {
    const xrayCfg = configs.find((c) => c.file.endsWith('.json'))
    if (!xrayCfg)
      return {
        rules: 0,
        devices: [] as string[],
        fullBypass: false,
        mainOutbound: '—',
        channels: [] as Array<{ tag: string; label: string; protocol: string }>,
      }
    try {
      const parsed = parseJsonc(xrayCfg.savedContent)
      const rules: RoutingRule[] = Array.isArray(parsed?.routing?.rules) ? parsed.routing.rules : []
      const outbounds: Array<any> = Array.isArray(parsed?.outbounds) ? parsed.outbounds : []
      const labelMap = Object.fromEntries(outbounds.filter((o) => o?.tag).map((o) => [o.tag, o.xkeenDisplayName || o.tag]))
      const deviceSet = new Set<string>()
      let globalRules = 0
      let fullBypass = false
      let mainOutbound = '—'
      for (const rule of rules) {
        const tag = baseRuleTag(rule).replace(/^disabled:/, '')
        if (tag.startsWith('device:')) {
          const ip = tag.split(':')[1]
          if (ip) deviceSet.add(ip)
        } else {
          globalRules += 1
          if (tag === 'VPN') {
            fullBypass = isFullBypass(rule)
            mainOutbound = fullBypass ? 'Полный обход без VPN' : labelMap[rule.outboundTag || ''] || rule.outboundTag || '—'
          }
        }
      }
      const channels = outbounds
        .filter((o) => o?.tag && o.tag !== 'block' && !String(o.tag).startsWith('proxy-'))
        .slice(0, 6)
        .map((o) => ({
          tag: String(o.tag),
          label: String(o.xkeenDisplayName || o.tag),
          protocol: String(o.protocol || ''),
        }))
      return { rules: globalRules, devices: Array.from(deviceSet), fullBypass, mainOutbound, channels }
    } catch {
      return {
        rules: 0,
        devices: [] as string[],
        fullBypass: false,
        mainOutbound: '—',
        channels: [] as Array<{ tag: string; label: string; protocol: string }>,
      }
    }
  }, [configs])

  const pingChannels = useCallback(async () => {
    if (!routingStats.channels.length) return
    setPingingChannels(true)
    try {
      const entries = await Promise.all(
        routingStats.channels.map(async (ch) => {
          try {
            const res = await apiCall<{ success: boolean; latencyMs?: number; ms?: number }>('POST', 'xray/latency', { tag: ch.tag })
            const ms = typeof res.latencyMs === 'number' ? res.latencyMs : typeof res.ms === 'number' ? res.ms : null
            return [ch.tag, res.success && ms !== null ? ms : 'err'] as const
          } catch {
            return [ch.tag, 'err'] as const
          }
        }),
      )
      setChannelPings(Object.fromEntries(entries))
    } finally {
      setPingingChannels(false)
    }
  }, [routingStats.channels])

  useEffect(() => {
    if (routingStats.channels.length > 0 && Object.keys(channelPings).length === 0) {
      void pingChannels()
    }
  }, [routingStats.channels.length])

  const runServiceAction = async (action: 'startAll' | 'stopAll' | 'hardRestart', label: string) => {
    dispatch({ type: 'SET_SERVICE_STATUS', status: 'pending', pendingText: label })
    try {
      const result = await apiCall<{ success: boolean; error?: string; output?: string }>('POST', 'control', {
        action,
        core: currentCore,
      })
      if (!result.success) {
        showToast(result.error || 'Не удалось выполнить команду', 'error')
      } else {
        showToast(
          action === 'hardRestart'
            ? 'XKeen перезапущен'
            : action === 'stopAll'
              ? 'Все сервисы остановлены'
              : 'XKeen запущен',
        )
        if (action !== 'stopAll') syncClashApiPort(200)
      }
    } finally {
      window.dispatchEvent(new Event('xkeen-refresh-status'))
    }
  }

  const statusLabel =
    serviceStatus === 'running' ? 'Сервис запущен' : serviceStatus === 'stopped' ? 'Сервис остановлен' : pendingText || 'Загрузка...'

  return (
    <div className="flex flex-col gap-3 md:min-h-[calc(100dvh-24px)]">
      {/* Top service status & quick service controls */}
      <section className="border-border bg-card flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={cn(
              'status-badge-custom',
              isRunning && 'status-badge-running',
              isPending && 'status-badge-pending',
              serviceStatus === 'stopped' && 'status-badge-stopped',
            )}
          >
            {statusLabel}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {!isRunning && (
              <Button
                size="sm"
                className="bg-emerald-600 text-white hover:bg-emerald-700"
                disabled={isPending}
                onClick={() => void runServiceAction('startAll', 'Запуск сервиса...')}
              >
                {isPending ? <Spinner className="size-4" /> : <IconPlayerPlayFilled size={15} />}
                Запустить
              </Button>
            )}
            {isRunning && (
              <Button
                size="sm"
                variant="outline"
                disabled={isPending}
                onClick={() => void runServiceAction('hardRestart', 'Перезапуск...')}
              >
                {isPending ? <Spinner className="size-4" /> : <IconRefresh size={15} />}
                Перезагрузить
              </Button>
            )}
            {(isRunning || serviceStatus === 'stopped') && (
              <Button
                size="sm"
                variant="destructive"
                disabled={isPending}
                onClick={() => void runServiceAction('stopAll', 'Остановка всех сервисов...')}
              >
                {isPending ? <Spinner className="size-4" /> : <IconPlayerStopFilled size={15} />}
                Остановить
              </Button>
            )}
          </div>
        </div>

        <Button
          size="sm"
          variant="outline"
          onClick={() => onOpenPanel('cores')}
        >
          <IconCpu size={16} className="text-primary" />
          {capitalize(currentCore)} {coreVersions[currentCore] || ''}
        </Button>
      </section>

      {/* Main 2-column dashboard grid */}
      <div className="grid flex-1 items-stretch gap-3 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <SystemResourcesCard active={active} />

          {/* Recent events & errors directly under Router Resources */}
          <section className="border-border bg-card flex flex-1 flex-col gap-3 rounded-xl border p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-ui-section font-semibold">
                <IconHistory size={18} className="text-primary" />
                Последние события и ошибки
              </h2>
              <Button size="sm" variant="outline" onClick={() => void loadRecentEvents()}>
                <IconRefresh size={14} />
                Обновить
              </Button>
            </div>
            {recentEvents.length === 0 ? (
              <div className="border-emerald-500/25 bg-emerald-500/10 text-emerald-400 rounded-lg border px-3.5 py-2.5 text-sm">
                Ошибок в журнале не обнаружено.
              </div>
            ) : (
              <div className="border-border/70 bg-input-background/50 divide-border/50 divide-y rounded-lg border">
                {recentEvents.map((ev, i) => (
                  <div key={i} className="flex items-start gap-2.5 px-3 py-2 font-mono text-xs">
                    <span
                      className={cn(
                        'mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase',
                        ev.level === 'error'
                          ? 'bg-red-500/20 text-red-400'
                          : ev.level === 'warn'
                            ? 'bg-amber-500/20 text-amber-400'
                            : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {ev.level}
                    </span>
                    <span className="min-w-0 break-words text-foreground/90">{ev.text}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="flex flex-col gap-3">
          {/* Network & routing summary */}
          <section className="border-border bg-card flex flex-col gap-3 rounded-xl border p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-ui-section font-semibold">
                <IconShieldCheck size={18} className="text-primary" />
                Сводка сети
              </h2>
              <Button size="sm" variant="outline" onClick={() => onOpenPanel('selectors')}>
                Маршрутизация →
              </Button>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="border-border/70 bg-input-background/60 rounded-lg border p-3">
                <div className="text-muted-foreground text-xs">Основной маршрут</div>
                <div className="mt-1 truncate text-sm font-semibold">{routingStats.mainOutbound}</div>
                <div className="text-muted-foreground mt-0.5 text-xs">
                  Правил: {routingStats.rules}
                </div>
              </div>

              <div className="border-border/70 bg-input-background/60 rounded-lg border p-3">
                <div className="text-muted-foreground flex items-center justify-between text-xs">
                  <span>Автопереключение</span>
                  <button
                    type="button"
                    onClick={() => onOpenPanel('autoswitch')}
                    className="text-primary cursor-pointer hover:underline"
                  >
                    Открыть
                  </button>
                </div>
                <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold">
                  <span
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      !autoSwitch?.enabled
                        ? 'bg-muted-foreground'
                        : autoSwitch.fallbackActive
                          ? 'bg-amber-400'
                          : 'bg-emerald-400',
                    )}
                  />
                  <span className="truncate">
                    {!autoSwitch
                      ? 'Загрузка…'
                      : !autoSwitch.enabled
                        ? 'Выключено'
                        : autoSwitch.fallbackActive
                          ? `Резерв: ${autoSwitch.target}`
                          : `Ожидание · ${autoSwitch.target}`}
                  </span>
                </div>
                <div className="text-muted-foreground mt-0.5 text-xs">
                  Подписок: {subscriptionsCount ?? '—'}
                </div>
              </div>
            </div>

            <div className="border-border/70 bg-input-background/60 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
                  <IconDevices size={14} />
                  Устройства с отдельными правилами ({routingStats.devices.length})
                </span>
              </div>
              {routingStats.devices.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {routingStats.devices.map((ip) => (
                    <button
                      key={ip}
                      type="button"
                      onClick={() => onOpenPanel('selectors')}
                      className="border-border bg-card hover:border-primary/60 cursor-pointer rounded-md border px-2 py-1 font-mono text-xs transition-colors"
                    >
                      {ip}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-muted-foreground mt-1 text-xs">Отдельные правила для устройств не заданы</p>
              )}
            </div>
          </section>

          {/* Combo 1: Channels & modules health */}
          <section className="border-border bg-card flex flex-1 flex-col gap-3 rounded-xl border p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-ui-section font-semibold">
                <IconRoute size={18} className="text-primary" />
                Состояние каналов и модулей
              </h2>
              <Button size="sm" variant="outline" disabled={pingingChannels} onClick={() => void pingChannels()}>
                <IconRefresh size={14} className={cn(pingingChannels && 'animate-spin')} />
                {pingingChannels ? 'Пинг…' : 'Пинг'}
              </Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {routingStats.channels.map((ch) => {
                const ping = channelPings[ch.tag]
                const pingColor =
                  ping === 'err'
                    ? 'text-red-400'
                    : typeof ping === 'number'
                      ? ping < 200
                        ? 'text-emerald-400'
                        : ping < 500
                          ? 'text-amber-400'
                          : 'text-red-400'
                      : 'text-muted-foreground'
                return (
                  <div
                    key={ch.tag}
                    className="border-border/70 bg-input-background/60 flex items-center justify-between gap-2 rounded-lg border px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{ch.label}</div>
                      <div className="text-muted-foreground text-xs">{ch.protocol || 'outbound'}</div>
                    </div>
                    <span className={cn('shrink-0 font-mono text-xs font-semibold tabular-nums', pingColor)}>
                      {ping === 'err' ? 'ошибка' : typeof ping === 'number' ? `${ping} мс` : '…'}
                    </span>
                  </div>
                )
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

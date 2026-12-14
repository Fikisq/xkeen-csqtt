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
  IconDownload,
  IconHistory,
  IconLogout,
  IconPlayerPlayFilled,
  IconPlayerStopFilled,
  IconRefresh,
  IconServer,
  IconSettings,
} from '@tabler/icons-react'
import { useCallback, useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { apiCall } from '@/lib/api'
import { syncClashApiPort, useAppContext, useModalContext } from '@/lib/store'
import { applyFont, applyTheme, FONT_OPTIONS, getStoredFont, getStoredTheme, THEME_OPTIONS, type FontId } from '@/lib/theme'
import type { ThemeMode } from '@/lib/types'
import { cn } from '@/lib/utils'
import { AccessJournal } from '@/components/modals/AccessJournal'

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

function SystemResourcesCard() {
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
    void load(false)
    const timer = window.setInterval(() => {
      void load(false)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [load])

  const cpuPct = Math.max(0, Math.min(100, Math.round(data?.cpu?.usagePercent ?? 0)))
  const memPct = Math.max(0, Math.min(100, Math.round(data?.memory?.usagePercent ?? 0)))
  const diskPct = Math.max(0, Math.min(100, Math.round(data?.disk?.usagePercent ?? 0)))

  const cpuTone = getUsageTone(cpuPct)
  const memTone = getUsageTone(memPct)
  const diskTone = getUsageTone(diskPct)

  return (
    <section className="border-border bg-card flex flex-1 flex-col rounded-xl border p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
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
        <div className="text-muted-foreground flex flex-1 items-center justify-center gap-2 py-8 text-sm">
          <Spinner className="size-4" />
          Загрузка показателей...
        </div>
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-4">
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
  const { modals, dispatch: dispatchModal } = useModalContext()
  const { settings, serviceStatus, pendingText, currentCore, coreVersions, availableCores } = state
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

  const isRunning = serviceStatus === 'running'
  const isPending = serviceStatus === 'pending' || serviceStatus === 'loading'

  async function runServiceAction(action: 'startAll' | 'stopAll' | 'hardRestart', pendingLabel: string) {
    dispatch({ type: 'SET_SERVICE_STATUS', status: 'pending', pendingText: pendingLabel })
    try {
      const result = await apiCall<any>('POST', 'control', { action })
      if (action === 'startAll') {
        showToast(result.success ? 'XKeen запущен' : `${result.output || result.error}`, result.success ? 'success' : 'error')
        dispatch({ type: 'SET_SERVICE_STATUS', status: result.success ? 'running' : 'stopped' })
        if (result.success) syncClashApiPort()
      } else if (action === 'hardRestart') {
        showToast(result.success ? 'XKeen перезапущен' : `${result.output || result.error}`, result.success ? 'success' : 'error')
        dispatch({ type: 'SET_SERVICE_STATUS', status: result.success ? 'running' : 'stopped' })
        if (result.success) syncClashApiPort()
      } else {
        showToast(
          result.success ? 'Все сервисы остановлены, обычный режим' : `${result.output || result.error}`,
          result.success ? 'success' : 'error',
        )
        dispatch({ type: 'SET_SERVICE_STATUS', status: result.success ? 'stopped' : 'running' })
      }
      window.dispatchEvent(new CustomEvent('xkeen-refresh-status'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Ошибка управления сервисом', 'error')
      window.dispatchEvent(new CustomEvent('xkeen-refresh-status'))
    }
  }

  const currentTheme = settings.theme === 'oled' ? 'oled' : 'dark'

  const generalFields = (
    <FieldGroup className="gap-0!">
      <Field orientation="horizontal" className="px-0 py-3">
        <FieldContent>
          <FieldLabel htmlFor={embedded ? 'panel-theme' : 'theme'}>Тема приложения</FieldLabel>
          <FieldDescription>Тёмная или OLED</FieldDescription>
        </FieldContent>
        <select
          id={embedded ? 'panel-theme' : 'theme'}
          value={currentTheme}
          className="bg-input-background border-input rounded-md border px-3 py-2 text-sm"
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
      </Field>
      <Separator />
      <Field orientation="horizontal" className="px-0 py-3">
        <FieldContent>
          <FieldLabel htmlFor={embedded ? 'panel-font' : 'font-family'}>Шрифт</FieldLabel>
          <FieldDescription>Основной шрифт интерфейса</FieldDescription>
        </FieldContent>
        <select
          id={embedded ? 'panel-font' : 'font-family'}
          value={font}
          className="bg-input-background border-input rounded-md border px-3 py-2 text-sm"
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
      </Field>
      <Separator />
      <AuthSettingsField authEnabled={settings.authEnabled} onToggle={toggleAuth} showToast={showToast} />
      <Separator />
      <Field orientation="horizontal" className="px-0 py-3">
        <FieldContent>
          <FieldLabel htmlFor={embedded ? 'panel-timezone' : 'timezone'}>Часовой пояс</FieldLabel>
          <FieldDescription>Время в записях журнала</FieldDescription>
        </FieldContent>
        <select
          id={embedded ? 'panel-timezone' : 'timezone'}
          value={settings.timezone}
          className="bg-input-background border-input rounded-md border px-3 py-2 text-sm"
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
      </Field>
    </FieldGroup>
  )

  if (embedded) {
    const statusLabel =
      serviceStatus === 'running' ? 'Сервис запущен' : serviceStatus === 'stopped' ? 'Сервис остановлен' : pendingText || 'Загрузка...'

    return (
      <div className="flex min-h-[calc(100dvh-84px)] flex-col gap-3">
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

          {settings.authEnabled && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void fetch('/api/auth/logout', { method: 'POST' }).finally(() => window.location.reload())}
            >
              <IconLogout size={16} />
              Выйти
            </Button>
          )}
        </section>

        <div className="grid flex-1 gap-3 lg:grid-cols-2">
          <div className="flex flex-col gap-3">
            <section className="border-border bg-card flex flex-col rounded-xl border p-5">
              <h2 className="mb-2 flex items-center gap-2 text-ui-section font-semibold">
                <IconSettings size={18} className="text-primary" />
                Настройки панели
              </h2>
              {generalFields}
            </section>

            <SystemResourcesCard />
          </div>

          <div className="flex flex-col gap-3">
            <section className="border-border bg-card rounded-xl border p-5">
              <h2 className="mb-3 flex items-center gap-2 text-ui-section font-semibold">
                <IconCpu size={18} className="text-primary" />
                Обновление ядер
              </h2>
              <div className="divide-border/60 divide-y">
                {[
                  { id: 'xray' as const, label: 'Xray', badgeClass: 'border-sky-500/35 bg-sky-500/15 text-sky-700 dark:text-sky-400' },
                  { id: 'mihomo' as const, label: 'Mihomo', badgeClass: 'border-violet-500/35 bg-violet-500/15 text-violet-700 dark:text-violet-300' },
                ].map((core) => {
                  const isActive = currentCore === core.id
                  const isInstalled = availableCores.includes(core.id)
                  const ver = coreVersions[core.id]
                  return (
                    <div key={core.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-0">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={cn('rounded-md border px-2 py-0.5 text-xs font-medium', core.badgeClass)}>
                            {core.label}
                          </span>
                          {isActive && <Badge variant="emerald">Активно</Badge>}
                          {!isInstalled && <Badge variant="secondary">Не установлено</Badge>}
                        </div>
                        <div className="text-muted-foreground mt-1 text-sm">
                          {isInstalled ? ver || 'Установлено' : 'Доступно к установке'}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          dispatchModal({ type: 'SET_UPDATE_MODAL_CORE', core: core.id })
                          dispatchModal({ type: 'SHOW_MODAL', modal: 'showUpdateModal', show: true })
                        }}
                      >
                        <IconDownload size={15} />
                        {isInstalled ? 'Обновить' : 'Установить'}
                      </Button>
                    </div>
                  )
                })}
              </div>
            </section>

            <section className="border-border bg-card flex flex-1 flex-col rounded-xl border p-5">
              <h2 className="mb-3 flex items-center gap-2 text-ui-section font-semibold">
                <IconHistory size={18} className="text-primary" />
                Журнал входов
              </h2>
              <div className="flex-1">
                <AccessJournal />
              </div>
            </section>
          </div>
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

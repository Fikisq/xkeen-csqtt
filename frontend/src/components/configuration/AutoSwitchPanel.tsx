import { useEffect, useState } from 'react'
import {
  IconArrowBackUp,
  IconArrowRight,
  IconEdit,
  IconPlus,
  IconRefresh,
  IconRouter,
  IconShieldCheck,
  IconTrash,
  IconWorld,
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ProtocolName } from '@/components/configuration/ProtocolName'
import { apiCall } from '@/lib/api'
import { useAppActions } from '@/lib/store'
import { cn } from '@/lib/utils'

type Settings = {
  ruleOverrideMode: 'all' | 'keep-custom'
  switchScope: {deviceRules:boolean; keepDirect:boolean}
  enabled: boolean
  target: 'csqtt' | 'wdtt-plus'
  intervalSeconds: number
  foreignUrls: string[]
  whitelistUrls: string[]
}
type Probe = { url: string; ok: boolean; code: number; ms: number }
type Data = {
  success: boolean
  error?: string
  settings: Settings
  core: string
  fallbackActive: boolean
  snapshotError?: string
  status: {
    phase?: string
    lastChecked?: number
    failures?: number
    recoveries?: number
    error?: string
    foreign?: Probe[]
    whitelist?: Probe[]
    reserve?: Probe[]
    dryRun?: boolean
  }
}

const TARGETS: Array<{ id: Settings['target']; label: string }> = [
  { id: 'csqtt', label: 'CSQTT' },
  { id: 'wdtt-plus', label: 'WDTT Plus' },
]

const INTERVAL_PRESETS = [
  { seconds: 60, label: '1 мин' },
  { seconds: 300, label: '5 мин' },
  { seconds: 900, label: '15 мин' },
  { seconds: 1800, label: '30 мин' },
]

const phases: Record<string, string> = {
  waiting: 'Ожидание',
  disabled: 'Выключено',
  monitoring: 'Белые списки не активны',
  suspected: 'Возможен режим БС',
  fallback: 'Введены белые списки',
  uncertain: 'Доступ нестабилен',
  error: 'Нужна проверка',
}

const host = (url: string) => {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

const formatShortTime = (value?: number) =>
  value
    ? new Date(value * 1000).toLocaleTimeString('ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : 'Не проверялось'

const formatFullTime = (value?: number) =>
  value
    ? new Date(value * 1000)
        .toLocaleString('ru-RU', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
        .replace(',', '')
    : 'Ещё не проверяли'

function avgLatency(rows?: Probe[]) {
  const valid = (rows || []).filter((r) => r.ok && typeof r.ms === 'number')
  if (!valid.length) return '—'
  const avg = Math.round(valid.reduce((acc, r) => acc + r.ms, 0) / valid.length)
  return `~${avg} мс`
}

export function AutoSwitchPanel({ onDirty }: { onDirty?: (dirty: boolean) => void } = {}) {
  const { showToast } = useAppActions()
  const [data, setData] = useState<Data | null>(null)
  const [draft, setDraft] = useState<Settings | null>(null)
  const [dirty, setDirty] = useState(false)
  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])
  const [busy, setBusy] = useState('')
  const [editingGroup, setEditingGroup] = useState<null | 'foreignUrls' | 'whitelistUrls'>(null)
  const [customInterval, setCustomInterval] = useState(false)
  const [customHours, setCustomHours] = useState('1')
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const refresh = async (reset = false) => {
    const result = await apiCall<Data>('GET', 'autoswitch', undefined, { timeoutMs: 6000 })
    if (!result.success) throw new Error(result.error || 'Не удалось прочитать настройки')
    setData(result)
    setLoadError('')
    if (reset) {
      setDraft(result.settings)
      setDirty(false)
      setEditingGroup(null)
    }
  }

  useEffect(() => {
    let live = true
    const poll = async (initial = false) => {
      try {
        const result = await apiCall<Data>('GET', 'autoswitch', undefined, { timeoutMs: 6000 })
        if (!live) return
        if (!result.success) throw new Error(result.error || 'Не удалось получить состояние')
        setData(result)
        setLoadError('')
        if (initial) {
          setDraft(result.settings)
        }
      } catch (e) {
        if (live) setLoadError(e instanceof Error ? e.message : 'Нет связи с панелью')
      }
    }
    void poll(true)
    const timer = setInterval(() => void poll(), 5000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])

  const edit = (patch: Partial<Settings>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current))
    setDirty(true)
  }

  const act = async (action: 'save' | 'check' | 'restore', enabled?: boolean) => {
    if (!draft) return
    if (action === 'save' && customInterval && (!Number.isInteger(Number(customHours)) || Number(customHours) < 1 || Number(customHours) > 744)) {
      showToast('Введите целое число часов от 1 до 744', 'error')
      return
    }
    setBusy(action)
    setActionError('')
    try {
      const result = await apiCall<{ success: boolean; error?: string }>(
        action === 'save' ? 'PUT' : 'POST',
        action === 'save' ? 'autoswitch' : `autoswitch/${action}`,
        action === 'save' ? { ...draft, enabled: enabled ?? draft.enabled } : {},
        { timeoutMs: action === 'save' ? 120000 : 90000 },
      )
      if (!result.success) throw new Error(result.error || 'Не удалось выполнить действие')
      await refresh(action === 'save')
      showToast(
        action === 'save'
          ? 'Настройки автопереключения сохранены'
          : action === 'restore'
            ? 'Прежние маршруты восстановлены'
            : 'Проверка завершена. Маршруты не изменялись',
      )
    } catch (e) {
      const raw = e instanceof Error ? e.message : 'Ошибка автопереключения'
      const msg = raw.includes('os error 2')
        ? 'Сначала установите ядро (Xray/Mihomo) и конфиг маршрутизации'
        : raw
      setActionError(msg)
      showToast(msg, 'error')
    } finally {
      setBusy('')
    }
  }

  if (!draft || !data) {
    return <div className="text-muted-foreground px-3 py-5 text-sm">{loadError || 'Загрузка автопереключения…'}</div>
  }

  const scope = draft.switchScope ?? { deviceRules: true, keepDirect: false }
  const enabled = data.settings.enabled
  const active = data.fallbackActive
  const phase =
    !enabled && !active
      ? 'disabled'
      : loadError || data.status.error || data.snapshotError
        ? 'error'
        : active
          ? 'fallback'
          : !data.status.lastChecked
            ? 'waiting'
            : data.status.phase || 'monitoring'

  const statusTone =
    phase === 'disabled' || phase === 'waiting'
      ? 'bg-muted text-muted-foreground'
      : phase === 'monitoring'
        ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
        : phase === 'error'
          ? 'bg-destructive/15 text-destructive'
          : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'

  const isXray = data.core === 'xray'
  const coreLabel = isXray ? 'Xray' : 'Mihomo'
  const coreBadgeClass = isXray
    ? 'border-sky-500/35 bg-sky-500/15 text-sky-700 dark:text-sky-400'
    : 'border-violet-500/35 bg-violet-500/15 text-violet-700 dark:text-violet-300'
  const coreBoxActiveClass = isXray
    ? 'border-sky-500/40 bg-sky-500/10'
    : 'border-violet-500/40 bg-violet-500/10'

  const reserveRows = data.status.reserve
  const reserveOk = reserveRows?.some((r) => r.ok) ?? false
  const reserveTested = Boolean(reserveRows && reserveRows.length > 0)
  const reserveLatency = avgLatency(reserveRows)

  const failures = data.status.failures ?? 0
  const recoveries = data.status.recoveries ?? 0
  const transitionHint =
    !enabled
      ? ''
      : active && recoveries > 0
        ? `Восстановление: ${recoveries}`
        : !active && failures > 0
          ? `Сбоев подряд: ${failures}`
          : ''

  const card = 'rounded-xl border border-border/70 bg-card p-3.5'
  const input =
    'bg-input-background border-input h-8 min-w-0 rounded-lg border px-2.5 text-sm font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
  const presetSeconds = INTERVAL_PRESETS.map((p) => p.seconds)
  const isCustomInterval = customInterval || !presetSeconds.includes(draft.intervalSeconds)

  const foreignOk = data.status.foreign?.filter((r) => r.ok).length ?? 0
  const whitelistOk = data.status.whitelist?.filter((r) => r.ok).length ?? 0

  const groups = [
    {
      key: 'foreignUrls' as const,
      title: 'Зарубежные (EU)',
      icon: IconWorld,
      urls: data.settings.foreignUrls,
      draftUrls: draft.foreignUrls,
      rows: data.status.foreign,
      ok: foreignOk,
      canAddRemove: false,
    },
    {
      key: 'whitelistUrls' as const,
      title: 'Белый список (РФ)',
      icon: IconShieldCheck,
      urls: data.settings.whitelistUrls,
      draftUrls: draft.whitelistUrls,
      rows: data.status.whitelist,
      ok: whitelistOk,
      canAddRemove: true,
    },
  ]

  return (
    <div className="flex flex-col gap-3 text-ui md:min-h-[calc(100dvh-24px)]">
      {(actionError || loadError || data.status.error || data.snapshotError) && (
        <p role="alert" className="text-destructive rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-2.5 text-sm">
          {actionError || loadError || data.snapshotError || data.status.error}
        </p>
      )}

      {/* Top Control + Compact Route Flow */}
      <section className={cn(card, 'space-y-2.5 p-3.5')}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Switch
                checked={enabled}
                disabled={!!busy}
                aria-label="Переключить автопереключение"
                className={cn(active && 'data-checked:bg-amber-500')}
                onCheckedChange={(checked) => void act('save', checked)}
              />
              <h3 className="text-ui-section font-semibold">Автопереключение</h3>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground text-sm">Резерв:</span>
              <div
                role="radiogroup"
                aria-label="Резервный канал"
                className="border-border/70 bg-input-background inline-flex items-center gap-0.5 rounded-lg border p-0.5"
              >
                {TARGETS.map((item) => {
                  const selected = draft.target === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={!!busy || active}
                      onClick={() => edit({ target: item.id })}
                      className={cn(
                        'inline-flex cursor-pointer items-center rounded-md px-2.5 py-1 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                        selected ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <ProtocolName name={item.label} />
                    </button>
                  )
                })}
              </div>
              {reserveTested && (
                <span
                  title="Проверка резервного канала"
                  className={cn(
                    'font-mono text-xs tabular-nums',
                    reserveOk ? 'text-sky-600 dark:text-sky-400' : 'text-destructive',
                  )}
                >
                  {reserveOk ? reserveLatency : 'нет ответа'}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground text-sm">Интервал:</span>
              <select
                aria-label="Интервал автопроверки"
                disabled={!!busy}
                value={isCustomInterval ? 'custom' : String(draft.intervalSeconds)}
                onChange={(e) => {
                  if (e.target.value === 'custom') {
                    const hours = draft.intervalSeconds % 3600 === 0 && draft.intervalSeconds >= 3600 ? draft.intervalSeconds / 3600 : 1
                    setCustomHours(String(hours))
                    setCustomInterval(true)
                    edit({ intervalSeconds: hours * 3600 })
                  } else {
                    setCustomInterval(false)
                    edit({ intervalSeconds: Number(e.target.value) })
                  }
                }}
                className="bg-input-background border-border/70 h-8.5 rounded-lg border px-2.5 text-sm font-medium"
              >
                {INTERVAL_PRESETS.map((preset) => (
                  <option key={preset.seconds} value={String(preset.seconds)}>
                    {preset.label}
                  </option>
                ))}
                <option value="custom">Свой (часы)</option>
              </select>

              {isCustomInterval && (
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    max={744}
                    step={1}
                    aria-label="Интервал в целых часах"
                    className={cn(input, 'h-8.5 w-16 px-2 text-center text-sm')}
                    value={customInterval ? customHours : Math.max(1, Math.round(draft.intervalSeconds / 3600))}
                    disabled={!!busy}
                    onChange={(e) => {
                      setCustomInterval(true)
                      setCustomHours(e.target.value)
                      const hours = Number(e.target.value)
                      if (Number.isInteger(hours) && hours >= 1 && hours <= 744) {
                        edit({ intervalSeconds: hours * 3600 })
                      }
                    }}
                  />
                  <span className="text-muted-foreground text-sm">ч</span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {dirty && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() => {
                    setCustomInterval(false)
                    void refresh(true)
                  }}
                >
                  Отменить
                </Button>
                <Button size="sm" disabled={!!busy} onClick={() => void act('save')}>
                  Сохранить
                </Button>
              </>
            )}

            {active && (
              <Button
                size="sm"
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-amber-600 hover:bg-amber-500/15 dark:text-amber-400"
                disabled={!!busy}
                onClick={() => void act('restore')}
              >
                <IconArrowBackUp size={15} />
                Вернуть
              </Button>
            )}

            <Button
              size="sm"
              disabled={!!busy || dirty}
              title="Проверить доступность без смены маршрутов"
              onClick={() => void act('check')}
            >
              <IconRefresh size={15} className={cn(busy === 'check' && 'animate-spin')} />
              {busy === 'check' ? 'Проверяем…' : 'Проверить'}
            </Button>
          </div>
        </div>

        {/* Compact Horizontal Flow Strip */}
        <div className="flex flex-wrap items-center gap-2">
          {/* 1. Роутер */}
          <div
            title={`Последняя проверка: ${formatFullTime(data.status.lastChecked)}`}
            className={cn(
              'flex items-center gap-2 rounded-lg border border-border/70 bg-input-background/70 px-3 py-2 transition-opacity',
              !enabled && !active && 'opacity-60',
            )}
          >
            <IconRouter size={16} className="text-muted-foreground shrink-0" />
            <span className="text-sm font-medium text-foreground">Роутер</span>
            <span className="text-muted-foreground font-mono text-xs tabular-nums">
              {formatShortTime(data.status.lastChecked)}
            </span>
          </div>

          <IconArrowRight size={15} className="text-muted-foreground/60 hidden shrink-0 sm:block" />

          {/* 2. Статус БС */}
          <div
            className={cn(
              'flex items-center gap-2 rounded-lg border px-3 py-2 transition-colors',
              active
                ? 'border-amber-500/45 bg-amber-500/10'
                : phase === 'monitoring'
                  ? 'border-sky-500/35 bg-sky-500/5'
                  : 'border-border/70 bg-input-background/70',
            )}
          >
            <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium', statusTone)}>
              <span className="size-1.5 rounded-full bg-current" />
              {phases[phase]}
            </span>
            {transitionHint && <span className="text-muted-foreground text-xs font-medium">{transitionHint}</span>}
          </div>

          <IconArrowRight size={15} className="text-muted-foreground/60 hidden shrink-0 sm:block" />

          {/* 3. Что реально работает прямо сейчас (только ОДИН активный узел) */}
          {active ? (
            <div className="flex items-center gap-2 rounded-lg border border-amber-500/45 bg-amber-500/10 px-3 py-1.5">
              <span className="inline-flex items-center rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-600 dark:text-amber-300">
                <ProtocolName name={TARGETS.find((t) => t.id === data.settings.target)?.label || 'CSQTT'} />
              </span>
              <span className="text-amber-600 dark:text-amber-400 text-xs font-medium">Работает сейчас</span>
            </div>
          ) : (
            <div className={cn('flex items-center gap-2 rounded-lg border px-3 py-1.5', coreBoxActiveClass)}>
              <span className={cn('inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold', coreBadgeClass)}>
                {coreLabel}
              </span>
              <span className="text-sky-600 dark:text-sky-400 text-xs font-medium">Работает сейчас</span>
            </div>
          )}
        </div>
      </section>

      {/* Full-width 2-Column Domains with Inline Editing */}
      <div className="grid gap-3 md:grid-cols-2">
        {groups.map((group) => {
          const Icon = group.icon
          const isEditing = editingGroup === group.key
          const allOk = group.ok === group.urls.length && group.urls.length > 0

          return (
            <section key={group.key} className={cn(card, 'flex min-w-0 flex-col space-y-3')}>
              <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <Icon size={16} className="text-muted-foreground shrink-0" />
                  <h4 className="truncate text-sm font-semibold">{group.title}</h4>
                  <span
                    className={cn(
                      'font-mono text-xs font-semibold tabular-nums',
                      !data.status.lastChecked ? 'text-muted-foreground' : allOk ? 'text-sky-600 dark:text-sky-400' : 'text-amber-600 dark:text-amber-400',
                    )}
                  >
                    {group.ok}/{group.urls.length}
                  </span>
                  <span className="text-muted-foreground font-mono text-xs tabular-nums">{avgLatency(group.rows)}</span>
                </div>

                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  disabled={!!busy}
                  onClick={() => setEditingGroup(isEditing ? null : group.key)}
                >
                  <IconEdit size={14} />
                  {isEditing ? 'Готово' : 'Изменить'}
                </Button>
              </div>

              {!isEditing ? (
                <>
                  <div
                    className="grid gap-1"
                    style={{ gridTemplateColumns: `repeat(${Math.max(1, group.urls.length)}, minmax(0, 1fr))` }}
                  >
                    {group.urls.map((url) => {
                      const res = group.rows?.find((r) => r.url === url)
                      return (
                        <div
                          key={url}
                          title={`${host(url)}: ${!res ? 'ожидание' : res.ok ? `${res.ms} мс` : 'ошибка'}`}
                          className={cn(
                            'h-1 rounded-full',
                            !res ? 'bg-muted' : res.ok ? 'bg-sky-500' : 'bg-destructive',
                          )}
                        />
                      )
                    })}
                  </div>

                  <div className="divide-y divide-border/50">
                    {group.urls.map((url) => {
                      const res = group.rows?.find((r) => r.url === url)
                      return (
                        <div key={url} className="flex items-center justify-between gap-3 py-1.5 first:pt-0.5 last:pb-0">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={cn(
                                'size-1.5 shrink-0 rounded-full',
                                !res ? 'bg-muted-foreground/40' : res.ok ? 'bg-sky-500' : 'bg-destructive',
                              )}
                            />
                            <span className="truncate text-[15px] font-medium text-foreground" title={url}>
                              {host(url)}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-3 font-mono text-sm tabular-nums">
                            {res?.ok && res.code ? (
                              <span className="text-muted-foreground">HTTP {res.code}</span>
                            ) : null}
                            <span
                              className={cn(
                                'min-w-[58px] text-right font-medium',
                                !res ? 'text-muted-foreground' : res.ok ? 'text-sky-600 dark:text-sky-400' : 'text-destructive',
                              )}
                            >
                              {!res ? '—' : res.ok ? `${res.ms} мс` : res.code ? `HTTP ${res.code}` : 'нет ответа'}
                            </span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </>
              ) : (
                <div className="space-y-2">
                  {group.draftUrls.map((url, index) => (
                    <div
                      key={index}
                      className="flex items-center gap-1.5 rounded-lg border border-border/70 bg-input-background px-2.5 focus-within:border-ring"
                    >
                      <input
                        aria-label={`${group.title} ${index + 1}`}
                        className="h-8 min-w-0 w-full border-0 bg-transparent text-sm font-normal outline-none disabled:opacity-50"
                        value={url}
                        placeholder="https://example.com/"
                        type="url"
                        spellCheck={false}
                        autoCapitalize="none"
                        disabled={!!busy}
                        onChange={(e) =>
                          edit({
                            [group.key]: group.draftUrls.map((val, i) => (i === index ? e.target.value : val)),
                          })
                        }
                      />
                      {group.canAddRemove && group.draftUrls.length > 1 && (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={`Удалить ${group.title} ${index + 1}`}
                          disabled={!!busy}
                          onClick={() =>
                            edit({
                              [group.key]: group.draftUrls.filter((_, i) => i !== index),
                            })
                          }
                        >
                          <IconTrash size={14} />
                        </Button>
                      )}
                    </div>
                  ))}
                  {group.canAddRemove && group.draftUrls.length < 6 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      disabled={!!busy}
                      onClick={() => edit({ [group.key]: [...group.draftUrls, ''] })}
                    >
                      <IconPlus size={14} />
                      Добавить домен
                    </Button>
                  )}
                </div>
              )}
            </section>
          )
        })}
      </div>

      {/* Bottom section: Compact AutoSwitch settings */}
      <section className="border-border bg-card flex flex-1 flex-col gap-1.5 rounded-xl border p-3.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-base font-semibold">
            <IconShieldCheck size={17} className="text-primary" />
            Настройки переключения
          </h3>
          <span className="text-muted-foreground text-xs">
            {data.core.toUpperCase()} → {draft.target.toUpperCase()}
          </span>
        </div>

        <div className="divide-border/40 divide-y">
          <div className="flex flex-wrap items-center justify-between gap-3 py-2 first:pt-0.5">
            <div className="min-w-0">
              <div className="text-sm font-medium text-foreground">
                Поведение правил {data.core === 'mihomo' ? 'Mihomo' : 'Xray'}
              </div>
              <div className="text-muted-foreground text-xs">
                Перенаправить весь зарубежный трафик через {draft.target.toUpperCase()} или оставить выборочные правила
              </div>
            </div>
            <div className="border-border bg-input-background inline-flex shrink-0 items-center gap-0.5 rounded-lg border p-0.5 text-xs">
              <button
                type="button"
                disabled={!!busy || !draft.switchScope}
                onClick={() => edit({ruleOverrideMode:'all'})}
                className={cn(
                  'cursor-pointer rounded-md px-2.5 py-1.5 font-medium transition-colors',
                  (draft.ruleOverrideMode ?? 'all') === 'all'
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                Всё через резерв
              </button>
              <button
                type="button"
                disabled={!!busy || !draft.switchScope}
                onClick={() => edit({ruleOverrideMode:'keep-custom'})}
                className={cn(
                  'cursor-pointer rounded-md px-2.5 py-1.5 font-medium transition-colors',
                  draft.ruleOverrideMode === 'keep-custom'
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                Сохранить выборочную
              </button>
            </div>
          </div>

          <div className="grid gap-3 pt-2.5 sm:grid-cols-2">
            <div className="bg-input-background/45 flex items-center justify-between gap-3 rounded-lg px-3 py-2">
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">Устройства с отдельными правилами</div>
                <div className="text-muted-foreground text-xs">Применять резерв к правилам выбранных устройств</div>
              </div>
              <Switch
                disabled={!!busy || !draft.switchScope}
                checked={scope.deviceRules}
                onCheckedChange={(checked) => edit({switchScope:{...scope, deviceRules:checked}})}
                aria-label="Устройства с отдельными правилами"
              />
            </div>

            <div className="bg-input-background/45 flex items-center justify-between gap-3 rounded-lg px-3 py-2">
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">Не трогать «direct» и «blocked»</div>
                <div className="text-muted-foreground text-xs">Оставить российские домены и блок рекламы как есть</div>
              </div>
              <Switch
                disabled={!!busy || !draft.switchScope}
                checked={scope.keepDirect}
                onCheckedChange={(checked) => edit({switchScope:{...scope, keepDirect:checked}})}
                aria-label="Не трогать direct и blocked"
              />
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

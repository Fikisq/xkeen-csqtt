import { useEffect, useState } from 'react'
import {
  IconArrowBackUp,
  IconCheck,
  IconPlus,
  IconPower,
  IconRefresh,
  IconShieldCheck,
  IconTrash,
  IconWorld,
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { ProtocolName } from '@/components/configuration/ProtocolName'
import { apiCall } from '@/lib/api'
import { useAppActions } from '@/lib/store'
import { cn } from '@/lib/utils'

type Settings = {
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

type DomainsView = 'columns' | 'table'

const VIEW_KEY = 'xkeen_autoswitch_domains_view'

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
  monitoring: 'Обычный доступ',
  suspected: 'Возможен режим БС',
  fallback: 'Резерв активен',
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

const formatTime = (value?: number) =>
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

function DomainsEditor({
  draft,
  busy,
  edit,
}: {
  draft: Settings
  busy: string
  edit: (patch: Partial<Settings>) => void
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {(['foreignUrls', 'whitelistUrls'] as const).map((key) => (
        <fieldset key={key} className="min-w-0">
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {key === 'foreignUrls' ? 'Зарубежные (EU)' : 'Белый список (РФ)'}
          </legend>
          <div className="space-y-2">
            {draft[key].map((url, index) => (
              <div key={index} className="flex items-center gap-2 rounded-lg border border-border/70 bg-input-background px-2.5 focus-within:border-ring">
                <input
                  aria-label={`${key === 'foreignUrls' ? 'EU' : 'РФ'} ${index + 1}`}
                  className="h-9 min-w-0 w-full border-0 bg-transparent text-sm font-normal outline-none disabled:opacity-50"
                  value={url}
                  placeholder="https://example.com/"
                  type="url"
                  spellCheck={false}
                  autoCapitalize="none"
                  disabled={!!busy}
                  onChange={(e) => edit({ [key]: draft[key].map((value, i) => (i === index ? e.target.value : value)) })}
                />
                {key === 'whitelistUrls' && draft[key].length > 1 && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Удалить РФ ${index + 1}`}
                    disabled={!!busy}
                    onClick={() => edit({ whitelistUrls: draft.whitelistUrls.filter((_, i) => i !== index) })}
                  >
                    <IconTrash size={15} />
                  </Button>
                )}
              </div>
            ))}
            {key === 'whitelistUrls' && draft.whitelistUrls.length < 6 && (
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => edit({ whitelistUrls: [...draft.whitelistUrls, ''] })}>
                <IconPlus size={15} /> Добавить домен
              </Button>
            )}
          </div>
        </fieldset>
      ))}
    </div>
  )
}

export function AutoSwitchPanel() {
  const { showToast } = useAppActions()
  const [domainsView, setDomainsView] = useState<DomainsView>(() => {
    try {
      const saved = window.localStorage.getItem(VIEW_KEY)
      return saved === 'table' ? 'table' : 'columns'
    } catch {
      return 'columns'
    }
  })
  const [data, setData] = useState<Data | null>(null)
  const [draft, setDraft] = useState<Settings | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState('')
  const [showDomains, setShowDomains] = useState(false)
  const [customInterval, setCustomInterval] = useState(false)
  const [customHours, setCustomHours] = useState('1')
  const [loadError, setLoadError] = useState('')

  const switchView = (next: DomainsView) => {
    setDomainsView(next)
    try {
      window.localStorage.setItem(VIEW_KEY, next)
    } catch {}
  }

  const refresh = async (reset = false) => {
    const result = await apiCall<Data>('GET', 'autoswitch', undefined, { timeoutMs: 6000 })
    if (!result.success) throw new Error(result.error || 'Не удалось прочитать настройки')
    setData(result)
    setLoadError('')
    if (reset) {
      setDraft(result.settings)
      setDirty(false)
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
      showToast(e instanceof Error ? e.message : 'Ошибка автопереключения', 'error')
    } finally {
      setBusy('')
    }
  }

  if (!draft || !data) {
    return <div className="text-muted-foreground px-3 py-5 text-sm">{loadError || 'Загрузка автопереключения…'}</div>
  }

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
    phase === 'disabled'
      ? 'bg-muted text-muted-foreground'
      : phase === 'monitoring'
        ? 'bg-emerald-500/15 text-emerald-500'
        : phase === 'error'
          ? 'bg-destructive/15 text-destructive'
          : 'bg-amber-500/15 text-amber-500'

  const card = 'rounded-xl border border-border/70 bg-card p-4'
  const input =
    'bg-input-background border-input h-9 min-w-0 rounded-lg border px-2.5 text-sm font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
  const presetSeconds = INTERVAL_PRESETS.map((p) => p.seconds)
  const isCustomInterval = customInterval || !presetSeconds.includes(draft.intervalSeconds)

  const saveBar = dirty && (
    <div className="flex items-center gap-2">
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
    </div>
  )

  const foreignOk = data.status.foreign?.filter((r) => r.ok).length ?? 0
  const whitelistOk = data.status.whitelist?.filter((r) => r.ok).length ?? 0

  const groups = [
    {
      key: 'eu' as const,
      title: 'Зарубежные (EU)',
      short: 'EU',
      icon: IconWorld,
      urls: data.settings.foreignUrls,
      rows: data.status.foreign,
      ok: foreignOk,
    },
    {
      key: 'ru' as const,
      title: 'Белый список (РФ)',
      short: 'РФ',
      icon: IconShieldCheck,
      urls: data.settings.whitelistUrls,
      rows: data.status.whitelist,
      ok: whitelistOk,
    },
  ]

  const allTableRows = groups.flatMap((group) =>
    group.urls.map((url) => ({
      url,
      group: group.short,
      res: group.rows?.find((r) => r.url === url),
    })),
  )

  return (
    <div className="space-y-3 text-ui">
      {(loadError || data.status.error || data.snapshotError) && (
        <p role="alert" className="text-destructive rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm">
          {loadError || data.snapshotError || data.status.error}
        </p>
      )}

      <div className="grid gap-3 lg:min-h-[calc(100dvh-84px)] lg:grid-cols-[380px_minmax(0,1fr)]">
        {/* Left Control Deck */}
        <aside className={cn(card, 'flex flex-col justify-between gap-4')}>
          <div className="space-y-4">
            <button
              type="button"
              disabled={!!busy}
              aria-pressed={enabled}
              aria-label="Переключить автопереключение"
              onClick={() => void act('save', !enabled)}
              className={cn(
                'flex min-h-[84px] w-full cursor-pointer items-center gap-3.5 rounded-xl border px-4 py-3 text-left transition-all disabled:cursor-not-allowed disabled:opacity-60',
                enabled
                  ? active
                    ? 'border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/15'
                    : 'border-emerald-500/50 bg-emerald-500/10 hover:bg-emerald-500/15'
                  : 'border-border/80 bg-input-background/80 hover:border-border hover:bg-input-background',
              )}
            >
              <span
                className={cn(
                  'flex size-12 shrink-0 items-center justify-center rounded-full border transition-colors',
                  enabled
                    ? active
                      ? 'border-amber-500/40 bg-amber-500/20 text-amber-500'
                      : 'border-emerald-500/40 bg-emerald-500/20 text-emerald-500'
                    : 'border-border bg-card text-muted-foreground',
                )}
              >
                <IconPower size={24} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-base font-semibold leading-tight text-foreground">
                  {enabled ? 'Включено' : 'Выключено'}
                </div>
                <span className={cn('mt-1 inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium', statusTone)}>
                  <span className="size-1.5 rounded-full bg-current" />
                  {phases[phase]}
                </span>
              </div>
            </button>

            <div className="space-y-2 border-t border-border/60 pt-3">
              <div className="text-muted-foreground text-sm">Резервный канал</div>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Резервный выход">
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
                        'flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-all disabled:cursor-not-allowed disabled:opacity-60',
                        selected
                          ? 'border-primary/60 bg-primary/10'
                          : 'border-border/70 bg-input-background/60 hover:border-border hover:bg-input-background',
                      )}
                    >
                      <span className="flex min-w-0 items-center truncate text-sm font-semibold text-foreground">
                        <ProtocolName name={item.label} />
                      </span>
                      <span
                        className={cn(
                          'flex size-5 shrink-0 items-center justify-center rounded-full border',
                          selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border/80 bg-transparent text-transparent',
                        )}
                      >
                        <IconCheck size={12} />
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="space-y-2 border-t border-border/60 pt-3">
              <div className="text-muted-foreground text-sm">Интервал проверки</div>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Интервал проверки">
                {INTERVAL_PRESETS.map((preset) => {
                  const selected = !isCustomInterval && draft.intervalSeconds === preset.seconds
                  return (
                    <Button
                      key={preset.seconds}
                      type="button"
                      size="sm"
                      disabled={!!busy}
                      variant={selected ? 'default' : 'outline'}
                      onClick={() => {
                        setCustomInterval(false)
                        edit({ intervalSeconds: preset.seconds })
                      }}
                    >
                      {preset.label}
                    </Button>
                  )
                })}
                <Button
                  type="button"
                  size="sm"
                  disabled={!!busy}
                  variant={isCustomInterval ? 'default' : 'outline'}
                  onClick={() => {
                    setCustomInterval(true)
                    const hours = draft.intervalSeconds % 3600 === 0 && draft.intervalSeconds >= 3600 ? draft.intervalSeconds / 3600 : 1
                    setCustomHours(String(hours))
                    edit({ intervalSeconds: hours * 3600 })
                  }}
                >
                  Свой
                </Button>
                {isCustomInterval && (
                  <div className="flex items-center gap-1.5 pl-1">
                    <input
                      type="number"
                      min={1}
                      max={744}
                      step={1}
                      aria-label="Интервал в целых часах"
                      className={cn(input, 'w-16')}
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

            {saveBar}
          </div>

          <div className="space-y-2.5 border-t border-border/60 pt-3">
            <div className="grid grid-cols-2 gap-2">
              <Button size="sm" disabled={!!busy || dirty} onClick={() => void act('check')}>
                <IconRefresh size={15} className={cn(busy === 'check' && 'animate-spin')} />
                {busy === 'check' ? 'Проверяем…' : 'Проверить'}
              </Button>
              <Button size="sm" variant="outline" aria-expanded={showDomains} onClick={() => setShowDomains((v) => !v)}>
                <IconWorld size={15} />
                Домены
              </Button>
              {active && (
                <Button className="col-span-2" size="sm" variant="outline" disabled={!!busy} onClick={() => void act('restore')}>
                  <IconArrowBackUp size={15} />
                  Вернуть обычные маршруты
                </Button>
              )}
            </div>
            <div className="text-muted-foreground flex items-center justify-between text-xs">
              <span>Ядро: {data.core === 'xray' ? 'Xray' : 'Mihomo'}</span>
              <span>{formatTime(data.status.lastChecked)}</span>
            </div>
          </div>
        </aside>

        {/* Right Panel */}
        <div className="flex min-w-0 flex-col gap-3">
          {showDomains && (
            <section className={card}>
              <DomainsEditor draft={draft} busy={busy} edit={edit} />
            </section>
          )}

          <section className={cn(card, 'flex flex-1 flex-col space-y-4')}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3">
              <div>
                <h3 className="text-ui-section font-semibold">Проверка доступности</h3>
                <div className="text-muted-foreground mt-0.5 text-xs">
                  {active ? 'Активен резервный канал' : 'Обычные маршруты'} · EU {foreignOk}/{data.settings.foreignUrls.length} · РФ {whitelistOk}/{data.settings.whitelistUrls.length}
                </div>
              </div>

              <div
                role="tablist"
                aria-label="Вид списка доменов"
                className="border-border/70 bg-input-background inline-flex gap-1 rounded-lg border p-1"
              >
                <Button
                  role="tab"
                  size="sm"
                  aria-selected={domainsView === 'columns'}
                  variant={domainsView === 'columns' ? 'default' : 'ghost'}
                  onClick={() => switchView('columns')}
                >
                  Колонки
                </Button>
                <Button
                  role="tab"
                  size="sm"
                  aria-selected={domainsView === 'table'}
                  variant={domainsView === 'table' ? 'default' : 'ghost'}
                  onClick={() => switchView('table')}
                >
                  Таблица
                </Button>
              </div>
            </div>

            {domainsView === 'columns' ? (
              <div className="grid gap-6 md:grid-cols-2">
                {groups.map((group) => {
                  const Icon = group.icon
                  return (
                    <div key={group.key} className="min-w-0 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-semibold">
                          <Icon size={17} className="text-muted-foreground" />
                          <span>{group.title}</span>
                        </div>
                        <div className="flex items-center gap-2 font-mono text-sm tabular-nums">
                          <span className="text-muted-foreground">{avgLatency(group.rows)}</span>
                          <span className="font-semibold text-emerald-500">
                            {group.ok}/{group.urls.length}
                          </span>
                        </div>
                      </div>

                      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.max(1, group.urls.length)}, minmax(0, 1fr))` }}>
                        {group.urls.map((url) => {
                          const res = group.rows?.find((r) => r.url === url)
                          return (
                            <div
                              key={url}
                              title={`${host(url)}: ${!res ? 'ожидание' : res.ok ? `${res.ms} мс` : 'ошибка'}`}
                              className={cn('h-1.5 rounded-full', !res ? 'bg-muted' : res.ok ? 'bg-emerald-500' : 'bg-destructive')}
                            />
                          )
                        })}
                      </div>

                      <div className="divide-y divide-border/50">
                        {group.urls.map((url) => {
                          const res = group.rows?.find((r) => r.url === url)
                          return (
                            <div key={url} className="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0">
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span
                                  className={cn(
                                    'size-2 shrink-0 rounded-full',
                                    !res ? 'bg-muted-foreground/40' : res.ok ? 'bg-emerald-500' : 'bg-destructive',
                                  )}
                                />
                                <span className="truncate text-base" title={url}>
                                  {host(url)}
                                </span>
                              </div>
                              <span
                                className={cn(
                                  'shrink-0 font-mono text-sm tabular-nums',
                                  !res ? 'text-muted-foreground' : res.ok ? 'text-emerald-500' : 'text-destructive',
                                )}
                              >
                                {!res ? 'ожидание' : res.ok ? `${res.ms} мс` : res.code ? `HTTP ${res.code}` : 'нет ответа'}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="border-border/70 bg-input-background/40 overflow-hidden rounded-lg border">
                <table className="w-full text-left text-ui">
                  <thead className="bg-card/80 text-muted-foreground text-xs uppercase tracking-wide">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Домен</th>
                      <th className="w-24 px-3 py-2.5 font-medium">Группа</th>
                      <th className="w-36 px-3 py-2.5 font-medium">Статус</th>
                      <th className="w-28 px-4 py-2.5 text-right font-medium">Отклик</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {allTableRows.map(({ url, group, res }) => (
                      <tr key={`${group}-${url}`}>
                        <td className="px-4 py-2.5 font-medium">{host(url)}</td>
                        <td className="px-3 py-2.5">
                          <span className="bg-card border-border/70 inline-flex rounded border px-2 py-0.5 text-xs font-medium text-muted-foreground">
                            {group}
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="inline-flex items-center gap-2 text-sm">
                            <span
                              className={cn(
                                'size-2 shrink-0 rounded-full',
                                !res ? 'bg-muted-foreground/40' : res.ok ? 'bg-emerald-500' : 'bg-destructive',
                              )}
                            />
                            <span className={!res ? 'text-muted-foreground' : res.ok ? 'text-foreground' : 'text-destructive'}>
                              {!res ? 'Ожидание' : res.ok ? 'Доступен' : 'Ошибка'}
                            </span>
                          </span>
                        </td>
                        <td
                          className={cn(
                            'px-4 py-2.5 text-right font-mono text-sm tabular-nums',
                            !res ? 'text-muted-foreground' : res.ok ? 'text-emerald-500' : 'text-destructive',
                          )}
                        >
                          {!res ? '—' : res.ok ? `${res.ms} мс` : res.code ? `HTTP ${res.code}` : 'нет'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { apiCall } from '@/lib/api'
import { useAppContext, useSettings } from '@/lib/store'
import { routeLabel } from '@/components/configuration/RouteIcon'
import { IconActivity, IconDevices, IconSearch } from '@tabler/icons-react'
import { parse as parseJsonc } from 'jsonc-parser'
import { baseRuleTag, type RoutingRule } from '@/lib/xrayDeviceRouting'
import { cn } from '@/lib/utils'

interface Result {
  success: boolean; error?: string; dnsAddresses: string[]; dnsError?: string; coreRunning: boolean
  predictions: Array<{ip: string; protocol: string; rule: string; outbound?: string; balancer?: string; uncertain: boolean; unchecked?: string[]}>
  observations: Array<{timestamp: string; protocol: string; destination: string; outbound: string}>
  errors: string[]
}

const QUICK_RESOURCES = ['youtube.com', 'discord.com', 'telegram.org', 'openai.com', 'github.com']

const DIAG_STORAGE_KEY = 'xkeen-mockup-diagnostics-v1'

function loadSavedDiag(): { device?: string; resource?: string; result?: Result | null } | null {
  try {
    const raw = sessionStorage.getItem(DIAG_STORAGE_KEY)
    return raw ? (JSON.parse(raw) as { device?: string; resource?: string; result?: Result | null }) : null
  } catch {
    return null
  }
}

function DiagnosticsBody({
  devices,
  selectedDevice,
  titles,
  active,
}: {
  devices: string[]
  selectedDevice: string
  titles: Record<string, string>
  active: boolean
}) {
  const timezone = useSettings(state => state.timezone)
  const savedDiag = useMemo(() => loadSavedDiag(), [])
  const label = (tag: string) => { const stable = tag.split('-xk-live-')[0]; return titles[stable] || stable }
  const time = (stamp: string) => {
    const parsed = Date.parse(stamp.replaceAll('/', '-').replace(' ', 'T').slice(0, 23) + 'Z')
    return Number.isFinite(parsed) ? new Date(parsed + timezone * 3600000).toISOString().slice(0, 19).replace('T', ' ') : stamp
  }
  const [device, setDevice] = useState(selectedDevice || savedDiag?.device || devices[0] || '')
  const [resource, setResource] = useState(savedDiag?.resource || '')
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<Result | null>(selectedDevice && savedDiag?.device !== selectedDevice ? null : savedDiag?.result ?? null)
  const [error, setError] = useState('')

  useEffect(() => {
    try {
      sessionStorage.setItem(DIAG_STORAGE_KEY, JSON.stringify({ device, resource, result }))
    } catch { /* ignore */ }
  }, [device, resource, result])

  const requestId = useRef(0)
  const initialized = useRef(Boolean(device))
  useEffect(() => {
    if (active && !initialized.current && devices[0]) {
      initialized.current = true
      setDevice(devices[0])
    }
  }, [active, devices])

  function invalidate() {
    initialized.current = true
    requestId.current++
    setPending(false)
    setResult(null)
    setError('')
  }

  async function inspect(targetResource?: string) {
    const query = (targetResource ?? resource).trim()
    if (!device || !query) return
    const id = ++requestId.current
    if (targetResource !== undefined) setResource(targetResource)
    setPending(true); setError(''); setResult(null)
    try {
      const data = await apiCall<Result>('GET', `diagnostics/connections?device=${encodeURIComponent(device)}&resource=${encodeURIComponent(query)}`)
      if (!data.success) throw new Error(data.error || 'Не удалось получить диагностику')
      if (id === requestId.current) setResult(data)
    } catch (error) { if (id === requestId.current) setError(error instanceof Error ? error.message : 'Ошибка диагностики') }
    finally { if (id === requestId.current) setPending(false) }
  }

  return (
    <div className="min-h-0 space-y-4">
      <div className="grid gap-3 sm:grid-cols-[200px_1fr_auto]">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground text-xs font-medium">Устройство (IP)</span>
          <Input value={device} onChange={event => { invalidate(); setDevice(event.target.value) }} list="diagnostic-devices" placeholder="192.168.1.24" />
          <datalist id="diagnostic-devices">{devices.map(ip => <option key={ip} value={ip} />)}</datalist>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground text-xs font-medium">Домен, IP или URL</span>
          <Input
            value={resource}
            onChange={event => { invalidate(); setResource(event.target.value) }}
            onKeyDown={event => { if (event.key === 'Enter' && !pending) void inspect() }}
            placeholder="youtube.com или 93.85.248.110:8080"
          />
        </label>
        <Button className="self-end" disabled={pending || !device || !resource.trim()} onClick={() => void inspect()}>
          <IconSearch size={16} />
          {pending ? 'Проверка…' : 'Показать'}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {devices.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground flex items-center gap-1">
              <IconDevices size={13} /> IP:
            </span>
            {devices.map(ip => (
              <button
                key={ip}
                type="button"
                onClick={() => { invalidate(); setDevice(ip) }}
                className={cn(
                  'cursor-pointer rounded-md border px-2 py-0.5 font-mono transition-colors',
                  device === ip
                    ? 'border-primary/70 bg-primary/15 text-primary font-medium'
                    : 'border-border/70 bg-input-background/60 text-muted-foreground hover:text-foreground'
                )}
              >
                {ip}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">Быстро:</span>
          {QUICK_RESOURCES.map(host => (
            <button
              key={host}
              type="button"
              disabled={pending || !device}
              onClick={() => void inspect(host)}
              className="border-border/70 bg-input-background/60 text-muted-foreground hover:border-primary/60 hover:text-foreground cursor-pointer rounded-md border px-2 py-0.5 font-mono transition-colors disabled:opacity-50"
            >
              {host}
            </button>
          ))}
        </div>
      </div>

      <p className="text-muted-foreground text-sm">
        Откройте ресурс на устройстве, затем нажмите «Показать». Диагностика читает журнал и конфигурацию, соединения от имени устройства не создаёт.
      </p>

      {error && <p role="alert" className="text-destructive text-sm">{error}</p>}

      {result && (
        <div className="space-y-4">
          {!result.coreRunning && <p className="text-amber-500 text-sm">Xray остановлен. Ниже записи предыдущих соединений.</p>}
          <section className="border-border/70 bg-input-background/40 space-y-2 rounded-lg border p-3.5">
            <h3 className="font-medium">DNS роутера</h3>
            <p className="font-mono text-sm break-all">{result.dnsAddresses.join(', ') || result.dnsError || 'Адреса не найдены'}</p>
            <p className="text-muted-foreground text-xs">DNS устройства может вернуть другие адреса. У разных доменов на общем CDN могут совпадать IP.</p>
          </section>
          <section className="space-y-2">
            <h3 className="font-medium">Фактический выход · access.log</h3>
            {!result.observations.length ? (
              <p className="text-muted-foreground text-sm">В последней части журнала совпадений нет. Возможны кеш браузера, другой IP ресурса или обход Xray.</p>
            ) : (
              <div className="border-border/70 overflow-x-auto rounded-lg border">
                <table className="w-full text-left text-sm">
                  <thead className="bg-input-background/60 text-muted-foreground">
                    <tr>{['Время журнала', 'Сеть', 'Назначение', 'Выход'].map(title => <th className="p-2.5 font-medium" key={title}>{title}</th>)}</tr>
                  </thead>
                  <tbody>
                    {result.observations.map((row, index) => (
                      <tr className="border-border/60 border-t" key={index}>
                        <td className="p-2.5 font-mono text-xs whitespace-nowrap">{time(row.timestamp)}</td>
                        <td className="p-2.5">{row.protocol.toUpperCase()}</td>
                        <td className="p-2.5 font-mono text-xs break-all">{row.destination}</td>
                        <td className="p-2.5 font-medium break-all">{label(row.outbound)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className="space-y-2">
            <h3 className="font-medium">Предполагаемое правило</h3>
            <p className="text-muted-foreground text-xs">В журнале нет имени правила. Это расчёт по текущей конфигурации и DNS роутера для входов redirect/tproxy. Неизвестные условия отмечены «?».</p>
            <div className="space-y-1.5">
              {result.predictions.map((row, index) => (
                <div key={index} title={row.unchecked?.join('; ')} className="border-border/70 bg-input-background/40 flex flex-wrap justify-between gap-2 rounded-lg border p-2.5 text-sm">
                  <span className="font-mono text-xs">{row.protocol.toUpperCase()} · {row.ip}</span>
                  <span className="break-all">
                    {row.uncertain ? '? ' : ''}
                    {routeLabel(row.rule.replace(/^device:[^:]+:/, '').replace(/\|(selector|nfqws2|split|bypass)$/, ''))} → <strong>{row.outbound ? label(row.outbound) : row.balancer || 'Не определён'}</strong>
                  </span>
                </div>
              ))}
            </div>
          </section>
          <section className="space-y-2">
            <h3 className="font-medium">Связанные сообщения · error.log</h3>
            <p className="text-muted-foreground text-xs">Поиск по устройству, домену и IP. Сообщения только с идентификатором сессии сюда не попадут.</p>
            {result.errors.length ? (
              <pre className="border-border/70 bg-input-background/60 max-h-52 overflow-auto rounded-lg border p-3 font-mono text-xs whitespace-pre-wrap break-all">{result.errors.join('\n')}</pre>
            ) : (
              <p className="text-muted-foreground text-sm">Совпадающих сообщений нет.</p>
            )}
          </section>
        </div>
      )}
    </div>
  )
}

export function DiagnosticsPanel() {
  const { state } = useAppContext({ includeConfigs: true })
  const { devices, titles } = useMemo(() => {
    const xrayCfg = state.configs.find(c => c.file.endsWith('.json'))
    if (!xrayCfg) return { devices: [] as string[], titles: {} as Record<string, string> }
    try {
      const parsed = parseJsonc(xrayCfg.savedContent)
      const rules: RoutingRule[] = Array.isArray(parsed?.routing?.rules) ? parsed.routing.rules : []
      const deviceSet = new Set<string>()
      for (const rule of rules) {
        const tag = baseRuleTag(rule).replace(/^disabled:/, '')
        if (tag.startsWith('device:')) {
          const ip = tag.split(':')[1]
          if (ip) deviceSet.add(ip)
        }
      }
      const titleMap: Record<string, string> = {}
      for (const out of Array.isArray(parsed?.outbounds) ? parsed.outbounds : []) {
        if (out?.tag) titleMap[out.tag] = out.xkeenDisplayName || out.tag
      }
      return { devices: Array.from(deviceSet), titles: titleMap }
    } catch {
      return { devices: [] as string[], titles: {} as Record<string, string> }
    }
  }, [state.configs])

  return (
    <section className="border-border bg-card flex flex-col rounded-xl border p-5 md:min-h-[calc(100dvh-24px)]">
      <div className="mb-4 flex items-center gap-2">
        <IconActivity size={19} className="text-primary" />
        <h2 className="text-ui-section font-semibold">Диагностика соединений</h2>
      </div>
      <DiagnosticsBody devices={devices} selectedDevice="" titles={titles} active />
    </section>
  )
}

export function ConnectionDiagnostics({open, onOpenChange, devices, selectedDevice, titles}: {open: boolean; onOpenChange: (open: boolean) => void; devices: string[]; selectedDevice: string; titles: Record<string, string>}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex! max-h-[92dvh] max-w-[min(96vw,1000px)]! flex-col overflow-hidden">
        <DialogHeader className="shrink-0"><DialogTitle>Диагностика соединений</DialogTitle></DialogHeader>
        <div className="min-h-0 overflow-y-auto pr-2">
          <DiagnosticsBody key={selectedDevice} devices={devices} selectedDevice={selectedDevice} titles={titles} active={open} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

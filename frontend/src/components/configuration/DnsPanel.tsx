import { useEffect, useMemo, useState } from 'react'
import { IconLock, IconRefresh, IconRouter, IconShieldLock, IconTrash } from '@tabler/icons-react'
import { parse as parseJsonc } from 'jsonc-parser'
import * as jsyaml from 'js-yaml'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { useAppContext } from '@/lib/store'
import { cn } from '@/lib/utils'

const DOH_PROVIDERS = [
  { id: 'cloudflare', label: 'Cloudflare (1.1.1.1)', addr: 'https://1.1.1.1/dns-query' },
  { id: 'google', label: 'Google DNS (8.8.8.8)', addr: 'https://dns.google/dns-query' },
  { id: 'quad9', label: 'Quad9 (защита от угроз)', addr: 'https://dns.quad9.net/dns-query' },
  { id: 'adguard', label: 'AdGuard DNS (без рекламы)', addr: 'https://dns.adguard-dns.com/dns-query' },
  { id: 'custom', label: 'Свой DoH / DoT сервер', addr: '' },
] as const

type DnsDraft = {
  protectedDns: boolean
  provider: (typeof DOH_PROVIDERS)[number]['id']
  customUrl: string
  preventLeak: boolean
  splitRuDns: boolean
  ruDns: string
}

const INITIAL_DNS: DnsDraft = {
  protectedDns: true,
  provider: 'cloudflare',
  customUrl: 'https://dns.example.org/dns-query',
  preventLeak: true,
  splitRuDns: true,
  ruDns: '77.88.8.8',
}

function validateCustomDns(addr: string): string | null {
  const value = addr.trim()
  if (!value) return 'Укажите адрес DoH (https://…) или DoT (tls://…)'
  if (/^https:\/\//i.test(value)) {
    try {
      const u = new URL(value)
      if (!u.hostname || !u.hostname.includes('.')) return 'Некорректный домен в DoH-адресе'
      return null
    } catch {
      return 'Некорректный формат DoH URL (пример: https://1.1.1.1/dns-query)'
    }
  }
  if (/^tls:\/\//i.test(value)) {
    const hostPort = value.replace(/^tls:\/\//i, '').split('/')[0]
    const host = hostPort.split(':')[0]
    if (!host || !/^[a-zA-Z0-9.-]+$/.test(host) || !host.includes('.')) {
      return 'Некорректный формат DoT (пример: tls://1.1.1.1:853)'
    }
    return null
  }
  return 'Поддерживаются только протоколы https:// (DoH) и tls:// (DoT)'
}

function validateIpv4(ip: string): string | null {
  const value = ip.trim()
  if (!value) return 'Укажите IPv4-адрес DNS-сервера'
  const parts = value.split('.')
  if (parts.length !== 4 || parts.some((p) => !/^\d+$/.test(p) || Number(p) < 0 || Number(p) > 255)) {
    return 'Некорректный IPv4-адрес (пример: 77.88.8.8)'
  }
  return null
}

function extractCoreDns(configs: Array<{ file: string; savedContent: string }>, core: string): { xrayDns: string | null; mihomoDns: string | null } {
  let xrayDns: string | null = null
  let mihomoDns: string | null = null

  const xrayCfg = configs.find((c) => c.file.endsWith('.json'))
  if (xrayCfg?.savedContent) {
    try {
      const parsed = parseJsonc(xrayCfg.savedContent)
      const servers = parsed?.dns?.servers
      if (Array.isArray(servers) && servers.length > 0) {
        const first = servers[0]
        xrayDns = typeof first === 'string' ? first : typeof first?.address === 'string' ? first.address : null
      }
    } catch { /* ignore */ }
  }

  const mihomoCfg = configs.find((c) => c.file.endsWith('.yaml') || c.file.endsWith('.yml'))
  if (mihomoCfg?.savedContent) {
    try {
      const parsed = jsyaml.load(mihomoCfg.savedContent) as Record<string, any>
      const ns = parsed?.dns?.nameserver
      if (Array.isArray(ns) && ns.length > 0) mihomoDns = String(ns[0])
    } catch { /* ignore */ }
  }

  void core
  return { xrayDns, mihomoDns }
}

export function DnsPanel({ onDirty }: { onDirty?: (dirty: boolean) => void } = {}) {
  const { state, showToast } = useAppContext({ includeConfigs: true })
  const [saved, setSaved] = useState<DnsDraft>(INITIAL_DNS)
  const [draft, setDraft] = useState<DnsDraft>(INITIAL_DNS)
  const isDirty = JSON.stringify(draft) !== JSON.stringify(saved)
  useEffect(() => {
    onDirty?.(isDirty)
  }, [isDirty, onDirty])

  const customError = draft.protectedDns && draft.provider === 'custom' ? validateCustomDns(draft.customUrl) : null
  const ruDnsError = draft.splitRuDns ? validateIpv4(draft.ruDns) : null
  const hasValidationError = Boolean(customError || ruDnsError)

  const savedProvider = DOH_PROVIDERS.find((p) => p.id === saved.provider) || DOH_PROVIDERS[0]
  const { xrayDns, mihomoDns } = useMemo(
    () => extractCoreDns(state.configs, state.currentCore),
    [state.configs, state.currentCore],
  )
  const actualCoreDns = state.currentCore === 'mihomo' ? mihomoDns : xrayDns

  const statusBadge = {
    label: 'Не определено',
    variant: 'secondary' as const,
    hint: 'Состояние защиты DNS неизвестно',
  }

  const handleSave = () => {
    if (hasValidationError) return
    setSaved(draft)
    showToast('Настройки сохранены только в форме. DNS роутера не изменён.')
  }

  return (
    <div className="flex flex-col gap-3 md:min-h-[calc(100dvh-24px)]">
      {/* Card 1: Current DNS summary (separates actual core DNS vs configured settings) */}
      <section className="border-border bg-card rounded-xl border p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <IconRouter size={18} className="text-primary shrink-0" />
            <h2 className="text-ui-section font-semibold">DNS на роутере</h2>
            <Badge variant={statusBadge.variant} title={statusBadge.hint}>
              {statusBadge.label}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled title="Нет доступа к DNS роутера">
              <IconRefresh size={14} />
              Проверить DNS
            </Button>
            <Button size="sm" variant="outline" disabled title="Нет доступа к кэшу роутера">
              <IconTrash size={14} />
              Очистить кэш
            </Button>
          </div>
        </div>

        <div className="grid gap-2.5 md:grid-cols-3">
          <div className="bg-input-background/55 rounded-lg px-3.5 py-2.5">
            <div className="text-muted-foreground text-xs">
              Фактический DNS ({state.currentCore === 'mihomo' ? 'Mihomo' : 'Xray'})
            </div>
            <div className="mt-1 flex items-center gap-1.5 font-mono text-sm font-medium text-foreground">
              <IconLock size={14} className={cn('shrink-0', saved.protectedDns ? 'text-emerald-400' : 'text-amber-400')} />
              <span className="truncate" title={actualCoreDns || 'Не задан в конфиге ядра'}>
                {actualCoreDns || 'Не задан в конфиге ядра'}
              </span>
            </div>
            <div className="text-muted-foreground mt-0.5 truncate text-xs">
              Настроено: {saved.protectedDns ? (saved.provider === 'custom' ? saved.customUrl : savedProvider.addr) : 'Открытый DNS'}
            </div>
          </div>

          <div className="bg-input-background/55 rounded-lg px-3.5 py-2.5">
            <div className="text-muted-foreground text-xs">Прямой DNS для российских сайтов</div>
            <div className="mt-1 font-mono text-sm font-medium text-foreground">
              {saved.splitRuDns ? `${saved.ruDns} (без шифрования)` : 'Отключён (через основной)'}
            </div>
            <div className="text-muted-foreground mt-0.5 text-xs">
              {state.currentCore === 'xray'
                ? mihomoDns ? `Mihomo: ${mihomoDns}` : 'Mihomo: не задан'
                : xrayDns ? `Xray: ${xrayDns}` : 'Xray: не задан'}
            </div>
          </div>

          <div className="bg-input-background/55 rounded-lg px-3.5 py-2.5">
            <div className="text-muted-foreground text-xs">Системный WAN DNS роутера</div>
            <div className="mt-1 font-mono text-sm font-medium text-foreground">Нет данных</div>
            <div className="text-muted-foreground mt-0.5 text-xs">
              Проверка и очистка кэша пока недоступны
            </div>
          </div>
        </div>

      </section>

      {/* Card 2: DNS protection settings */}
      <section className="border-border bg-card flex flex-1 flex-col gap-3 rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-base font-semibold">
            <IconShieldLock size={18} className="text-primary shrink-0" />
            Защита соединения
          </h3>
          <div className="flex items-center gap-2">
            {isDirty && (
              <Button size="sm" variant="outline" onClick={() => setDraft(saved)}>
                Отменить
              </Button>
            )}
            <Button size="sm" disabled={!isDirty || hasValidationError} onClick={handleSave}>
              Сохранить
            </Button>
          </div>
        </div>

        <div className="divide-border/40 divide-y">
          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-1">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">Защищённый DNS (DoH / DoT)</div>
              <div className="text-muted-foreground text-xs">Шифровать DNS-запросы к внешним доменам через HTTPS или TLS</div>
            </div>
            <Switch
              checked={draft.protectedDns}
              onCheckedChange={(v) => setDraft((prev) => ({ ...prev, protectedDns: v }))}
              aria-label="Защищённый DNS"
            />
          </div>

          <div className={cn('flex flex-wrap items-start justify-between gap-3 py-2.5 transition-opacity', !draft.protectedDns && 'pointer-events-none opacity-45')}>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">DNS-сервер</div>
              <div className="text-muted-foreground text-xs">Выберите провайдера или укажите свой DoH (https://) / DoT (tls://) адрес</div>
            </div>
            <div className="flex w-full flex-col gap-1.5 sm:w-auto sm:items-end">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={draft.provider}
                  onChange={(e) => setDraft((prev) => ({ ...prev, provider: e.target.value as DnsDraft['provider'] }))}
                  className="bg-input-background border-input h-9 rounded-md border px-3 text-sm"
                  aria-label="Выбор DNS-сервера"
                >
                  {DOH_PROVIDERS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
                {draft.provider === 'custom' && (
                  <Input
                    value={draft.customUrl}
                    onChange={(e) => setDraft((prev) => ({ ...prev, customUrl: e.target.value }))}
                    placeholder="https://dns.example.org/dns-query"
                    aria-invalid={Boolean(customError)}
                    className="h-9 w-full sm:w-64"
                  />
                )}
              </div>
              {customError && <span className="text-destructive text-xs">{customError}</span>}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">Защита от утечки DNS</div>
              <div className="text-muted-foreground text-xs">
                Перехватывает открытые DNS-запросы (UDP/TCP порт 53) от устройств в локальной сети; собственный DoH/DoT в браузерах не перехватывается
              </div>
            </div>
            <Switch
              checked={draft.preventLeak}
              onCheckedChange={(v) => setDraft((prev) => ({ ...prev, preventLeak: v }))}
              aria-label="Защита от утечки DNS"
            />
          </div>

          <div className="flex flex-wrap items-start justify-between gap-3 py-2.5 last:pb-0">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">Российские сайты через прямой DNS</div>
              <div className="text-muted-foreground text-xs">
                Направляет DNS-запросы к российским доменам напрямую на указанный сервер без шифрования и туннеля
              </div>
            </div>
            <div className="flex flex-col items-end gap-1">
              <div className="flex items-center gap-2.5">
                {draft.splitRuDns && (
                  <Input
                    value={draft.ruDns}
                    onChange={(e) => setDraft((prev) => ({ ...prev, ruDns: e.target.value }))}
                    placeholder="77.88.8.8"
                    aria-invalid={Boolean(ruDnsError)}
                    className="h-9 w-36 font-mono text-sm"
                    aria-label="Прямой DNS для РФ"
                  />
                )}
                <Switch
                  checked={draft.splitRuDns}
                  onCheckedChange={(v) => setDraft((prev) => ({ ...prev, splitRuDns: v }))}
                  aria-label="Российские сайты через прямой DNS"
                />
              </div>
              {ruDnsError && <span className="text-destructive text-xs">{ruDnsError}</span>}
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { apiCall } from '@/lib/api'

type WatchResult = { lines?: string[]; error?: string }

const sectionLabels: Record<string, string> = {
  panel: 'Панель',
  node: 'Узел подписки',
  diagnostic: 'Диагностика',
  no_subscription_nodes_found: 'Узлы подписки не найдены',
  config_read_failed: 'Не удалось прочитать конфигурацию',
}

const fieldLabels: Record<string, string> = {
  ip: 'IP',
  icmp: 'Пинг',
  curl_exit: 'Код curl',
  http: 'HTTP',
  tcp: 'TCP (с)',
  tls: 'TLS (с)',
  gateway: 'Шлюз',
  control: 'Контрольный адрес',
  dns: 'DNS',
  hint: 'Возможная причина',
  protocol: 'Протокол',
}

const hintLabels: Record<string, string> = {
  icmp_only: 'Пинг без ответа, HTTPS доступен',
  check_local_wan: 'Проверить WAN роутера и шлюз провайдера',
  check_upstream: 'Проверить маршрут у провайдера',
  check_target_path_or_service: 'Проверить маршрут до узла и его службу',
  check_dns_or_target_path: 'Проверить DNS и маршрут до узла',
}

function WatchResultContent({ result }: { result: WatchResult | null }) {
  if (!result) return <p role="status">Загружаем результат…</p>
  if (result.error) return <p role="alert">{result.error}</p>
  if (!result.lines?.length) return <p>В журнале пока нет результатов проверок.</p>

  const date = new Date(result.lines[0].split(' ')[1])
  return (
    <div className="min-h-0 space-y-3 overflow-auto">
      {!Number.isNaN(date.getTime()) && (
        <p className="text-muted-foreground">Последняя проверка {date.toLocaleString('ru-RU')}</p>
      )}
      {result.lines.map((line, index) => {
        const [, , section, ...fields] = line.split(/\s+/)
        const identity = fields.find((field) => field.startsWith('host=') || field.startsWith('tag='))
        return (
          <section key={index} className="rounded-md border p-3 wrap-anywhere">
            <h3 className="font-medium">{sectionLabels[section] ?? section}{identity && ` · ${identity.split('=')[1]}`}</h3>
            <dl className="text-muted-foreground mt-1 flex flex-wrap gap-x-4 gap-y-1">
              {fields.filter((field) => field !== identity).map((field, fieldIndex) => {
                const separator = field.indexOf('=')
                if (separator < 0) return null
                const name = field.slice(0, separator)
                const value = field.slice(separator + 1)
                return (
                  <div key={fieldIndex} className="flex gap-1">
                    <dt>{fieldLabels[name] ?? name}</dt>
                    <dd className="text-foreground">{name === 'hint' ? hintLabels[value] ?? value : value}</dd>
                  </div>
                )
              })}
            </dl>
          </section>
        )
      })}
    </div>
  )
}

export function VpnWatchDialog() {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<WatchResult | null>(null)

  useEffect(() => {
    if (!open) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const next = await apiCall<WatchResult>('GET', 'logs/russia-vpn-watch', undefined, { timeoutMs: 5000 })
        if (active) setResult(next)
      } catch {
        if (active) setResult({ error: 'Не удалось загрузить результат проверки' })
      }
      if (active) timer = setTimeout(refresh, 10_000)
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [open])

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (next) setResult(null)
      setOpen(next)
    }}>
      <DialogTrigger render={<Button variant="outline" />}>Результат проверки VPN</DialogTrigger>
      <DialogContent className="max-h-[80dvh] grid-rows-[auto_minmax(0,1fr)] gap-3 sm:max-w-xl">
        <DialogHeader className="pr-10">
          <DialogTitle>Проверка RUSSIA VPN</DialogTitle>
          <DialogDescription>Последний замер доступности узлов с роутера</DialogDescription>
        </DialogHeader>
        <WatchResultContent result={result} />
      </DialogContent>
    </Dialog>
  )
}

import { useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ProtocolName, latencyTone } from '@/components/configuration/ProtocolName'
import { cn } from '@/lib/utils'
import { IconBolt, IconLoader2, IconSearch, IconX } from '@tabler/icons-react'

interface Connection {
  tag: string
  label: string
  details: string
}

export function ConnectionPicker({
  open,
  onOpenChange,
  connections,
  shown,
  limit,
  activeTag,
  onToggle,
  latencies,
  pingPending,
  ping,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  connections: Connection[]
  shown: string[]
  limit: number
  activeTag?: string
  onToggle: (tag: string) => void
  latencies: Record<string, { ms?: number; error?: string }>
  pingPending: string | null
  ping: (tag: string) => Promise<void>
}) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [automatic, setAutomatic] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const latest = useRef({ ping, latencies })
  latest.current = { ping, latencies }
  const handledRefresh = useRef(0)

  const filtered = connections.filter((item) => `${item.label} ${item.details}`.toLowerCase().includes(search.toLowerCase()))
  const pages = Math.max(1, Math.ceil(filtered.length / 20))
  const currentPage = Math.min(page, pages - 1)
  const rows = filtered.slice(currentPage * 20, (currentPage + 1) * 20)
  const rowKey = rows.map((row) => row.tag).join('|')

  useEffect(() => {
    const force = refresh !== handledRefresh.current
    handledRefresh.current = refresh
    if (!open || (!automatic && !force)) return
    let cancelled = false
    setBusy(true)
    void (async () => {
      for (const row of rows) {
        if (cancelled) break
        if (force || !latest.current.latencies[row.tag]) await latest.current.ping(row.tag)
      }
      if (!cancelled) setBusy(false)
    })()
    return () => {
      cancelled = true
      setBusy(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, automatic, rowKey, refresh])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex! max-h-[92dvh] max-w-[min(96vw,1000px)]! flex-col overflow-hidden">
        <DialogHeader className="shrink-0">
          <DialogTitle>Все подключения</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-3">
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            <div className="relative min-w-48 flex-1">
              <IconSearch size={16} className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" />
              <Input
                className="pl-9"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(0)
                }}
                placeholder="Название, протокол, транспорт…"
              />
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={automatic} onCheckedChange={(checked) => setAutomatic(!!checked)} />
              <span>Автопинг</span>
            </label>
            <Button variant="outline" disabled={busy || pingPending !== null} onClick={() => setRefresh((value) => value + 1)}>
              <IconBolt size={16} />
              Пинг списка
            </Button>
          </div>

          <p className="text-muted-foreground shrink-0 text-sm">
            До {limit} карточек на экране · активное всегда показано
          </p>

          <div className="border-border bg-input-background/60 min-h-0 overflow-auto rounded-xl border">
            <table className="w-full text-left text-ui">
              <thead className="border-border/70 bg-card/95 text-muted-foreground sticky top-0 z-10 border-b text-xs uppercase tracking-wide backdrop-blur">
                <tr>
                  <th className="w-16 px-4 py-3 text-center font-medium">Показ</th>
                  <th className="px-4 py-3 font-medium">Подключение</th>
                  <th className="px-4 py-3 font-medium">Протокол / транспорт</th>
                  <th className="w-28 px-4 py-3 text-right font-medium">Пинг</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {rows.map((row) => {
                  const isActive = row.tag === activeTag
                  const isChecked = shown.includes(row.tag)
                  const lat = latencies[row.tag]
                  const isPinging = pingPending === row.tag
                  return (
                    <tr
                      key={row.tag}
                      className={cn(
                        'transition-colors hover:bg-input-background',
                        isActive && 'bg-primary/10 hover:bg-primary/15',
                      )}
                    >
                      <td className="px-4 py-3 text-center">
                        <Checkbox
                          aria-label={`Показывать ${row.label}`}
                          checked={isChecked}
                          disabled={isActive || (!isChecked && shown.length >= limit)}
                          onCheckedChange={() => onToggle(row.tag)}
                        />
                      </td>
                      <td className="px-4 py-3 font-medium">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>
                            <ProtocolName name={row.label} tag={row.tag} />
                          </span>
                          {isActive && <Badge variant="emerald">Активно</Badge>}
                        </div>
                      </td>
                      <td className="text-muted-foreground px-4 py-3 text-sm">{row.details}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          disabled={pingPending !== null}
                          onClick={() => void ping(row.tag)}
                          title={lat?.error || 'Нажмите для проверки пинга'}
                          className={cn(
                            'border-border/70 bg-card/70 hover:bg-card inline-flex min-w-18 cursor-pointer items-center justify-center rounded-md border px-2.5 py-1 font-mono text-sm tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                            latencyTone(lat?.ms, lat?.error),
                          )}
                        >
                          {isPinging ? (
                            <IconLoader2 size={14} className="animate-spin" />
                          ) : lat?.ms !== undefined ? (
                            `${lat.ms} мс`
                          ) : lat?.error ? (
                            <IconX size={14} />
                          ) : (
                            'Пинг'
                          )}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {!rows.length && <p className="text-muted-foreground p-4 text-center text-sm">Подключения не найдены.</p>}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">
              {filtered.length} подключений · {busy ? 'Проверка…' : `Карточек: ${shown.length}/${limit}`}
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" disabled={currentPage === 0} onClick={() => setPage((value) => value - 1)}>
                Назад
              </Button>
              <span className="font-mono text-sm tabular-nums">
                {currentPage + 1}/{pages}
              </span>
              <Button size="sm" variant="outline" disabled={currentPage >= pages - 1} onClick={() => setPage((value) => value + 1)}>
                Далее
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

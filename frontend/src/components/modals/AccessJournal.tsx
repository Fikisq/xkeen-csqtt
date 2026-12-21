import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'

type AccessEvent = {
  time: string
  source: string
  result: string
  ip: string
  external: boolean
}

export function AccessJournal() {
  const [events, setEvents] = useState<AccessEvent[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function refresh() {
    setLoading(true)
    try {
      const response = await fetch('/api/access-journal')
      const data = await response.json() as { events?: AccessEvent[]; error?: string }
      if (!response.ok) throw new Error(data.error || 'Не удалось загрузить журнал')
      setEvents(data.events ?? [])
      setError('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось загрузить журнал')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void refresh() }, [])

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Входы в веб-панель и SSH</p>
          <p className="text-muted-foreground text-xs">
            Внешний IP — адрес вне локальной сети. SSH берётся из текущего системного журнала.
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => void refresh()}>
          Обновить
        </Button>
      </div>
      {error && <p className="text-destructive text-sm">{error}</p>}
      {!error && events.length === 0 && <p className="text-muted-foreground text-sm">Записей пока нет.</p>}
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
        {events.map((event, index) => (
          <div
            key={`${event.source}-${event.time}-${event.ip}-${index}`}
            className="border-border/70 bg-input-background/50 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-sm"
          >
            <div>
              <span className="font-medium">{event.source}</span> · {event.result}
              <div className="text-muted-foreground font-mono text-xs">{event.time} · {event.ip}</div>
            </div>
            {event.external && (
              <span className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs text-amber-400">
                Внешний IP
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

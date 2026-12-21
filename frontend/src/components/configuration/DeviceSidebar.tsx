import {
  IconCheck,
  IconChevronDown,
  IconDevices,
  IconLayersIntersect,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export function DeviceSidebar({ devices, selected, onSelect, onRemove, onAdd, disabled, children }: {
  devices: string[]; selected: string; onSelect: (ip: string) => void; onRemove: (ip: string) => void
  onAdd?: () => void; onDiagnostics?: () => void; disabled?: boolean; children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [slot, setSlot] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' ? document.getElementById('xkeen-header-devices-slot') : null
  )

  useEffect(() => {
    const sync = () => setSlot(document.getElementById('xkeen-header-devices-slot'))
    sync()
    window.addEventListener('xkeen-nav-layout-change', sync)
    return () => window.removeEventListener('xkeen-nav-layout-change', sync)
  }, [])

  if (slot) {
    return createPortal(
      <div className="inline-flex max-w-full flex-nowrap items-center gap-1.5">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                disabled={disabled}
                aria-label="Выбор устройства маршрутизации"
                className={cn(
                  'border-border/80 bg-input-background/80 hover:bg-input-background-hover flex h-9 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium whitespace-nowrap transition-colors disabled:opacity-50',
                  selected ? 'border-primary/60 bg-primary/12 text-foreground' : 'text-foreground'
                )}
              >
                {selected ? (
                  <IconDevices size={15} className="text-primary shrink-0" />
                ) : (
                  <IconLayersIntersect size={15} className="text-primary shrink-0" />
                )}
                <span className={cn('truncate', selected && 'tabular-nums')}>
                  {selected || 'Общая маршрутизация'}
                </span>
                {devices.length > 0 && !selected && (
                  <span className="bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-0.2 text-xs tabular-nums">
                    +{devices.length}
                  </span>
                )}
                <IconChevronDown size={15} className="text-muted-foreground shrink-0" />
              </button>
            }
          />
          <PopoverContent align="start" className="w-68 p-1.5">
            <div className="px-2 py-1 text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase">
              Область маршрутизации
            </div>
            <button
              type="button"
              disabled={disabled}
              aria-pressed={!selected}
              onClick={() => {
                onSelect('')
                setOpen(false)
              }}
              className={cn(
                'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                !selected
                  ? 'bg-primary/15 text-primary font-medium'
                  : 'text-foreground hover:bg-muted/70'
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <IconLayersIntersect size={15} className="shrink-0" />
                <span className="truncate">Общая маршрутизация</span>
              </span>
              {!selected && <IconCheck size={15} className="shrink-0" />}
            </button>

            {devices.length > 0 && (
              <>
                <div className="border-border/60 my-1 border-t" />
                <div className="px-2 py-1 text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase">
                  Устройства по IP ({devices.length})
                </div>
                <div className="max-h-56 space-y-0.5 overflow-y-auto">
                  {devices.map(ip => (
                    <div
                      key={ip}
                      className={cn(
                        'group flex items-center gap-1 rounded-lg pr-1 transition-colors',
                        selected === ip ? 'bg-primary/15 text-primary' : 'text-foreground hover:bg-muted/70'
                      )}
                    >
                      <button
                        type="button"
                        disabled={disabled}
                        aria-pressed={selected === ip}
                        onClick={() => {
                          onSelect(ip)
                          setOpen(false)
                        }}
                        className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 px-2.5 text-left text-sm tabular-nums"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <IconDevices size={14} className="shrink-0 opacity-75" />
                          <span className="truncate">{ip}</span>
                        </span>
                        {selected === ip && <IconCheck size={15} className="shrink-0" />}
                      </button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={disabled}
                        className="opacity-65 hover:opacity-100"
                        aria-label={`Удалить отдельные правила ${ip}`}
                        onClick={e => {
                          e.stopPropagation()
                          onRemove(ip)
                        }}
                      >
                        <IconTrash size={13} />
                      </Button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {onAdd && (
              <>
                <div className="border-border/60 my-1 border-t" />
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setOpen(false)
                    onAdd()
                  }}
                  className="text-foreground hover:bg-muted/70 flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition-colors"
                >
                  <IconPlus size={15} className="text-primary shrink-0" />
                  <span>Добавить IP…</span>
                </button>
              </>
            )}
          </PopoverContent>
        </Popover>

        {onAdd && (
          <button
            type="button"
            disabled={disabled}
            onClick={onAdd}
            title="Добавить устройство по IP"
            aria-label="Добавить устройство по IP"
            className="border-border/70 bg-input-background/70 hover:bg-input-background-hover text-foreground inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2.5 text-sm font-medium whitespace-nowrap transition-colors disabled:opacity-50"
          >
            <IconPlus size={15} className="text-muted-foreground shrink-0" />
            <span className="hidden xl:inline">IP</span>
          </button>
        )}
        {children}
      </div>,
      slot
    )
  }

  return <aside className="routing-devices border-border bg-input-background flex min-w-0 flex-wrap items-center gap-1 rounded-xl border p-2 lg:flex-col lg:items-stretch lg:self-start">
    <h3 className="mb-1 w-full text-ui-section font-medium">Устройства</h3>
    <Button size="sm" variant={!selected ? 'default' : 'outline'} className="h-auto min-h-9 justify-start whitespace-normal text-left" disabled={disabled} onClick={() => onSelect('')}><IconLayersIntersect size={16} />Общая маршрутизация</Button>
    {devices.map(ip => <div key={ip} className={cn('group flex min-w-0 items-center gap-1 rounded-lg pr-2', selected === ip && 'bg-primary/15')}>
      <button type="button" disabled={disabled} aria-pressed={selected === ip} className="flex min-h-9 min-w-0 flex-1 items-center gap-1 px-1 text-left text-ui font-normal tabular-nums disabled:opacity-50" onClick={() => onSelect(ip)}><IconDevices size={14} className="text-muted-foreground shrink-0" /><span>{ip}</span></button>
      <Button size="icon-xs" variant="ghost" disabled={disabled} aria-label={`Удалить отдельные правила ${ip}`} onClick={() => onRemove(ip)}><IconTrash size={13} /></Button>
    </div>)}
    {onAdd && <Button size="sm" variant="outline" className="mt-2 justify-start" disabled={disabled} onClick={onAdd}><IconPlus size={15} />Добавить IP</Button>}
    {children}
  </aside>
}

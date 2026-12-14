import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { IconArrowDown, IconArrowUp, IconCheck, IconChevronDown, IconDownload, IconPencil, IconSearch, IconTrash, IconPlus, IconGripVertical, IconFolder, IconUpload, IconX } from '@tabler/icons-react'
import { useRef, useState, type ReactNode } from 'react'
import { GeoDatabasePicker } from '@/components/configuration/GeoDatabasePicker'
import { ProtocolName, latencyTone } from '@/components/configuration/ProtocolName'
import { resourceLabel } from '@/lib/geoLabels'

// Типы для правила маршрутизации в стиле 3x-ui
export interface RoutingRule {
  id: string
  enabled: boolean
  description: string
  network: 'tcp' | 'udp' | 'tcp,udp' | ''
  networkMixed?: boolean
  inboundTag: string[]
  outboundTag: string
  domain: string[]
  ip: string[]
  port: string
  sourcePort: string
  sourceIP: string[]
}

interface RoutingTableProps {
  rules: RoutingRule[]
  outbounds: Array<{ tag: string; protocol: string; label?: string; removed?: boolean }>
  inbounds: Array<{ tag: string }>
  onAddRule: (rule: RoutingRule) => void | Promise<boolean>
  onEditRule: (id: string, rule: RoutingRule) => void | Promise<boolean>
  onDeleteRule: (id: string) => void
  onDeleteSelected?: (ids: string[]) => Promise<boolean>
  onReorder: (fromIndex: number, toIndex: number) => void
  onToggleEnabled: (id: string) => void
  deviceMode?: boolean
  canDelete?: (rule: RoutingRule) => boolean
  canReorder?: (rule: RoutingRule) => boolean
  canToggle?: (rule: RoutingRule) => boolean
  toolbarAction?: ReactNode
  disabled?: boolean
  latencies?: Record<string, { ms?: number; error?: string }>
  onPing?: (tag: string) => void
  pingPending?: string | null
  showTitle?: boolean
  onImportFile?: (file: File) => Promise<void>
  onExportRules?: () => void
  selectedRuleIds?: string[]
  onSelectionChange?: (ids: string[]) => void
  onApplyOutbound?: (tag: string) => Promise<boolean>
  onReplaceOutbound?: (id: string, from: string, to: string, all: boolean) => Promise<boolean>
  renderResources?: (rule: RoutingRule, onChange: (updates: Partial<RoutingRule>) => void) => ReactNode
  canEditResources?: (rule: RoutingRule) => boolean
  canEditDescription?: (rule: RoutingRule) => boolean
  resourceLabeler?: (value: string) => string
  editorValid?: boolean
  onEditorOpen?: () => void
}

function OutboundSelect({
  value,
  options,
  latencies = {},
  disabled = false,
  placeholder = 'Выберите исходящее',
  ariaLabel = 'Исходящее подключение',
  className,
  onChange,
}: {
  value: string
  options: Array<{ tag: string; label?: string; removed?: boolean }>
  latencies?: Record<string, { ms?: number; error?: string }>
  disabled?: boolean
  placeholder?: string
  ariaLabel?: string
  className?: string
  onChange: (tag: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const selected = options.find((opt) => opt.tag === value)
  const selectedLat = selected ? latencies[selected.tag] : undefined
  const filtered = query.trim()
    ? options.filter((opt) => `${opt.label || opt.tag} ${opt.tag}`.toLowerCase().includes(query.trim().toLowerCase()))
    : options

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            className={cn(
              'bg-input-background hover:bg-input-background-hover border-input h-ui-control flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 text-left text-ui shadow-xs outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              className,
            )}
          >
            <span className="flex min-w-0 flex-1 items-center truncate">
              {selected ? (
                <ProtocolName name={selected.label || selected.tag} tag={selected.tag} />
              ) : (
                <span className="text-muted-foreground">{placeholder}</span>
              )}
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {selected && selectedLat?.ms !== undefined && (
                <span className={cn('font-mono text-xs tabular-nums', latencyTone(selectedLat.ms, selectedLat.error))}>
                  {selectedLat.ms} мс
                </span>
              )}
              <IconChevronDown size={16} className="text-muted-foreground shrink-0" />
            </span>
          </button>
        }
      />
      <PopoverContent align="start" className="w-[min(90vw,440px)] p-2">
        <div className="relative mb-2">
          <IconSearch size={15} className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск подключения…"
            className="h-8 pl-8 text-sm"
            autoFocus
          />
        </div>
        <div className="max-h-72 space-y-0.5 overflow-y-auto pr-0.5">
          {filtered.length === 0 ? (
            <div className="text-muted-foreground px-3 py-4 text-center text-sm">Ничего не найдено</div>
          ) : (
            filtered.map((opt) => {
              const isSelected = opt.tag === value
              const lat = latencies[opt.tag]
              return (
                <button
                  key={opt.tag}
                  type="button"
                  disabled={opt.removed}
                  onClick={() => {
                    onChange(opt.tag)
                    setOpen(false)
                    setQuery('')
                  }}
                  className={cn(
                    'flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                    isSelected ? 'bg-primary/15 text-foreground font-medium' : 'hover:bg-input-background text-foreground',
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
                    <IconCheck size={14} className={cn('shrink-0', isSelected ? 'text-primary opacity-100' : 'opacity-0')} />
                    <span className="truncate">
                      <ProtocolName name={opt.label || opt.tag} tag={opt.tag} />
                    </span>
                  </span>
                  {lat?.ms !== undefined ? (
                    <span className={cn('shrink-0 font-mono text-xs tabular-nums', latencyTone(lat.ms, lat.error))}>
                      {lat.ms} мс
                    </span>
                  ) : lat?.error ? (
                    <span className="text-destructive shrink-0 text-xs">ошибка</span>
                  ) : null}
                </button>
              )
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function RoutingTable({
  rules,
  outbounds,
  onAddRule,
  onEditRule,
  onDeleteRule,
  onDeleteSelected,
  onReorder,
  onToggleEnabled,
  deviceMode = false,
  canDelete = () => true,
  canReorder = () => true,
  canToggle = () => true,
  toolbarAction,
  disabled = false,
  latencies = {},
  onPing,
  pingPending = null,
  showTitle = true,
  onImportFile,
  onExportRules,
  selectedRuleIds = [],
  onSelectionChange,
  onApplyOutbound,
  onReplaceOutbound,
  renderResources,
  canEditResources = () => true,
  canEditDescription = () => true,
  resourceLabeler = resourceLabel,
  editorValid = true,
  onEditorOpen,
}: RoutingTableProps) {
  const [editingRule, setEditingRule] = useState<RoutingRule | null>(null)
  const [isAddingNew, setIsAddingNew] = useState(false)
  const [showDomainPicker, setShowDomainPicker] = useState(false)
  const [showIpPicker, setShowIpPicker] = useState(false)
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null)
  const importInput = useRef<HTMLInputElement>(null)
  const [bulkOutbound, setBulkOutbound] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [replacement, setReplacement] = useState<RoutingRule | null>(null)
  const [replacementTag, setReplacementTag] = useState('')
  const [replacementAll, setReplacementAll] = useState(false)
  const [replacing, setReplacing] = useState(false)
  disabled = disabled || deleting
  const selectable = !!onSelectionChange && !!onApplyOutbound
  const selected = new Set(selectedRuleIds.filter(id => rules.some(rule => rule.id === id)))
  const allSelected = rules.length > 0 && selected.size === rules.length
  const bulkOutbounds = outbounds.filter(out => out.tag !== '@bypass' && !out.removed)

  const emptyRule: RoutingRule = {
    id: '',
    enabled: true,
    description: '',
    network: '',
    inboundTag: [],
    outboundTag: '',
    domain: [],
    ip: [],
    port: '',
    sourcePort: '',
    sourceIP: []
  }

  const openAddDialog = () => {
    onEditorOpen?.()
    setEditingRule({ ...emptyRule, id: `new-${Date.now()}` })
    setIsAddingNew(true)
  }

  const openEditDialog = (rule: RoutingRule) => {
    onEditorOpen?.()
    setEditingRule({ ...rule })
    setIsAddingNew(false)
  }

  const closeDialog = () => {
    setEditingRule(null)
    setIsAddingNew(false)
  }

  const saveRule = async () => {
    if (!editingRule || disabled || !editorValid || editingRule.networkMixed) return
    if (isAddingNew && (!editingRule.description.trim() || (!editingRule.domain.length && !editingRule.ip.length) || !editingRule.outboundTag)) return

    if (isAddingNew) {
      if (await onAddRule(editingRule) === false) return
    } else {
      if (await onEditRule(editingRule.id, editingRule) === false) return
    }
    closeDialog()
  }

  const updateEditingRule = (updates: Partial<RoutingRule>) => {
    if (!editingRule) return
    setEditingRule({ ...editingRule, ...updates })
  }

  const addRuleButton = <Button onClick={openAddDialog} size="sm">
    <IconPlus data-icon="inline-start" />
    Добавить правило
  </Button>

  return (
    <div className="space-y-3 text-foreground">
      {/* Таблица правил с единой встроенной шапкой */}
      <TooltipProvider delayDuration={250}>
      <div className={cn('border-border bg-card overflow-hidden rounded-xl border', disabled && 'opacity-45')} aria-disabled={disabled}>
        {selectable && selected.size > 0 ? (
          <div className="border-primary/30 bg-primary/10 flex flex-wrap items-center justify-between gap-2.5 border-b px-3.5 py-2.5" aria-live="polite">
            <div className="flex flex-wrap items-center gap-2">
              <span className="bg-primary text-primary-foreground inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold tabular-nums">
                Выбрано: {selected.size}
                <button
                  type="button"
                  disabled={disabled || deleting}
                  onClick={() => onSelectionChange?.([])}
                  className="hover:bg-primary-foreground/20 -mr-1 ml-0.5 cursor-pointer rounded p-0.5 transition-colors"
                  title="Снять выделение"
                  aria-label="Снять выделение"
                >
                  <IconX size={13} />
                </button>
              </span>
              <OutboundSelect
                ariaLabel="Исходящее для выбранных правил"
                value={bulkOutbound}
                disabled={disabled}
                options={bulkOutbounds}
                latencies={latencies}
                className="h-9 flex-none sm:w-64"
                onChange={setBulkOutbound}
              />
              <Button size="sm" disabled={disabled || !bulkOutbounds.some(out => out.tag === bulkOutbound)} onClick={() => void onApplyOutbound?.(bulkOutbound)}>
                Применить
              </Button>
            </div>
            {onDeleteSelected && (
              <Button
                size="sm"
                variant="destructive"
                disabled={disabled || deleting || !rules.some(rule => selected.has(rule.id) && canDelete(rule))}
                onClick={async () => {
                  if (deleting) return
                  setDeleting(true)
                  try {
                    const ids = rules.filter(rule => selected.has(rule.id) && canDelete(rule)).map(rule => rule.id)
                    if (await onDeleteSelected(ids)) onSelectionChange?.([])
                  } finally {
                    setDeleting(false)
                  }
                }}
              >
                <IconTrash size={15} />
                {deleting ? 'Удаляем…' : 'Удалить'}
              </Button>
            )}
          </div>
        ) : (
          <div className="border-border/70 flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {!deviceMode && showTitle && <h3 className="text-ui-section mr-1 font-semibold">Маршрутизация</h3>}
              {!disabled && addRuleButton}
              {(onImportFile || onExportRules) && (
                <div className="border-border/70 bg-input-background/70 inline-flex items-center divide-x divide-border/60 overflow-hidden rounded-lg border">
                  {onImportFile && (
                    <>
                      <input
                        ref={importInput}
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        aria-label="Файл правил для импорта"
                        onChange={event => {
                          const file = event.target.files?.[0]
                          event.target.value = ''
                          if (file) void onImportFile(file)
                        }}
                      />
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => importInput.current?.click()}
                        className="hover:bg-input-background-hover flex h-8 cursor-pointer items-center gap-1.5 px-2.5 text-sm font-medium transition-colors disabled:opacity-50"
                      >
                        <IconUpload size={14} className="text-muted-foreground" />
                        Импорт
                      </button>
                    </>
                  )}
                  {onExportRules && (
                    <button
                      type="button"
                      onClick={onExportRules}
                      className="hover:bg-input-background-hover flex h-8 cursor-pointer items-center gap-1.5 px-2.5 text-sm font-medium transition-colors"
                    >
                      <IconDownload size={14} className="text-muted-foreground" />
                      Экспорт
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">{toolbarAction}</div>
          </div>
        )}

        <table className="routing-table w-full table-fixed text-ui">
          <colgroup>{selectable&&<col style={{width:40}}/>}<col style={{width:52}}/><col style={{width:136}}/><col style={{width:84}}/><col style={{width:'17%'}}/><col style={{width:90}}/><col/><col style={{width:'23%'}}/></colgroup>
          <thead className="bg-input-background/60 border-border border-b">
            <tr>
              {selectable && <th className="px-3 py-3"><Checkbox className="border-ring/50 bg-input-background transition-colors hover:border-primary data-indeterminate:border-primary data-disabled:cursor-not-allowed data-disabled:opacity-40" aria-label="Выбрать все правила" disabled={disabled || !rules.length} checked={allSelected} indeterminate={selected.size > 0 && !allSelected} onCheckedChange={checked => onSelectionChange?.(checked ? rules.map(rule => rule.id) : [])} /></th>}
              <th className="px-2 py-3 text-left font-medium">#</th>
              <th className="px-2 py-3 text-left font-medium">Действия</th>
              <th className="whitespace-nowrap px-2 py-3 text-left font-medium">Вкл.</th>
              <th className="px-3 py-3 text-left font-medium">Комментарий</th>
              <th className="px-2 py-3 text-left font-medium">Сеть</th>
              <th className="px-3 py-3 text-left font-medium">Пункт назначения</th>
              <th className="px-3 py-3 text-left font-medium">Исходящие</th>
            </tr>
          </thead>
          <tbody>
            {rules.length === 0 ? (
              <tr>
                <td colSpan={selectable ? 8 : 7} className="text-muted-foreground px-3 py-8 text-center">
                  Правил нет. Нажмите «Добавить правило».
                </td>
              </tr>
            ) : (
              rules.map((rule, index) => {
                const outboundLabel = outbounds.find(out => out.tag === rule.outboundTag)?.label || rule.outboundTag
                const isRemovedOutbound = outbounds.some(out => out.tag === rule.outboundTag && out.removed)
                const canPingOutbound = Boolean(onPing && !['block', 'blocked', 'reject', 'blackhole', '@bypass'].includes(rule.outboundTag.toLowerCase()) && outbounds.some(out => out.tag === rule.outboundTag && !out.removed))
                const hasResources = rule.domain.length > 0 || rule.ip.length > 0
                const totalResources = rule.domain.length + rule.ip.length
                const summaryParts: string[] = []
                if (rule.domain.length > 0) {
                  summaryParts.push(`Домены: ${rule.domain.slice(0, 2).map(resourceLabeler).join(', ')}${rule.domain.length > 2 ? ` +${rule.domain.length - 2}` : ''}`)
                }
                if (rule.ip.length > 0) {
                  summaryParts.push(`IP: ${rule.ip.slice(0, 2).map(resourceLabeler).join(', ')}${rule.ip.length > 2 ? ` +${rule.ip.length - 2}` : ''}`)
                }
                const summaryText = summaryParts.join(' · ')

                return (
                <tr
                  key={rule.id}
                  className={cn(
                    'border-border hover:bg-input-background border-b transition-colors last:border-b-0',
                    !rule.enabled && 'opacity-60',
                    draggedIndex === index && 'opacity-50',
                    selected.has(rule.id) && 'bg-primary/10'
                  )}
                  draggable={!disabled && canReorder(rule)}
                  onDragStart={(event) => { if (!disabled && canReorder(rule)) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', String(index)); setDraggedIndex(index) } else event.preventDefault() }}
                  onDragEnd={() => setDraggedIndex(null)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (!disabled && draggedIndex !== null && draggedIndex !== index && canReorder(rule) && canReorder(rules[draggedIndex])) {
                      onReorder(draggedIndex, index)
                    }
                    setDraggedIndex(null)
                  }}
                >
                  {selectable && <td data-label="Выбрать" className="px-3 py-3.5"><Checkbox className="border-ring/50 bg-input-background transition-colors hover:border-primary data-disabled:cursor-not-allowed data-disabled:opacity-40" aria-label={`Выбрать ${rule.description || rule.id}`} disabled={disabled} checked={selected.has(rule.id)} onCheckedChange={checked => onSelectionChange?.(checked ? [...selected, rule.id] : [...selected].filter(id => id !== rule.id))} /></td>}
                  <td data-label="#" className="px-2 py-3.5">
                    <div className="flex items-center gap-1">
                      <IconGripVertical className={cn('text-muted-foreground size-4 shrink-0', canReorder(rule) ? 'cursor-grab' : 'opacity-30')} />
                      <span className="text-muted-foreground text-ui tabular-nums">{index + 1}</span>
                    </div>
                  </td>
                  <td data-label="Действия" className="px-2 py-3.5">
                    <div className="flex items-center gap-1">
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={disabled || !canReorder(rule) || index === 0 || !canReorder(rules[index - 1])}
                        onClick={() => onReorder(index, index - 1)}
                        title="Переместить выше"
                        aria-label={`Переместить выше ${rule.description || rule.id}`}
                      >
                        <IconArrowUp />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={disabled || !canReorder(rule) || index >= rules.length - 1 || !canReorder(rules[index + 1])}
                        onClick={() => onReorder(index, index + 1)}
                        title="Переместить ниже"
                        aria-label={`Переместить ниже ${rule.description || rule.id}`}
                      >
                        <IconArrowDown />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => openEditDialog(rule)}
                        title="Редактировать"
                      >
                        <IconPencil />
                      </Button>
                      {canDelete(rule) && <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={disabled}
                        onClick={() => onDeleteRule(rule.id)}
                        title="Удалить"
                      >
                        <IconTrash />
                      </Button>}
                    </div>
                  </td>
                  <td data-label="Включить" className="px-2 py-3.5">
                    <Switch size="sm" checked={rule.enabled} disabled={disabled || !canToggle(rule)} onCheckedChange={() => onToggleEnabled(rule.id)} aria-label={`${rule.enabled ? 'Выключить' : 'Включить'} ${rule.description}`} />
                  </td>
                  <td data-label="Комментарий" className="px-3 py-3.5">
                    <Tooltip>
                      <TooltipTrigger render={
                        <span className="text-foreground block truncate">{rule.description || '—'}</span>
                      } />
                      {rule.description && (
                        <TooltipContent side="top" className="max-w-xs break-words text-xs">
                          {rule.description}
                        </TooltipContent>
                      )}
                    </Tooltip>
                  </td>
                  <td data-label="Сеть" className="px-2 py-3.5 whitespace-nowrap">
                    <span className="text-muted-foreground text-sm uppercase">
                      {rule.networkMixed ? 'Смеш.' : rule.network || 'tcp,udp'}
                    </span>
                  </td>
                  <td data-label="Пункт назначения" className="px-3 py-3.5">
                    {hasResources ? (
                      <Tooltip>
                        <TooltipTrigger render={
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="text-muted-foreground min-w-0 truncate text-ui">{summaryText}</span>
                            {totalResources > 2 && (
                              <span className="border-border/70 bg-input-background text-muted-foreground shrink-0 rounded px-1.5 py-0.5 font-mono text-xs">
                                {totalResources}
                              </span>
                            )}
                          </div>
                        } />
                        <TooltipContent side="top" className="max-w-md space-y-1.5 p-3 text-left">
                          {rule.domain.length > 0 && (
                            <div className="space-y-0.5">
                              <div className="text-[11px] font-semibold uppercase tracking-wide opacity-75">Домены ({rule.domain.length})</div>
                              <div className="max-h-40 space-y-0.5 overflow-y-auto font-mono text-xs">
                                {rule.domain.map((value) => (
                                  <div key={value} className="break-all">{resourceLabeler(value)}</div>
                                ))}
                              </div>
                            </div>
                          )}
                          {rule.ip.length > 0 && (
                            <div className="space-y-0.5">
                              <div className="text-[11px] font-semibold uppercase tracking-wide opacity-75">IP ({rule.ip.length})</div>
                              <div className="max-h-40 space-y-0.5 overflow-y-auto font-mono text-xs">
                                {rule.ip.map((value) => (
                                  <div key={value} className="break-all">{resourceLabeler(value)}</div>
                                ))}
                              </div>
                            </div>
                          )}
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td data-label="Исходящие" className="px-3 py-3.5">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <Tooltip>
                        <TooltipTrigger render={
                          <span className="text-foreground min-w-0 truncate text-ui font-medium">
                            <ProtocolName name={outboundLabel} tag={rule.outboundTag} />
                          </span>
                        } />
                        <TooltipContent side="top" className="max-w-xs break-words text-xs">
                          {outboundLabel}
                        </TooltipContent>
                      </Tooltip>
                      {isRemovedOutbound && onReplaceOutbound && (
                        <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-xs text-amber-500" onClick={() => { setReplacement(rule); setReplacementTag(''); setReplacementAll(false) }}>
                          Заменить
                        </Button>
                      )}
                      {canPingOutbound && (
                        <button
                          type="button"
                          className={cn('shrink-0 rounded px-1.5 py-0.5 text-xs tabular-nums hover:bg-primary/10', latencyTone(latencies[rule.outboundTag]?.ms, latencies[rule.outboundTag]?.error))}
                          disabled={pingPending !== null}
                          onClick={() => onPing?.(rule.outboundTag)}
                          title={latencies[rule.outboundTag]?.error || 'Проверить задержку'}
                          aria-label={`Пинг ${rule.outboundTag}`}
                        >
                          {pingPending === rule.outboundTag ? '…' : latencies[rule.outboundTag]?.ms !== undefined ? `${latencies[rule.outboundTag].ms} мс` : latencies[rule.outboundTag]?.error ? '✕' : 'Пинг'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )})
            )}
          </tbody>
        </table>
      </div>
      </TooltipProvider>

      {/* Модальное окно редактирования */}
      <Dialog open={editingRule !== null} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[760px]">
          <DialogHeader>
            <DialogTitle>{isAddingNew ? '+ Маршрутизация' : 'Редактировать правило'}</DialogTitle>
          </DialogHeader>

          {editingRule && (
            <div className="space-y-4 text-ui">
              {/* Включить */}
              {!deviceMode && <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={editingRule.enabled}
                    disabled={!isAddingNew && !canToggle(editingRule)}
                    onCheckedChange={checked => updateEditingRule({ enabled: checked })}
                    className="border-ring/50 bg-input-background"
                  />
                  <span className="text-ui font-medium">Включить</span>
                </label>
              </div>}

              {/* Комментарий */}
              <div>
                <label className="text-muted-foreground mb-1.5 block text-ui">Комментарий</label>
                <Input
                  className="text-ui"
                  value={editingRule.description}
                  onChange={(e) => updateEditingRule({ description: e.target.value })}
                  disabled={deviceMode && !isAddingNew || !isAddingNew && !canEditDescription(editingRule)}
                  placeholder="Описание правила"
                />
              </div>

              {/* Сеть */}
              <div>
                <label className="text-muted-foreground mb-1.5 block text-ui">Сеть</label>
                <select
                  value={editingRule.networkMixed ? 'mixed' : editingRule.network}
                  disabled={!isAddingNew && !canEditResources(editingRule)}
                  onChange={(e) => updateEditingRule({ network: e.target.value as any, networkMixed: false })}
                  className="bg-input-background hover:bg-input-background-hover border-input h-ui-control w-full rounded-md border px-2.5 text-ui shadow-xs outline-none"
                >
                  <option value="">tcp,udp</option>
                  {editingRule.networkMixed && <option value="mixed" disabled>Смешанная — выберите сеть</option>}
                  <option value="tcp">tcp</option>
                  <option value="udp">udp</option>
                  <option value="tcp,udp">tcp,udp</option>
                </select>
              </div>

              {/* Домены и IP: одна форма с адаптером ресурсов ядра. */}
              {renderResources ? renderResources(editingRule, updateEditingRule) : <><div>
                <label className="text-muted-foreground mb-1.5 block text-ui">Домен</label>
                <div className="relative">
                  <Input
                    value={editingRule.domain.join(', ')}
                    onChange={(e) =>
                      updateEditingRule({
                        domain: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean)
                      })
                    }
                    placeholder="google.com, geosite:youtube"
                    className="pr-10 text-ui"
                  />
                  <button
                    type="button"
                    onClick={() => setShowDomainPicker(true)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-primary transition-colors"
                    title="Выбрать из базы"
                  >
                    <IconFolder className="size-5" />
                  </button>
                </div>
              </div>

              {/* IP */}
              <div>
                <label className="text-muted-foreground mb-1.5 block text-ui">IP</label>
                <div className="relative">
                  <Input
                    value={editingRule.ip.join(', ')}
                    onChange={(e) =>
                      updateEditingRule({
                        ip: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean)
                      })
                    }
                    placeholder="0.0.0.0/8, geoip:cloudflare"
                    className="pr-10 text-ui"
                  />
                  <button
                    type="button"
                    onClick={() => setShowIpPicker(true)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-primary transition-colors"
                    title="Выбрать из базы"
                  >
                    <IconFolder className="size-5" />
                  </button>
                </div>
              </div>

              </>}
              {/* Тег исходящего */}
              <div>
                <label className="text-muted-foreground mb-1.5 block text-ui">
                  Исходящее подключение
                </label>
                <div className="flex items-center gap-2">
                <OutboundSelect
                  ariaLabel="Исходящее подключение"
                  value={editingRule.outboundTag}
                  disabled={disabled}
                  options={outbounds.filter(out => !out.removed || out.tag === editingRule.outboundTag)}
                  latencies={latencies}
                  onChange={(tag) => updateEditingRule({ outboundTag: tag })}
                />
                {onPing && outbounds.some(out => out.tag === editingRule.outboundTag) && <Button size="sm" variant="outline" disabled={pingPending !== null} onClick={() => onPing(editingRule.outboundTag)}>{pingPending === editingRule.outboundTag ? 'Проверка…' : latencies[editingRule.outboundTag]?.ms !== undefined ? `${latencies[editingRule.outboundTag].ms} мс` : 'Пинг'}</Button>}
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>
              Закрыть
            </Button>
            <Button onClick={saveRule} disabled={disabled || !editorValid || editingRule?.networkMixed || isAddingNew && (!editingRule?.description.trim() || (!editingRule?.domain.length && !editingRule?.ip.length) || !editingRule?.outboundTag)}>
              {isAddingNew ? 'Создать' : 'Сохранить'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Picker доменов */}
      <Dialog open={showDomainPicker} onOpenChange={setShowDomainPicker}>
        <DialogContent className="max-h-[calc(100vh-2rem)] w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-[1100px]">
          <DialogHeader>
            <DialogTitle>Домены</DialogTitle>
          </DialogHeader>
          {editingRule && (
            <GeoDatabasePicker
              kind="domain"
              resources={editingRule.domain}
              onChange={(domains) => updateEditingRule({ domain: domains })}
            />
          )}
          <DialogFooter>
            <Button onClick={() => setShowDomainPicker(false)}>Готово</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Picker IP */}
      <Dialog open={!!replacement} onOpenChange={open => { if (!open && !replacing) setReplacement(null) }}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader><DialogTitle>Заменить удалённое подключение</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{outbounds.find(out => out.tag === replacement?.outboundTag)?.label ?? replacement?.outboundTag}</p>
          <label className="grid gap-2 text-sm">Новое подключение
            <select aria-label="Новое подключение" value={replacementTag} disabled={replacing} onChange={event => setReplacementTag(event.target.value)} className="bg-input-background border-input h-ui-control rounded-md border px-3 text-ui">
              <option value="" disabled>Выберите подключение</option>
              {bulkOutbounds.filter(out => out.protocol !== 'balancer').map(out => <option key={out.tag} value={out.tag}>{out.label || out.tag}</option>)}
            </select>
          </label>
          <label className="grid gap-2 text-sm">Применить
            <select aria-label="Область замены" value={replacementAll ? 'all' : 'one'} disabled={replacing} onChange={event => setReplacementAll(event.target.value === 'all')} className="bg-input-background border-input h-ui-control rounded-md border px-3 text-ui">
              <option value="one">Только это правило</option>
              <option value="all">Все связанные правила, включая устройства</option>
            </select>
          </label>
          <DialogFooter><Button variant="outline" disabled={replacing} onClick={() => setReplacement(null)}>Отмена</Button>
            <Button disabled={!replacementTag || replacing} onClick={async () => {
              if (!replacement || !onReplaceOutbound) return
              setReplacing(true)
              try { if (await onReplaceOutbound(replacement.id, replacement.outboundTag, replacementTag, replacementAll)) setReplacement(null) }
              finally { setReplacing(false) }
            }}>{replacing ? 'Применение…' : 'Заменить'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showIpPicker} onOpenChange={setShowIpPicker}>
        <DialogContent className="max-h-[calc(100vh-2rem)] w-[calc(100vw-2rem)] overflow-y-auto sm:max-w-[1100px]">
          <DialogHeader>
            <DialogTitle>IP-адреса</DialogTitle>
          </DialogHeader>
          {editingRule && (
            <GeoDatabasePicker
              kind="ip"
              resources={editingRule.ip}
              onChange={(ips) => updateEditingRule({ ip: ips })}
            />
          )}
          <DialogFooter>
            <Button onClick={() => setShowIpPicker(false)}>Готово</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

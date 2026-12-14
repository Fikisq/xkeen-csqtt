import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Checkbox } from '@/components/ui/checkbox'
import { UtilityPanel } from '@/components/configuration/UtilityPanel'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { apiCall } from '@/lib/api'
import { useAppContext } from '@/lib/store'
import { IconAlertTriangle, IconBox, IconBoxOff, IconChevronDown, IconDownload, IconPencil, IconPlus, IconRestore, IconTrash, IconUpload } from '@tabler/icons-react'
import { useCallback, useEffect, useState, useRef } from 'react'

type BackupContent = 'xkeen' | 'xkeen-ui' | 'xray' | 'mihomo' | 'csqtt' | 'wdtt-plus'

interface BackupItem {
  name: string
  mtime: string
  size: number
  content?: Partial<Record<BackupContent, string[]>>
}

interface BackupsResponse {
  success: boolean
  error?: string
  backups?: BackupItem[]
}

interface BackupCreateResponse {
  success: boolean
  error?: string
  backup?: BackupItem
}

interface BackupActionResponse {
  success: boolean
  error?: string
}

interface Props {
  embedded?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onRefreshConfigs: () => Promise<unknown>
}

type ConfirmAction = { type: 'restore'; name: string; contents?: BackupContent[] } | { type: 'delete'; name: string }

const CONTENT_LABELS: Record<BackupContent, string> = {
  xkeen: 'XKeen',
  'xkeen-ui': 'XKeen UI',
  xray: 'Xray',
  mihomo: 'Mihomo',
  csqtt: 'CSQTT',
  'wdtt-plus': 'WDTT Plus',
}

const CONTENT_VARIANTS: Record<BackupContent, 'sky' | 'emerald' | 'amber' | 'rose' | 'violet' | 'orange'> = {
  xkeen: 'sky',
  'xkeen-ui': 'rose',
  xray: 'emerald',
  mihomo: 'amber',
  csqtt: 'violet',
  'wdtt-plus': 'orange',
}

const BACKUP_SUFFIX = 'xkeen-ui.tar'

function stripBackupSuffix(name: string) {
  const suffix = `_${BACKUP_SUFFIX}`
  return name.endsWith(suffix) ? name.slice(0, -suffix.length) : name
}

function backupDate(value: string) {
  return value.replace(/^(\d{4})-(\d{2})-(\d{2})[ T_](\d{2})[:-](\d{2})[:-](\d{2})$/, '$3.$2.$1 $4:$5:$6')
}

function backupTitle(name: string) { return backupDate(stripBackupSuffix(name)) }

const CONTENT_ORDER: BackupContent[] = ['xkeen', 'xkeen-ui', 'xray', 'mihomo', 'csqtt', 'wdtt-plus']
const MAX_BACKUPS_TO_KEEP = 5
const KEEP_LATEST_BACKUPS_KEY = 'backups:keepLatest'

export function BackupsModal({ open, onOpenChange, onRefreshConfigs, embedded = false }: Props) {
  const { showToast } = useAppContext()
  const uploadRef = useRef<HTMLInputElement>(null)

  const [backups, setBackups] = useState<BackupItem[]>([])
  const [selectedName, setSelectedName] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [pendingAction, setPendingAction] = useState<string | null>(null)
  const [keepLatestBackups, setKeepLatestBackups] = useState(() => localStorage.getItem(KEEP_LATEST_BACKUPS_KEY) === 'true')
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)
  const [dialogAction, setDialogAction] = useState<ConfirmAction | null>(null)
  const [renamingName, setRenamingName] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')

  const fetchBackups = useCallback(async () => {
    const result = await apiCall<BackupsResponse>('GET', 'backup')
    if (!result.success) throw new Error(result.error ?? 'Не удалось загрузить бэкапы')
    const items = Array.isArray(result.backups) ? result.backups : []
    return items.sort((a, b) => b.mtime.localeCompare(a.mtime))
  }, [])

  const loadBackups = useCallback(
    async (silent = false) => {
      if (!silent) setIsLoading(true)
      try {
        setBackups(await fetchBackups())
      } catch (error: any) {
        showToast(error.message ?? 'Не удалось загрузить бэкапы', 'error')
      } finally {
        setIsLoading(false)
      }
    },
    [fetchBackups, showToast]
  )

  useEffect(() => {
    if (open) void loadBackups()
  }, [open, loadBackups])

  useEffect(() => {
    localStorage.setItem(KEEP_LATEST_BACKUPS_KEY, String(keepLatestBackups))
  }, [keepLatestBackups])

  useEffect(() => {
    if (!open) {
      setConfirmAction(null)
      setDialogAction(null)
    }
  }, [open])

  useEffect(() => {
    if (confirmAction) setDialogAction(confirmAction)
  }, [confirmAction])

  const startRename = useCallback((name: string) => {
    setRenamingName(name)
    setRenameValue(stripBackupSuffix(name))
  }, [])

  const cancelRename = useCallback(() => {
    setRenamingName(null)
    setRenameValue('')
  }, [])

  const submitRename = useCallback(
    async (oldName: string) => {
      const newName = renameValue.trim()
      if (!newName || newName === stripBackupSuffix(oldName)) {
        cancelRename()
        return
      }
      const newFullName = `${newName}_${BACKUP_SUFFIX}`
      setPendingAction(`rename:${oldName}`)
      try {
        const result = await apiCall<BackupActionResponse>('PATCH', 'backup', { name: oldName, new_name: newFullName })
        if (!result.success) {
          showToast(result.error ?? 'Не удалось переименовать бэкап', 'error')
          return
        }
        setBackups((prev) => prev.map((b) => (b.name === oldName ? { ...b, name: newFullName } : b)))
        showToast('Бэкап переименован')
        cancelRename()
      } catch (error: any) {
        showToast(error.message ?? 'Не удалось переименовать бэкап', 'error')
      } finally {
        setPendingAction(null)
      }
    },
    [cancelRename, renameValue, showToast]
  )

  const createBackup = useCallback(async () => {
    setPendingAction('create')
    try {
      const result = await apiCall<BackupCreateResponse>('PUT', 'backup')
      if (!result.success) {
        showToast(result.error ?? 'Не удалось создать бэкап', 'error')
        return
      }
      setConfirmAction(null)
      try {
        let nextBackups = await fetchBackups()
        const staleBackups = keepLatestBackups ? getNewestBackups(nextBackups).slice(MAX_BACKUPS_TO_KEEP) : []

        for (const backup of staleBackups) {
          await deleteBackupRequest(backup.name)
        }

        if (staleBackups.length > 0) {
          const staleNames = new Set(staleBackups.map((backup) => backup.name))
          nextBackups = nextBackups.filter((backup) => !staleNames.has(backup.name))
        }

        setBackups(nextBackups)
        showToast(staleBackups.length > 0 ? `Бэкап создан, старые удалены: ${staleBackups.length}` : 'Бэкап создан')
      } catch (error: any) {
        showToast(`Бэкап создан, но ${(error.message ?? 'автоочистка не удалась').toLowerCase()}`, 'error')
        await loadBackups(true)
      }
    } catch (error: any) {
      showToast(error.message ?? 'Не удалось создать бэкап', 'error')
    } finally {
      setPendingAction(null)
    }
  }, [fetchBackups, keepLatestBackups, loadBackups, showToast])

  const restoreBackup = useCallback(
    async (name: string, contents?: BackupContent[]) => {
      setPendingAction(getRestoreActionKey(name, contents))
      try {
        const result = await apiCall<BackupActionResponse>('POST', 'backup', contents?.length ? { name, contents } : { name })
        if (!result.success) {
          showToast(result.error ?? 'Не удалось восстановить бэкап', 'error')
          return
        }
        setConfirmAction(null)
        await onRefreshConfigs()
        showToast(contents?.length ? `Восстановлено: ${formatContentList(contents)}` : 'Бэкап восстановлен')
        onOpenChange(false)
      } catch (error: any) {
        showToast(error.message ?? 'Не удалось восстановить бэкап', 'error')
      } finally {
        setPendingAction(null)
      }
    },
    [onOpenChange, onRefreshConfigs, showToast]
  )

  const deleteBackup = useCallback(
    async (name: string) => {
      setPendingAction(`delete:${name}`)
      try {
        await deleteBackupRequest(name)
        setConfirmAction(null)
        setBackups((prev) => prev.filter((backup) => backup.name !== name))
        showToast('Бэкап удалён')
      } catch (error: any) {
        showToast(error.message ?? 'Не удалось удалить бэкап', 'error')
      } finally {
        setPendingAction(null)
      }
    },
    [showToast]
  )

  const closeConfirm = useCallback(() => {
    if (pendingAction === null) setTimeout(() => setConfirmAction(null), 0)
  }, [pendingAction])

  const submitConfirm = useCallback(async () => {
    if (!confirmAction) return
    if (confirmAction.type === 'delete') await deleteBackup(confirmAction.name)
    else await restoreBackup(confirmAction.name, confirmAction.contents)
  }, [confirmAction, deleteBackup, restoreBackup])

  const activeDialogAction = dialogAction ?? confirmAction
  const selectedBackup = backups.find(backup => backup.name === selectedName) ?? backups[0]

  const uploadInputEl = (
    <input
      ref={uploadRef}
      type="file"
      accept=".tar"
      className="hidden"
      onChange={async (event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        setPendingAction('upload')
        try {
          if (file.size > 16 * 1024 * 1024) throw new Error('Архив больше 16 МБ')
          const response = await fetch('/api/backup/upload', { method: 'POST', body: file })
          const result = await response.json()
          if (!response.ok || !result.success) throw new Error(result.error || 'Не удалось загрузить архив')
          await loadBackups(true)
          showToast('Архив загружен. Для применения выберите «Восстановить»')
        } catch (error) {
          showToast(error instanceof Error ? error.message : 'Ошибка загрузки', 'error')
        } finally {
          setPendingAction(null)
        }
      }}
    />
  )

  const downloadBackupFile = async (name: string) => {
    setPendingAction('download')
    try {
      const response = await fetch(`/api/backup/download?name=${encodeURIComponent(name)}`)
      if (!response.ok) throw new Error('Не удалось скачать архив')
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Ошибка скачивания', 'error')
    } finally {
      setPendingAction(null)
    }
  }

  const workbench = (
    <div className="border-border bg-card flex min-h-[calc(100dvh-84px)] flex-col overflow-hidden rounded-xl border">
      {uploadInputEl}

      {/* Compact single-row header */}
      <div className="border-border/70 flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-ui-section flex items-center gap-2 font-semibold">
            <IconBox size={19} className="text-primary" />
            Резервные копии
          </h2>
          <Badge variant="secondary">{backups.length}</Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <KeepLatestBackupsToggle
            id="keep-latest-backups-v2"
            checked={keepLatestBackups}
            disabled={pendingAction !== null}
            onCheckedChange={setKeepLatestBackups}
          />
          <Button size="sm" variant="outline" disabled={pendingAction !== null} onClick={() => uploadRef.current?.click()}>
            <IconUpload size={15} />
            Загрузить
          </Button>
          <Button size="sm" disabled={pendingAction !== null} onClick={() => void createBackup()}>
            {pendingAction === 'create' ? <Spinner data-icon="inline-start" /> : <IconPlus size={15} />}
            Создать копию
          </Button>
        </div>
      </div>

      {/* Clean full-width backups table */}
      <div className="flex-1 overflow-x-auto">
        {isLoading ? (
          <div className="text-muted-foreground flex min-h-52 items-center justify-center gap-2 text-sm">
            <Spinner />
            Загрузка бэкапов…
          </div>
        ) : backups.length === 0 ? (
          <div className="flex min-h-64 items-center justify-center p-8">
            <Empty className="max-w-md border-0">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconBoxOff />
                </EmptyMedia>
                <EmptyTitle>Резервных копий пока нет</EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={() => void createBackup()} disabled={pendingAction !== null}>
                  {pendingAction === 'create' ? <Spinner data-icon="inline-start" /> : <IconPlus data-icon="inline-start" />}
                  Создать первую копию
                </Button>
              </EmptyContent>
            </Empty>
          </div>
        ) : (
          <table className="w-full text-left text-ui">
            <thead className="border-border/60 bg-input-background/50 text-muted-foreground border-b text-xs uppercase tracking-wide">
              <tr>
                <th className="px-4 py-3 font-medium">Копия</th>
                <th className="px-4 py-3 font-medium">Состав архива</th>
                <th className="w-28 px-4 py-3 font-medium">Размер</th>
                <th className="w-80 px-4 py-3 text-right font-medium">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-border/50 divide-y">
              {backups.map((backup) => {
                const isSelected = selectedBackup?.name === backup.name
                const contents = getBackupContents(backup)
                const isRestoring = pendingAction?.startsWith(`restore:${backup.name}:`) ?? false
                const isDeleting = pendingAction === `delete:${backup.name}`
                const isBusy = pendingAction !== null && !isRestoring && !isDeleting
                const isRestoreDisabled = isBusy || isDeleting || contents.length === 0
                const title = backupTitle(backup.name)
                const dateStr = backupDate(backup.mtime)

                return (
                  <tr
                    key={backup.name}
                    onClick={() => setSelectedName(backup.name)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-primary/8' : 'hover:bg-input-background/50'
                    }`}
                  >
                    <td className="px-4 py-3 align-middle">
                      {renamingName === backup.name ? (
                        <input
                          autoFocus
                          onClick={(e) => e.stopPropagation()}
                          className="border-border bg-input-background flex h-8 w-full max-w-xs rounded-md border px-2 text-sm"
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void submitRename(backup.name)
                            if (e.key === 'Escape') cancelRename()
                          }}
                          onBlur={() => void submitRename(backup.name)}
                          disabled={pendingAction !== null}
                        />
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium tabular-nums">{title}</span>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="text-muted-foreground hover:text-foreground size-6"
                            onClick={(e) => {
                              e.stopPropagation()
                              startRename(backup.name)
                            }}
                            disabled={pendingAction !== null}
                            aria-label={`Переименовать ${backup.name}`}
                          >
                            <IconPencil className="size-3.5" />
                          </Button>
                        </div>
                      )}
                      {title !== dateStr && <div className="text-muted-foreground text-xs">{dateStr}</div>}
                    </td>

                    <td className="px-4 py-3 align-middle">
                      <div className="flex flex-wrap gap-1.5">
                        {contents.length > 0 ? (
                          contents.map((content) => (
                            <ContentBadge key={content} content={content} files={backup.content?.[content] ?? []} />
                          ))
                        ) : (
                          <Badge variant="outline">Пусто</Badge>
                        )}
                      </div>
                    </td>

                    <td className="text-muted-foreground px-4 py-3 align-middle font-mono text-sm whitespace-nowrap">
                      {formatBytes(backup.size)}
                    </td>

                    <td className="px-4 py-3 align-middle" onClick={(e) => e.stopPropagation()}>
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <ButtonGroup>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setConfirmAction({ type: 'restore', name: backup.name })}
                            disabled={isRestoreDisabled}
                          >
                            {isRestoring ? <Spinner data-icon="inline-start" /> : <IconRestore size={15} />}
                            Восстановить
                          </Button>
                          <DropdownMenu modal={false}>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="px-2"
                                  disabled={isRestoreDisabled || contents.length <= 1}
                                  aria-label="Выборочное восстановление"
                                >
                                  <IconChevronDown size={15} />
                                </Button>
                              }
                            />
                            <DropdownMenuContent align="end" className="min-w-40">
                              {contents.map((content) => (
                                <DropdownMenuItem
                                  key={content}
                                  onClick={() => setConfirmAction({ type: 'restore', name: backup.name, contents: [content] })}
                                >
                                  {CONTENT_LABELS[content]}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </ButtonGroup>

                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pendingAction !== null}
                          onClick={() => void downloadBackupFile(backup.name)}
                          title="Скачать архив"
                          aria-label="Скачать архив"
                        >
                          <IconDownload size={15} />
                        </Button>

                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => setConfirmAction({ type: 'delete', name: backup.name })}
                          disabled={isBusy || isRestoring}
                          title="Удалить копию"
                          aria-label="Удалить копию"
                        >
                          {isDeleting ? <Spinner data-icon="inline-start" /> : <IconTrash size={15} />}
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )

  return (
    <TooltipProvider>
      {embedded ? (
        workbench
      ) : (
        <UtilityPanel
          embedded={false}
          open={open}
          onOpenChange={onOpenChange}
          title={
            <>
              <IconBox size={24} className="text-chart-2" /> Резервные копии
            </>
          }
          description="Настройки панели, XKeen, Xray, Mihomo, CSQTT и WDTT Plus."
        >
          <ScrollArea className="min-h-0 flex-1">{workbench}</ScrollArea>
        </UtilityPanel>
      )}

      <AlertDialog open={!!confirmAction} onOpenChange={(next) => !next}>
        <AlertDialogContent
          size="sm"
          onEscapeKeyDown={(event) => {
            event.preventDefault()
            closeConfirm()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogMedia className={activeDialogAction?.type === 'delete' ? 'bg-destructive/10 text-destructive' : undefined}>
              {activeDialogAction?.type === 'delete' ? <IconTrash /> : <IconAlertTriangle />}
            </AlertDialogMedia>
            <AlertDialogTitle>
              {activeDialogAction?.type === 'delete'
                ? 'Удалить бэкап?'
                : activeDialogAction?.contents?.length
                  ? `Восстановить конфиги ${formatContentList(activeDialogAction.contents)}?`
                  : 'Восстановить конфигурации?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {activeDialogAction?.type === 'delete' ? 'Файл будет удален безвозвратно.' : 'Текущие конфиги будут перезаписаны.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" disabled={pendingAction !== null} onClick={closeConfirm}>
              Отмена
            </Button>
            <AlertDialogAction
              variant={activeDialogAction?.type === 'delete' ? 'destructive' : 'default'}
              onClick={() => void submitConfirm()}
              disabled={pendingAction !== null}
            >
              {activeDialogAction?.type === 'delete' ? 'Удалить' : 'Восстановить'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  )
}

function ContentBadge({ content, files }: { content: BackupContent; files: string[] }) {
  const badge = (
    <Badge className="cursor-default select-none" variant={CONTENT_VARIANTS[content]}>
      {CONTENT_LABELS[content]}
    </Badge>
  )

  if (files.length === 0) return badge

  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex cursor-default select-none">{badge}</span>} />
      <TooltipContent sideOffset={6} className="max-w-80 px-3 py-2">
        <div className="space-y-1">
          <div className="text-[11px] font-medium opacity-70">{CONTENT_LABELS[content]}</div>
          <div className="max-h-56 overflow-y-auto">
            {files.map((file) => (
              <div key={file} className="text-xs leading-5 break-all">
                {file}
              </div>
            ))}
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

function KeepLatestBackupsToggle({
  id,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(value) => onCheckedChange(value === true)} />
      <TooltipProvider delayDuration={400}>
        <Tooltip>
          <TooltipTrigger render={
            <Label htmlFor={id} className="text-muted-foreground cursor-pointer text-xs font-normal">
              Оставлять {MAX_BACKUPS_TO_KEEP} бэкапов
            </Label>
          } />
          <TooltipContent>При создании бэкапа удалять все<br /> старые бэкапы, кроме {MAX_BACKUPS_TO_KEEP} последних</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  )
}

function getRestoreActionKey(name: string, contents?: BackupContent[]) {
  return `restore:${name}:${contents?.join(',') ?? 'all'}`
}

function getBackupContents(backup: BackupItem) {
  return CONTENT_ORDER.filter((content) => (backup.content?.[content]?.length ?? 0) > 0)
}

function formatContentList(contents: BackupContent[]) {
  return contents.map((content) => CONTENT_LABELS[content]).join(', ')
}

async function deleteBackupRequest(name: string) {
  const result = await apiCall<BackupActionResponse>('DELETE', 'backup', { name })
  if (!result.success) throw new Error(result.error ?? 'Не удалось удалить бэкап')
}

function getNewestBackups(backups: BackupItem[]) {
  return [...backups].sort((a, b) => b.mtime.localeCompare(a.mtime))
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б'
  const units = ['Б', 'КБ', 'МБ', 'ГБ']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** index
  return `${value >= 100 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
}

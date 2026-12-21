import { Button } from '@/components/ui/button'
import { UtilityPanel } from '@/components/configuration/UtilityPanel'
import { MihomoGeoFiles, MihomoGeodata } from '@/components/configuration/MihomoGeoFiles'
import {
  IconCopy,
  IconDatabase,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconServer,
  IconWorld,
  IconX,
} from '@tabler/icons-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { apiCall } from '@/lib/api'
import { useAppContext, useModalContext } from '@/lib/store'
import { copyText, cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'

type GeoType = 'domain' | 'ip'
type Core = 'xray' | 'mihomo'
type Catalog = Record<Core, Record<GeoType, string[]>>
type FileStatus = {
  categories: string[]
  status: 'idle' | 'scanning' | 'found' | 'not-found' | 'error'
}
type GeoCategoryItem = { name: string; count: number }
type GeoRecordItem = { kind: string; value: string }

const CORES = ['xray', 'mihomo'] as const
const KINDS = ['domain', 'ip'] as const
const LABEL = { domain: 'GeoSite', ip: 'GeoIP', xray: 'Xray', mihomo: 'Mihomo' } as const

export function GeoScanModal({ embedded = false, compactCatalog = false }: { embedded?: boolean; compactCatalog?: boolean } = {}) {
  const { modals, dispatch } = useModalContext()
  const content = <DatGeoFiles compactCatalog={compactCatalog} />

  if (embedded) return content
  return (
    <UtilityPanel
      open={modals.showGeoScanModal}
      onOpenChange={(open) => dispatch({ type: 'SHOW_MODAL', modal: 'showGeoScanModal', show: open })}
      title="Геофайлы"
      description="Базы доменов и IP для Xray и Mihomo."
    >
      <div className="p-4">{content}</div>
    </UtilityPanel>
  )
}

function compatibilityLabel(cores: Core[]) {
  if (cores.length >= 2) return 'Xray + Mihomo'
  return cores[0] === 'mihomo' ? 'Mihomo' : 'Xray'
}

function compatibilityShort(cores: Core[]) {
  if (cores.length >= 2) return 'Оба'
  return cores[0] === 'mihomo' ? 'Mihomo' : 'Xray'
}

function coreBadgeClass(cores: Core[]) {
  if (cores.length >= 2) {
    return 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
  }
  if (cores[0] === 'mihomo') {
    return 'border border-violet-500/35 bg-violet-500/15 text-violet-700 dark:text-violet-300'
  }
  return 'border border-sky-500/35 bg-sky-500/15 text-sky-700 dark:text-sky-400'
}

function DatGeoFiles({ compactCatalog = false }: { compactCatalog?: boolean }) {
  const { showToast, state } = useAppContext()
  const preferred: Core = state.currentCore === 'mihomo' ? 'mihomo' : 'xray'
  const [core, setCore] = useState<Core>(preferred)
  const [extra, setExtra] = useState<'rules' | 'info' | null>(null)
  const [catalog, setCatalog] = useState<Catalog>({
    xray: { domain: [], ip: [] },
    mihomo: { domain: [], ip: [] },
  })
  const [geoType, setGeoType] = useState<GeoType>('domain')
  const [query, setQuery] = useState('')
  const [scanAll, setScanAll] = useState(false)
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [fileStatuses, setFileStatuses] = useState<Record<string, FileStatus>>({})
  const [scanning, setScanning] = useState(false)
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const uploadInput = useRef<HTMLInputElement>(null)

  const [categories, setCategories] = useState<GeoCategoryItem[]>([])
  const [categoriesLoading, setCategoriesLoading] = useState(false)
  const [categoriesError, setCategoriesError] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('')
  const [records, setRecords] = useState<GeoRecordItem[]>([])
  const [recordsTotal, setRecordsTotal] = useState(0)
  const [recordsPage, setRecordsPage] = useState(0)
  const [recordsLoading, setRecordsLoading] = useState(false)

  function initStatuses(files: string[]) {
    setFileStatuses(Object.fromEntries(files.map((f) => [f, { categories: [], status: 'idle' as const }])))
  }

  async function loadGeoFiles(owner: Core = core, kind: GeoType = geoType, focus = activeFile) {
    setLoading(true)
    const lists = await Promise.all(
      CORES.map(async (c) => {
        try {
          const res = await fetch('/api/geo?core=' + c)
          const data = await res.json()
          if (!res.ok || !data.success) throw new Error()
          return { domain: (data.site_files ?? []) as string[], ip: (data.ip_files ?? []) as string[] }
        } catch {
          showToast('Не удалось загрузить список баз ' + LABEL[c], 'error')
          return { domain: [] as string[], ip: [] as string[] }
        }
      }),
    )
    const next: Catalog = { xray: lists[0], mihomo: lists[1] }
    setCatalog(next)
    const files = next[owner][kind]
    const first = focus && files.includes(focus) ? focus : files[0] ?? null
    setActiveFile(first)
    initStatuses(files)
    setLoading(false)
  }

  useEffect(() => {
    void loadGeoFiles()
  }, [])

  function choose(owner: Core, kind: GeoType, file: string | null) {
    setExtra(null)
    if (owner !== core || kind !== geoType) {
      const files = catalog[owner][kind]
      initStatuses(files)
      if (kind !== geoType) setQuery('')
      setCore(owner)
      setGeoType(kind)
    }
    setActiveFile(file)
  }

  const currentFiles = catalog[core][geoType]
  const currentActiveFile = activeFile && currentFiles.includes(activeFile) ? activeFile : currentFiles[0] || null

  const activeFileCores = useMemo<Core[]>(() => {
    if (!currentActiveFile) return [core]
    const matched = CORES.filter((c) => catalog[c][geoType].includes(currentActiveFile))
    return matched.length ? [...matched] : [core]
  }, [catalog, core, currentActiveFile, geoType])

  useEffect(() => {
    let live = true
    setCategories([])
    setCategoriesError('')
    setSelectedCategory('')
    setRecords([])
    setRecordsTotal(0)
    setRecordsPage(0)
    if (!currentActiveFile) return
    setCategoriesLoading(true)
    void apiCall<{ success: boolean; error?: string; categories?: GeoCategoryItem[] }>(
      'GET',
      `geo/categories?${new URLSearchParams({ file: currentActiveFile, kind: geoType, core })}`,
    )
      .then((result) => {
        if (!result.success) throw new Error(result.error || 'Не удалось открыть базу')
        if (live) {
          const list = result.categories ?? []
          setCategories(list)
          if (list.length > 0) setSelectedCategory(list[0].name)
        }
      })
      .catch((e) => {
        if (live) setCategoriesError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (live) setCategoriesLoading(false)
      })
    return () => {
      live = false
    }
  }, [currentActiveFile, geoType, core])

  useEffect(() => {
    let live = true
    setRecords([])
    setRecordsTotal(0)
    if (!currentActiveFile || !selectedCategory) return
    setRecordsLoading(true)
    void apiCall<{ success: boolean; error?: string; entries?: GeoRecordItem[]; total?: number }>(
      'GET',
      `geo/records?${new URLSearchParams({
        file: currentActiveFile,
        kind: geoType,
        core,
        category: selectedCategory,
        offset: String(recordsPage * 100),
      })}`,
    )
      .then((result) => {
        if (!result.success) throw new Error(result.error || 'Не удалось прочитать записи')
        if (live) {
          setRecords(result.entries ?? [])
          setRecordsTotal(result.total ?? 0)
        }
      })
      .catch(() => {
        if (live) setRecords([])
      })
      .finally(() => {
        if (live) setRecordsLoading(false)
      })
    return () => {
      live = false
    }
  }, [currentActiveFile, geoType, core, selectedCategory, recordsPage])

  async function upload(file: File) {
    if (!file.name.endsWith('.dat') || file.size > 32 * 1024 * 1024 || file.size === 0) {
      showToast('Нужна база .dat размером до 32 МБ', 'error')
      return
    }
    setUploading(true)
    try {
      const response = await fetch(`/api/geo/upload?file=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      })
      if (response.status === 413) throw new Error('База превышает ограничение 32 МБ')
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || 'Не удалось загрузить базу')
      const owner: Core = result.core
      const kind: GeoType = result.kind
      await loadGeoFiles(owner, kind, result.file)
      setCore(owner)
      setGeoType(kind)
      setExtra(null)
      setQuery('')
      showToast(`${result.file} · ${LABEL[kind]} · ${LABEL[owner]}`)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Не удалось загрузить базу', 'error')
    } finally {
      setUploading(false)
      if (uploadInput.current) uploadInput.current.value = ''
    }
  }

  function ruleTagFor(file: string, category: string, targetCore: Core = core) {
    return targetCore === 'mihomo'
      ? `${geoType === 'ip' ? 'geoip' : 'geosite'}:${category.toLowerCase()}`
      : `ext:${file}:${category.toLowerCase()}`
  }

  function copyTag(tag: string) {
    void copyText(tag).then((ok) =>
      showToast(ok ? `Скопировано: ${tag}` : 'Не удалось скопировать', ok ? 'success' : 'error'),
    )
  }

  async function scan() {
    const targetFiles = scanAll ? currentFiles : currentActiveFile ? [currentActiveFile] : []
    if (!query.trim() || targetFiles.length === 0) return
    setScanning(true)
    const endpoint = geoType === 'ip' ? '/api/geo/ip' : '/api/geo/site'
    const paramName = geoType === 'ip' ? 'ip' : 'domain'

    initStatuses(currentFiles)
    for (const file of targetFiles) {
      setFileStatuses((prev) => ({
        ...prev,
        [file]: { status: 'scanning', categories: [] },
      }))
      try {
        const res = await fetch(
          `${endpoint}?file=${encodeURIComponent(file)}&${paramName}=${encodeURIComponent(query.trim())}&core=${core}`,
        )
        const data = await res.json()
        if (!data.success && data.error) {
          showToast(data.error, 'error')
          setFileStatuses((prev) => ({
            ...prev,
            [file]: { status: 'error', categories: [] },
          }))
        } else {
          setFileStatuses((prev) => ({
            ...prev,
            [file]:
              data.success && data.categories?.length
                ? { status: 'found', categories: data.categories }
                : { status: 'not-found', categories: [] },
          }))
        }
      } catch {
        setFileStatuses((prev) => ({
          ...prev,
          [file]: { status: 'error', categories: [] },
        }))
      }
    }
    setScanning(false)
  }

  function clearSearch() {
    setQuery('')
    initStatuses(currentFiles)
  }

  const hasResults = currentFiles.some((file) => fileStatuses[file] && fileStatuses[file].status !== 'idle')
  const trimmedQuery = query.trim().toLowerCase()
  const filteredCategories = trimmedQuery
    ? categories.filter((c) => c.name.toLowerCase().includes(trimmedQuery))
    : categories
  const totalPages = Math.max(1, Math.ceil(recordsTotal / 100))
  const busy = loading || uploading || scanning

  const renderStatusText = (status?: FileStatus) => {
    if (!status || status.status === 'idle') return null
    if (status.status === 'scanning') return <span className="text-muted-foreground text-sm">Проверяем…</span>
    if (status.status === 'found')
      return <span className="text-sm font-medium text-emerald-500">{status.categories.length} категорий</span>
    if (status.status === 'error') return <span className="text-destructive text-sm">Ошибка</span>
    return <span className="text-muted-foreground text-sm">Совпадений нет</span>
  }

  const uniqueFilesForActiveKind = Array.from(new Set(CORES.flatMap((c) => catalog[c][geoType])))

  return (
    <div
      className={cn(
        compactCatalog
          ? 'flex min-w-0 flex-col gap-3'
          : 'grid grid-cols-1 gap-3 lg:min-h-[calc(100dvh-84px)] lg:grid-cols-[290px_minmax(0,1fr)] xl:grid-cols-[310px_minmax(0,1fr)]',
      )}
    >
      <input
        ref={uploadInput}
        type="file"
        accept=".dat"
        className="hidden"
        aria-label="Загрузить геобазу"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void upload(file)
        }}
      />

      {compactCatalog ? (
        /* Simplified single-card GeoFiles layout (1 clean header + unified search + categories/records) */
        <section className="border-border bg-card flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border md:min-h-[calc(100dvh-24px)]">
          <div className="border-border/70 space-y-2.5 border-b p-3.5">
            {/* Row 1: Domain/IP switch + file chips + upload/refresh in ONE compact bar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="border-border bg-input-background flex items-center gap-0.5 rounded-lg border p-0.5">
                  {KINDS.map((kind) => {
                    const isKindActive = !extra && geoType === kind
                    return (
                      <button
                        key={kind}
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const files = Array.from(new Set(CORES.flatMap((c) => catalog[c][kind])))
                          const first = files[0] ?? null
                          const avail = first ? CORES.filter((c) => catalog[c][kind].includes(first)) : [preferred]
                          const owner = avail.includes(preferred) ? preferred : avail[0]
                          choose(owner, kind, first)
                        }}
                        className={cn(
                          'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-sm font-medium transition-colors',
                          isKindActive
                            ? 'bg-primary text-primary-foreground shadow-sm'
                            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                        )}
                      >
                        {kind === 'domain' ? <IconWorld size={14} /> : <IconServer size={14} />}
                        <span>{kind === 'domain' ? 'Домены' : 'IP'}</span>
                      </button>
                    )
                  })}
                  {preferred === 'mihomo' && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setExtra('rules')}
                        className={cn(
                          'inline-flex cursor-pointer items-center rounded-md px-2.5 py-1 text-sm font-medium transition-colors',
                          extra === 'rules'
                            ? 'bg-primary text-primary-foreground shadow-sm'
                            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                        )}
                      >
                        Наборы правил
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setExtra('info')}
                        className={cn(
                          'inline-flex cursor-pointer items-center rounded-md px-2.5 py-1 text-sm font-medium transition-colors',
                          extra === 'info'
                            ? 'bg-primary text-primary-foreground shadow-sm'
                            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                        )}
                      >
                        Форматы
                      </button>
                    </>
                  )}
                </div>

                {!extra && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {uniqueFilesForActiveKind.map((file) => {
                      const available = CORES.filter((c) => catalog[c][geoType].includes(file))
                      const owner = available.includes(preferred) ? preferred : available[0]
                      const active = currentActiveFile === file
                      return (
                        <button
                          key={file}
                          disabled={busy}
                          type="button"
                          aria-pressed={active}
                          onClick={() => choose(active ? core : owner, geoType, file)}
                          className={cn(
                            'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors',
                            active
                              ? 'border-primary/70 bg-primary/15 text-foreground font-medium'
                              : 'border-border/70 bg-input-background/60 text-muted-foreground hover:bg-input-background hover:text-foreground',
                          )}
                        >
                          <span>{file}</span>
                        </button>
                      )
                    })}
                    <span className="text-muted-foreground pl-1 text-xs tabular-nums">
                      {categoriesLoading ? 'Загрузка…' : `${categories.length} кат.`}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => uploadInput.current?.click()}>
                  <IconPlus size={15} />
                  {uploading ? 'Загрузка…' : 'Загрузить .dat'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  title="Обновить список баз"
                  aria-label="Обновить список"
                  disabled={busy}
                  onClick={() => void loadGeoFiles()}
                >
                  <IconRefresh size={15} />
                </Button>
              </div>
            </div>

            {/* Row 2: Single unified search/check bar */}
            {!extra && currentActiveFile && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px] flex-1">
                  <Input
                    value={query}
                    disabled={busy}
                    aria-label="Поиск категории или проверка домена / IP"
                    className="pr-9"
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !scanning && query.trim()) void scan()
                    }}
                    placeholder={
                      geoType === 'ip'
                        ? 'Поиск категории или проверка IP (например, ru или 1.1.1.1)…'
                        : 'Поиск категории или проверка домена (например, youtube или youtube.com)…'
                    }
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={clearSearch}
                      aria-label="Очистить поиск"
                      className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer p-0.5"
                    >
                      <IconX size={15} />
                    </button>
                  )}
                </div>
                {currentFiles.length > 1 && (
                  <label className="text-muted-foreground flex cursor-pointer items-center gap-1.5 text-xs select-none">
                    <input
                      type="checkbox"
                      checked={scanAll}
                      onChange={(e) => setScanAll(e.target.checked)}
                      className="accent-primary size-3.5 rounded"
                    />
                    Во всех базах ({currentFiles.length})
                  </label>
                )}
                <Button size="sm" onClick={() => void scan()} disabled={uploading || scanning || !query.trim()}>
                  <IconSearch size={15} />
                  {scanning ? 'Проверяем…' : 'Проверить'}
                </Button>
              </div>
            )}

            {!extra && hasResults && (
              <div className="border-border/60 grid gap-2 border-t pt-2.5 sm:grid-cols-2">
                {currentFiles
                  .filter((f) => fileStatuses[f] && fileStatuses[f].status !== 'idle')
                  .map((file) => {
                    const status = fileStatuses[file]
                    return (
                      <div key={file} className="border-border/60 bg-input-background/70 space-y-2 rounded-lg border p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium">{file}</span>
                          {renderStatusText(status)}
                        </div>
                        {status.categories.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {status.categories.map((category) => (
                              <button
                                type="button"
                                key={category}
                                className="bg-primary/15 text-primary hover:bg-primary/25 cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
                                onClick={() => copyTag(ruleTagFor(file, category, preferred))}
                                title="Нажмите, чтобы скопировать тег"
                              >
                                {category}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
              </div>
            )}
          </div>

          {extra ? (
            <div className="p-4">{extra === 'rules' ? <MihomoGeoFiles /> : <MihomoGeodata />}</div>
          ) : (
            currentActiveFile && (
              <>
                {categoriesError && (
                  <p role="alert" className="text-destructive px-4 pt-3 text-sm">
                    {categoriesError}
                  </p>
                )}
                <div className="grid min-h-[480px] flex-1 grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)]">
                  <div className="border-border/70 flex max-h-[300px] flex-col overflow-y-auto border-b p-2 lg:max-h-[calc(100vh-205px)] lg:border-r lg:border-b-0">
                    {categoriesLoading ? (
                      <span className="text-muted-foreground p-2 text-sm">Загрузка категорий…</span>
                    ) : filteredCategories.length ? (
                      <div className="space-y-0.5">
                        {filteredCategories.map((item) => {
                          const active = selectedCategory === item.name
                          return (
                            <button
                              type="button"
                              key={item.name}
                              onClick={() => {
                                setSelectedCategory(item.name)
                                setRecordsPage(0)
                              }}
                              className={cn(
                                'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-sm transition-colors',
                                active
                                  ? 'border-primary bg-primary text-primary-foreground font-medium'
                                  : 'border-transparent text-foreground hover:bg-input-background',
                              )}
                            >
                              <span className="min-w-0 truncate">{item.name}</span>
                              <span
                                className={cn(
                                  'shrink-0 font-mono text-xs tabular-nums',
                                  active ? 'text-primary-foreground/85' : 'text-muted-foreground',
                                )}
                              >
                                {item.count}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    ) : (
                      <span className="text-muted-foreground p-2 text-sm">
                        Категории не найдены — нажмите «Проверить»
                      </span>
                    )}
                  </div>

                  <div className="flex min-w-0 flex-col">
                    {selectedCategory ? (
                      <>
                        <div className="border-border/60 bg-input-background/40 flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <code className="border-border bg-input-background rounded-md border px-2.5 py-1 font-mono text-sm">
                              {ruleTagFor(currentActiveFile, selectedCategory, preferred)}
                            </code>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => copyTag(ruleTagFor(currentActiveFile, selectedCategory, preferred))}
                            >
                              <IconCopy size={14} />
                              Скопировать
                            </Button>
                          </div>

                          <div className="flex items-center gap-2 text-sm">
                            <span className="text-muted-foreground tabular-nums">
                              {recordsTotal} записей · {recordsPage + 1}/{totalPages}
                            </span>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={recordsLoading || recordsPage === 0}
                              onClick={() => setRecordsPage((p) => p - 1)}
                            >
                              Назад
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={recordsLoading || (recordsPage + 1) * 100 >= recordsTotal}
                              onClick={() => setRecordsPage((p) => p + 1)}
                            >
                              Далее
                            </Button>
                          </div>
                        </div>

                        <div className="max-h-[420px] flex-1 overflow-y-auto p-3 lg:max-h-[calc(100vh-260px)]">
                          {recordsLoading ? (
                            <div className="text-muted-foreground p-2 text-sm">Загрузка записей…</div>
                          ) : records.length ? (
                            <div className="divide-border/40 border-border/60 bg-input-background/40 divide-y rounded-lg border">
                              {records.map((row, idx) => (
                                <div
                                  key={`${row.kind}-${row.value}-${idx}`}
                                  className="hover:bg-input-background/80 flex items-center justify-between gap-3 px-3 py-1.5 font-mono text-sm transition-colors"
                                >
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    <span className="bg-card text-muted-foreground border-border/60 shrink-0 rounded border px-1.5 py-0.5 text-xs">
                                      {row.kind}
                                    </span>
                                    <span className="min-w-0 truncate">{row.value}</span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => copyTag(row.value)}
                                    className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer p-1 transition-colors"
                                    title="Скопировать значение"
                                    aria-label={`Скопировать ${row.value}`}
                                  >
                                    <IconCopy size={14} />
                                  </button>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="text-muted-foreground p-2 text-sm">Записей нет</div>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="text-muted-foreground flex flex-1 items-center justify-center p-6 text-sm">
                        Выберите категорию слева, чтобы посмотреть записи
                      </div>
                    )}
                  </div>
                </div>
              </>
            )
          )}
        </section>
      ) : (
        /* Left unified catalog (Xray & Mihomo together, color-coded by core) */
        <aside className="border-border bg-card flex flex-col gap-4 rounded-xl border p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-ui-section flex items-center gap-2 font-semibold">
              <IconDatabase size={18} className="text-primary" />
              Геофайлы
            </h2>
            <Button
              size="sm"
              variant="outline"
              title="Обновить список баз"
              aria-label="Обновить список"
              disabled={busy}
              onClick={() => void loadGeoFiles()}
            >
              <IconRefresh size={16} />
            </Button>
          </div>

          <Button size="sm" className="w-full" disabled={busy} onClick={() => uploadInput.current?.click()}>
            <IconPlus size={16} />
            {uploading ? 'Загрузка…' : 'Добавить базу (.dat)'}
          </Button>

          <div className="space-y-4">
            {KINDS.map((kind) => {
              const uniqueFiles = Array.from(new Set(CORES.flatMap((c) => catalog[c][kind])))
              return (
                <div key={kind} className="space-y-1.5">
                  <div className="text-muted-foreground flex items-center gap-1.5 px-1 text-xs font-medium uppercase tracking-wide">
                    {kind === 'domain' ? <IconWorld size={15} /> : <IconServer size={15} />}
                    <span>
                      {LABEL[kind]} · {kind === 'domain' ? 'Домены' : 'IP-адреса'}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {uniqueFiles.length === 0 ? (
                      <p className="text-muted-foreground px-2 py-1.5 text-sm">Нет файлов</p>
                    ) : (
                      uniqueFiles.map((file) => {
                        const available = CORES.filter((c) => catalog[c][kind].includes(file))
                        const owner = available.includes(preferred) ? preferred : available[0]
                        const active = !extra && geoType === kind && currentActiveFile === file
                        return (
                          <button
                            key={file}
                            disabled={busy}
                            type="button"
                            aria-pressed={active}
                            onClick={() => choose(active ? core : owner, kind, file)}
                            className={cn(
                              'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors',
                              active
                                ? 'border-primary/70 bg-primary/15 text-foreground font-medium'
                                : 'border-transparent text-foreground/90 hover:bg-input-background',
                            )}
                          >
                            <span className="min-w-0 truncate">{file}</span>
                            <span
                              className={cn(
                                'shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium',
                                coreBadgeClass([...available]),
                              )}
                              title={`Подходит для: ${compatibilityLabel([...available])}`}
                            >
                              {compatibilityShort([...available])}
                            </span>
                          </button>
                        )
                      })
                    )}

                    {kind === 'domain' && (
                      <button
                        type="button"
                        disabled={busy}
                        aria-pressed={extra === 'rules'}
                        onClick={() => setExtra('rules')}
                        className={cn(
                          'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors',
                          extra === 'rules'
                            ? 'border-primary/70 bg-primary/15 text-foreground font-medium'
                            : 'border-transparent text-foreground/90 hover:bg-input-background',
                        )}
                      >
                        <span className="min-w-0 truncate">Наборы правил</span>
                        <span className={cn('shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium', coreBadgeClass(['mihomo']))}>
                          Mihomo
                        </span>
                      </button>
                    )}

                    {kind === 'ip' && (
                      <button
                        type="button"
                        disabled={busy}
                        aria-pressed={extra === 'info'}
                        onClick={() => setExtra('info')}
                        className={cn(
                          'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors',
                          extra === 'info'
                            ? 'border-primary/70 bg-primary/15 text-foreground font-medium'
                            : 'border-transparent text-foreground/90 hover:bg-input-background',
                        )}
                      >
                        <span className="min-w-0 truncate">Форматы и размеры</span>
                        <span className={cn('shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium', coreBadgeClass(['mihomo']))}>
                          Mihomo
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </aside>
      )}

      {/* Right workspace (only in classic 2-column mode) */}
      {!compactCatalog && (extra ? (
        <section className="border-border bg-card min-w-0 rounded-xl border p-4">
          {extra === 'rules' ? <MihomoGeoFiles /> : <MihomoGeodata />}
        </section>
      ) : (
        currentActiveFile && (
          <section className="border-border bg-card flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border">
            {/* Single unified top bar: file info + ONE smart search/check bar */}
            <div className="border-border/70 space-y-3 border-b p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-ui-section font-semibold">{currentActiveFile}</h3>
                  <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', coreBadgeClass(activeFileCores))}>
                    {compatibilityLabel(activeFileCores)}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {categoriesLoading ? 'Загрузка…' : `Категорий: ${categories.length}`}
                  </span>
                </div>

                {currentFiles.length > 1 && (
                  <div className="border-border bg-input-background flex shrink-0 items-center rounded-lg border p-0.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setScanAll(false)}
                      className={cn(
                        'cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                        !scanAll ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      Текущая база
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setScanAll(true)}
                      className={cn(
                        'cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                        scanAll ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      Все ({currentFiles.length})
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[240px] flex-1">
                  <Input
                    value={query}
                    disabled={busy}
                    aria-label="Поиск категории или проверка домена / IP"
                    className="pr-9"
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !scanning && query.trim()) void scan()
                    }}
                    placeholder={
                      geoType === 'ip'
                        ? 'Поиск категории или проверка IP (например, ru или 1.1.1.1)…'
                        : 'Поиск категории или проверка домена (например, youtube или youtube.com)…'
                    }
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={clearSearch}
                      aria-label="Очистить поиск"
                      className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer p-0.5"
                    >
                      <IconX size={15} />
                    </button>
                  )}
                </div>
                <Button onClick={() => void scan()} disabled={uploading || scanning || !query.trim()}>
                  <IconSearch size={16} />
                  {scanning ? 'Проверяем…' : 'Проверить'}
                </Button>
              </div>

              {hasResults && (
                <div className="border-border/60 grid gap-2 border-t pt-3 sm:grid-cols-2">
                  {currentFiles
                    .filter((f) => fileStatuses[f] && fileStatuses[f].status !== 'idle')
                    .map((file) => {
                      const status = fileStatuses[file]
                      return (
                        <div key={file} className="border-border/60 bg-input-background/70 space-y-2 rounded-lg border p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium">{file}</span>
                            {renderStatusText(status)}
                          </div>
                          {status.categories.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {status.categories.map((category) => (
                                <button
                                  type="button"
                                  key={category}
                                  className="bg-primary/15 text-primary hover:bg-primary/25 cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
                                  onClick={() => copyTag(ruleTagFor(file, category))}
                                  title="Нажмите, чтобы скопировать тег"
                                >
                                  {category}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                </div>
              )}
            </div>

            {categoriesError && (
              <p role="alert" className="text-destructive px-4 pt-3 text-sm">
                {categoriesError}
              </p>
            )}

            {/* Split Categories list + Records viewer */}
            <div className="grid min-h-[480px] flex-1 grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)]">
              {/* Categories sidebar */}
              <div className="border-border/70 flex max-h-[300px] flex-col overflow-y-auto border-b p-2.5 lg:max-h-[calc(100vh-235px)] lg:border-r lg:border-b-0">
                {categoriesLoading ? (
                  <span className="text-muted-foreground p-2 text-sm">Загрузка категорий…</span>
                ) : filteredCategories.length ? (
                  <div className="space-y-1">
                    {filteredCategories.map((item) => {
                      const active = selectedCategory === item.name
                      return (
                        <button
                          type="button"
                          key={item.name}
                          onClick={() => {
                            setSelectedCategory(item.name)
                            setRecordsPage(0)
                          }}
                          className={cn(
                            'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors',
                            active
                              ? 'border-primary bg-primary text-primary-foreground font-medium'
                              : 'border-transparent text-foreground hover:bg-input-background',
                          )}
                        >
                          <span className="min-w-0 truncate">{item.name}</span>
                          <span
                            className={cn(
                              'shrink-0 font-mono text-xs tabular-nums',
                              active ? 'text-primary-foreground/85' : 'text-muted-foreground',
                            )}
                          >
                            {item.count}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <span className="text-muted-foreground p-2 text-sm">
                    Категории по фильтру не найдены — нажмите «Проверить», чтобы поискать внутри записей
                  </span>
                )}
              </div>

              {/* Records viewer */}
              <div className="flex min-w-0 flex-col">
                {selectedCategory ? (
                  <>
                    <div className="border-border/60 bg-input-background/40 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="border-border bg-input-background rounded-md border px-2.5 py-1 font-mono text-sm">
                          {ruleTagFor(currentActiveFile, selectedCategory, activeFileCores.includes('xray') ? 'xray' : 'mihomo')}
                        </code>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            copyTag(
                              ruleTagFor(
                                currentActiveFile,
                                selectedCategory,
                                activeFileCores.includes('xray') ? 'xray' : 'mihomo',
                              ),
                            )
                          }
                        >
                          <IconCopy size={14} />
                          {activeFileCores.length >= 2 ? 'Xray' : 'Скопировать'}
                        </Button>
                        {activeFileCores.length >= 2 && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => copyTag(ruleTagFor(currentActiveFile, selectedCategory, 'mihomo'))}
                            title={ruleTagFor(currentActiveFile, selectedCategory, 'mihomo')}
                          >
                            <IconCopy size={14} />
                            Mihomo
                          </Button>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-sm">
                        <span className="text-muted-foreground tabular-nums">
                          {recordsTotal} записей · {recordsPage + 1}/{totalPages}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={recordsLoading || recordsPage === 0}
                          onClick={() => setRecordsPage((p) => p - 1)}
                        >
                          Назад
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={recordsLoading || (recordsPage + 1) * 100 >= recordsTotal}
                          onClick={() => setRecordsPage((p) => p + 1)}
                        >
                          Далее
                        </Button>
                      </div>
                    </div>

                    <div className="max-h-[420px] flex-1 overflow-y-auto p-3 lg:max-h-[calc(100vh-295px)]">
                      {recordsLoading ? (
                        <div className="text-muted-foreground p-2 text-sm">Загрузка записей…</div>
                      ) : records.length ? (
                        <div className="divide-border/40 border-border/60 bg-input-background/40 divide-y rounded-lg border">
                          {records.map((row, idx) => (
                            <div
                              key={`${row.kind}-${row.value}-${idx}`}
                              className="hover:bg-input-background/80 flex items-center justify-between gap-3 px-3 py-1.5 font-mono text-sm transition-colors"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <span className="bg-card text-muted-foreground border-border/60 shrink-0 rounded border px-1.5 py-0.5 text-xs">
                                  {row.kind}
                                </span>
                                <span className="min-w-0 truncate">{row.value}</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => copyTag(row.value)}
                                className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer p-1 transition-colors"
                                title="Скопировать значение"
                                aria-label={`Скопировать ${row.value}`}
                              >
                                <IconCopy size={14} />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-muted-foreground p-2 text-sm">Записей нет</div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="text-muted-foreground flex flex-1 items-center justify-center p-6 text-sm">
                    Выберите категорию слева, чтобы посмотреть записи
                  </div>
                )}
              </div>
            </div>
          </section>
        )
      ))}
    </div>
  )
}

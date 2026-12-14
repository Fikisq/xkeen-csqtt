import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { IconClock, IconLink, IconPencil, IconPlus, IconRefresh, IconTrash } from '@tabler/icons-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiCall, clashFetch } from '@/lib/api'
import { addMihomoProvider, listMihomoProviders, removeMihomoProvider } from '@/lib/mihomoSubscription'
import { useAppContext } from '@/lib/store'
import { countXraySubscriptionNodes, removeXraySubscription, xrayConfigFromSubscription } from '@/lib/xraySubscription'
import { cn } from '@/lib/utils'

interface SubscriptionEntry {
  id: string
  url: string
  allowLan: boolean
  hwid?: string
}

interface SetupResponse {
  success: boolean
  content?: string
  subscriptions?: SubscriptionEntry[]
  subscriptionUrl?: string
  subscriptionAllowLan?: boolean
  error?: string
}

interface ConfigItem {
  file: string
  content: string
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return 'Сохранённая подписка'
  }
}

function tryDecodeBase64(raw: string): string {
  const clean = raw.trim()
  if (!clean || clean.includes('://') || clean.includes('\n')) return ''
  try {
    const bytes = Uint8Array.from(atob(clean.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return ''
  }
}

function detectSubscriptionCore(content: string, url: string): 'xray' | 'mihomo' {
  const checkText = (text: string): 'xray' | 'mihomo' | null => {
    const t = text.trim()
    if (!t) return null
    if (t.startsWith('{') || t.startsWith('[')) return 'xray'
    if (/^(proxies|proxy-groups|proxy-providers|rules)\s*:/m.test(t) || /^\s*-\s*name\s*:\s*.+[\r\n]+\s*type\s*:/m.test(t)) {
      return 'mihomo'
    }
    if (/^(vless|vmess|trojan|ss|hysteria2|hy2):\/\//im.test(t)) return 'xray'
    return null
  }

  const direct = checkText(content)
  if (direct) return direct

  const decoded = tryDecodeBase64(content)
  const fromDecoded = decoded ? checkText(decoded) : null
  if (fromDecoded) return fromDecoded

  if (/(clash|mihomo|\.ya?ml(?:$|[?#]))/i.test(url)) return 'mihomo'
  return 'xray'
}

function useSubscriptionsData({ active = true, onApplied }: { active?: boolean; onApplied?: () => Promise<unknown> }) {
  const { state, dispatch, showToast } = useAppContext()
  const isXrayActive = state.currentCore === 'xray'
  const isMihomoActive = state.currentCore === 'mihomo'
  const xrayInstalled = state.availableCores.includes('xray')
  const mihomoInstalled = state.availableCores.includes('mihomo')

  const [xrayContent, setXrayContent] = useState('')
  const [xrayEntries, setXrayEntries] = useState<SubscriptionEntry[]>([])
  const [hwidEdits, setHwidEdits] = useState<Record<string, string>>({})
  const [xrayLoading, setXrayLoading] = useState(false)
  const [xrayBusy, setXrayBusy] = useState(false)
  const [xrayError, setXrayError] = useState('')
  const [confirmXrayDelete, setConfirmXrayDelete] = useState<string | null>(null)

  const [mihomoConfig, setMihomoConfig] = useState<ConfigItem | null>(null)
  const [mihomoLoading, setMihomoLoading] = useState(false)
  const [mihomoBusy, setMihomoBusy] = useState(false)
  const [mihomoError, setMihomoError] = useState('')
  const [confirmMihomoDelete, setConfirmMihomoDelete] = useState<string | null>(null)

  const [newUrl, setNewUrl] = useState('')
  const [newHwid, setNewHwid] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState('')
  const [refreshingAll, setRefreshingAll] = useState(false)

  const mihomoProviders = useMemo(() => {
    try {
      return mihomoConfig ? listMihomoProviders(mihomoConfig.content) : []
    } catch {
      return []
    }
  }, [mihomoConfig])

  const loadXray = useCallback(async () => {
    if (!xrayInstalled) return
    setXrayLoading(true)
    setXrayError('')
    try {
      const result = await apiCall<SetupResponse>('GET', 'xray-config')
      if (!result.success) throw new Error(result.error || 'Не удалось загрузить Xray JSON')
      setContentFromSetup(result)
    } catch (cause) {
      setXrayError(cause instanceof Error ? cause.message : 'Не удалось загрузить подписки Xray')
    } finally {
      setXrayLoading(false)
    }

    function setContentFromSetup(result: SetupResponse) {
      setXrayContent(result.content ?? '')
      setXrayEntries(
        result.subscriptions ??
          (result.subscriptionUrl ? [{ id: 'legacy', url: result.subscriptionUrl, allowLan: !!result.subscriptionAllowLan }] : []),
      )
    }
  }, [xrayInstalled])

  const loadMihomo = useCallback(async () => {
    if (!mihomoInstalled) return
    setMihomoLoading(true)
    setMihomoError('')
    try {
      const result = await apiCall<{ success: boolean; configs?: ConfigItem[]; error?: string }>('GET', 'configs?core=mihomo')
      if (!result.success) throw new Error(result.error || 'Не удалось прочитать Mihomo')
      const found =
        result.configs?.find((item) => item.file === '/opt/etc/mihomo/config.yaml') ||
        result.configs?.find((item) => item.file.endsWith('/config.yaml') || item.file === 'config.yaml') ||
        null
      if (!found) throw new Error('config.yaml Mihomo не найден')
      setMihomoConfig(found)
    } catch (cause) {
      setMihomoError(cause instanceof Error ? cause.message : 'Ошибка загрузки Mihomo')
    } finally {
      setMihomoLoading(false)
    }
  }, [mihomoInstalled])

  useEffect(() => {
    if (!active) return
    setConfirmXrayDelete(null)
    setConfirmMihomoDelete(null)
    setHwidEdits({})
    setAddError('')
    void loadXray()
    void loadMihomo()
  }, [active, loadXray, loadMihomo])

  async function saveXray(nextContent: string, nextEntries: SubscriptionEntry[], successText: string, previousContent = xrayContent, silentToast = false) {
    try {
      const put = await apiCall<{ success: boolean; error?: string; warning?: string }>('PUT', 'xray-config', {
        content: nextContent,
        previousContent,
        subscriptions: nextEntries,
        liveApply: isXrayActive,
      })
      if (!put.success || put.warning) throw new Error(put.error || put.warning || 'Xray не принял конфигурацию')
      setXrayContent(nextContent)
      setXrayEntries(nextEntries)
      setConfirmXrayDelete(null)
      await onApplied?.().catch(() => {
        if (!silentToast) showToast('Подписка сохранена. Обновите страницу, чтобы перечитать карточки')
      })
      if (!silentToast && successText) showToast(successText)
    } catch (cause) {
      if (isXrayActive) {
        const status = await apiCall<{ success: boolean; running: boolean }>('GET', 'control').catch(() => null)
        dispatch({ type: 'SET_SERVICE_STATUS', status: status?.running ? 'running' : 'stopped' })
      }
      const latest = await apiCall<SetupResponse>('GET', 'xray-config').catch(() => null)
      if (latest?.success) {
        setXrayContent(latest.content ?? '')
        setXrayEntries(
          latest.subscriptions ??
            (latest.subscriptionUrl ? [{ id: 'legacy', url: latest.subscriptionUrl, allowLan: !!latest.subscriptionAllowLan }] : []),
        )
      }
      throw cause
    }
  }

  async function previewSubscription(subscriptionUrl: string, subHwid = ''): Promise<string> {
    if (!/^https:\/\/[^\s]+$/i.test(subscriptionUrl)) throw new Error('Нужна HTTPS ссылка подписки')
    const result = await apiCall<{ success: boolean; content?: string; error?: string }>('POST', 'subscription/preview', {
      url: subscriptionUrl,
      allow_lan: true,
      hwid: subHwid,
    })
    if (!result.success || !result.content) throw new Error(result.error || 'Подписка не загрузилась')
    return result.content
  }

  async function saveMihomo(nextContent: string, message: string, silentToast = false) {
    if (!mihomoConfig) throw new Error('config.yaml не загружен')
    let saved = false
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('PUT', 'configs?core=mihomo&validate=mihomo', {
        file: mihomoConfig.file,
        content: nextContent,
      })
      if (!result.success) throw new Error(result.error || 'Mihomo не принял конфигурацию')
      saved = true
      if (isMihomoActive && state.serviceStatus === 'running') {
        await clashFetch(state.clashApiPort ?? '', 'configs?force=true', {
          method: 'PUT',
          secret: state.clashApiSecret,
          unix: state.clashApiUnix,
          body: { path: mihomoConfig.file, payload: '' },
          retry: false,
        })
      }
      setMihomoConfig({ ...mihomoConfig, content: nextContent })
      await onApplied?.().catch(() => null)
      if (!silentToast && message) showToast(message)
    } catch (cause) {
      if (saved) {
        const rollback = await apiCall<{ success: boolean }>('PUT', 'configs?core=mihomo&validate=mihomo', {
          file: mihomoConfig.file,
          content: mihomoConfig.content,
        }).catch(() => null)
        if (rollback?.success && isMihomoActive && state.serviceStatus === 'running') {
          await clashFetch(state.clashApiPort ?? '', 'configs?force=true', {
            method: 'PUT',
            secret: state.clashApiSecret,
            unix: state.clashApiUnix,
            body: { path: mihomoConfig.file, payload: '' },
            retry: false,
          }).catch(() => null)
        }
      }
      throw cause
    }
  }

  async function addAuto() {
    const trimmed = newUrl.trim()
    const subHwid = newHwid.trim()
    setAdding(true)
    setAddError('')
    try {
      const previewContent = await previewSubscription(trimmed, subHwid)
      const detected = detectSubscriptionCore(previewContent, trimmed)

      if (detected === 'mihomo') {
        if (!mihomoInstalled || !mihomoConfig) throw new Error('Определена подписка Mihomo, но config.yaml Mihomo не найден')
        if (mihomoProviders.some((p) => p.url === trimmed)) throw new Error('Эта подписка уже есть в Mihomo')
        const id = `subscription_${Date.now().toString(36)}`
        await saveMihomo(addMihomoProvider(mihomoConfig.content, id, trimmed), 'Определено как Mihomo · подписка добавлена')
      } else {
        if (!xrayInstalled) throw new Error('Определена подписка Xray, но ядро Xray не установлено')
        if (xrayEntries.length >= 8) throw new Error('Для Xray можно добавить не более 8 подписок')
        if (xrayEntries.some((e) => e.url === trimmed)) throw new Error('Эта подписка уже есть в Xray')
        const id = `s${Date.now().toString(36)}`
        const generated = xrayConfigFromSubscription(previewContent, xrayContent, id)
        await saveXray(
          generated.json,
          [...xrayEntries, { id, url: trimmed, allowLan: true, hwid: subHwid }],
          `Определено как Xray · добавлено ${generated.count} узлов`,
        )
      }

      setNewUrl('')
      setNewHwid('')
    } catch (cause) {
      setAddError(cause instanceof Error ? cause.message : 'Не удалось добавить подписку')
    } finally {
      setAdding(false)
    }
  }

  async function addXrayOnly(url: string, hwid: string) {
    const trimmed = url.trim()
    if (xrayEntries.length >= 8) return setXrayError('Можно добавить не более 8 подписок')
    if (xrayEntries.some((entry) => entry.url === trimmed)) return setXrayError('Эта подписка уже добавлена')
    setXrayBusy(true)
    setXrayError('')
    try {
      const id = `s${Date.now().toString(36)}`
      const generated = xrayConfigFromSubscription(await previewSubscription(trimmed, hwid.trim()), xrayContent, id)
      await saveXray(
        generated.json,
        [...xrayEntries, { id, url: trimmed, allowLan: true, hwid: hwid.trim() }],
        `Подписка Xray добавлена: ${generated.count} узлов`,
      )
      setNewUrl('')
      setNewHwid('')
    } catch (cause) {
      setXrayError(cause instanceof Error ? cause.message : 'Не удалось добавить подписку')
    } finally {
      setXrayBusy(false)
    }
  }

  async function refreshXray(entry: SubscriptionEntry, silentToast = false) {
    setXrayBusy(true)
    setXrayError('')
    try {
      const latest = await apiCall<SetupResponse>('GET', 'xray-config')
      if (!latest.success || !latest.content || !latest.subscriptions) throw new Error(latest.error || 'Не удалось перечитать подписки')
      const current = latest.subscriptions.find((item) => item.id === entry.id)
      if (!current) throw new Error('Подписка уже удалена')
      const effectiveHwid = hwidEdits[entry.id] !== undefined ? hwidEdits[entry.id].trim() : current.hwid || ''
      setXrayContent(latest.content)
      setXrayEntries(latest.subscriptions)
      const generated = xrayConfigFromSubscription(await previewSubscription(current.url, effectiveHwid), latest.content, entry.id)
      await saveXray(
        generated.json,
        latest.subscriptions.map((item) => (item.id === entry.id ? { ...item, allowLan: true, hwid: effectiveHwid } : item)),
        `Подписка Xray обновлена: ${generated.count} узлов`,
        latest.content,
        silentToast,
      )
      setHwidEdits((edits) => {
        const next = { ...edits }
        delete next[entry.id]
        return next
      })
    } catch (cause) {
      setXrayError(cause instanceof Error ? cause.message : 'Не удалось обновить подписку')
      throw cause
    } finally {
      setXrayBusy(false)
    }
  }

  async function removeXray(entry: SubscriptionEntry) {
    setXrayBusy(true)
    setXrayError('')
    try {
      await saveXray(
        removeXraySubscription(xrayContent, entry.id),
        xrayEntries.filter((item) => item.id !== entry.id),
        'Подписка Xray удалена',
      )
    } catch (cause) {
      setXrayError(cause instanceof Error ? cause.message : 'Не удалось удалить подписку')
    } finally {
      setXrayBusy(false)
    }
  }

  async function refreshMihomo(provider: { name: string; url: string }, silentToast = false) {
    setMihomoBusy(true)
    setMihomoError('')
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('POST', 'mihomo/subscription-refresh', {
        name: provider.name,
      })
      if (!result.success) throw new Error(result.error || 'Не удалось обновить подписку')
      if (isMihomoActive && state.serviceStatus === 'running' && mihomoConfig) {
        await clashFetch(state.clashApiPort ?? '', 'configs?force=true', {
          method: 'PUT',
          secret: state.clashApiSecret,
          unix: state.clashApiUnix,
          body: { path: mihomoConfig.file, payload: '' },
          retry: false,
        })
      }
      await onApplied?.().catch(() => null)
      if (!silentToast) showToast(`Подписка ${hostname(provider.url)} обновлена`)
    } catch (cause) {
      setMihomoError(cause instanceof Error ? cause.message : 'Не удалось обновить подписку')
      throw cause
    } finally {
      setMihomoBusy(false)
    }
  }

  async function removeMihomo(nameToRemove: string) {
    setMihomoBusy(true)
    setMihomoError('')
    try {
      if (!mihomoConfig) throw new Error('config.yaml не загружен')
      await saveMihomo(removeMihomoProvider(mihomoConfig.content, nameToRemove), 'Подписка Mihomo удалена')
      setConfirmMihomoDelete(null)
    } catch (cause) {
      setMihomoError(cause instanceof Error ? cause.message : 'Не удалось удалить подписку')
    } finally {
      setMihomoBusy(false)
    }
  }

  async function refreshAll() {
    if (!xrayEntries.length && !mihomoProviders.length) return
    setRefreshingAll(true)
    setAddError('')
    let updated = 0
    let failed = 0
    for (const entry of xrayEntries) {
      try {
        await refreshXray(entry, true)
        updated += 1
      } catch {
        failed += 1
      }
    }
    for (const provider of mihomoProviders) {
      try {
        await refreshMihomo(provider, true)
        updated += 1
      } catch {
        failed += 1
      }
    }
    setRefreshingAll(false)
    if (failed === 0) {
      showToast(`Обновлено подписок: ${updated}`)
    } else {
      showToast(`Обновлено: ${updated}, ошибок: ${failed}`, 'error')
    }
  }

  return {
    isXrayActive,
    isMihomoActive,
    xrayContent,
    xrayEntries,
    hwidEdits,
    setHwidEdits,
    xrayLoading,
    xrayBusy,
    xrayError,
    confirmXrayDelete,
    setConfirmXrayDelete,
    addXrayOnly,
    refreshXray,
    removeXray,
    mihomoProviders,
    mihomoLoading,
    mihomoBusy,
    mihomoError,
    confirmMihomoDelete,
    setConfirmMihomoDelete,
    refreshMihomo,
    removeMihomo,
    newUrl,
    setNewUrl,
    newHwid,
    setNewHwid,
    adding,
    addError,
    addAuto,
    refreshingAll,
    refreshAll,
  }
}

const SUB_META_KEY = 'xkeen-subscription-meta-v1'
const SUB_TIMER_KEY = 'xkeen-subscription-refresh-hours'
const REFRESH_TIMER_OPTIONS = [
  { value: '0', label: 'Выкл' },
  { value: '1', label: '1 ч' },
  { value: '2', label: '2 ч' },
  { value: '6', label: '6 ч' },
  { value: '12', label: '12 ч' },
  { value: '24', label: '24 ч' },
  { value: '168', label: '7 дн' },
  { value: 'custom', label: 'Свой' },
]
const PRESET_TIMER_VALUES = new Set(['0', '1', '2', '6', '12', '24', '168'])

type EditingSub =
  | { core: 'xray'; id: string; comment: string; url: string; hwid: string }
  | { core: 'mihomo'; name: string; comment: string; url: string }

function readSubComments(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(SUB_META_KEY) || '{}')
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

export function UnifiedSubscriptions({ onApplied }: { embedded?: boolean; onApplied?: () => Promise<unknown> }) {
  const subs = useSubscriptionsData({ active: true, onApplied })
  const { showToast } = useAppContext()
  const [newComment, setNewComment] = useState('')
  const [comments, setComments] = useState<Record<string, string>>(() => readSubComments())
  const [refreshTimer, setRefreshTimer] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(SUB_TIMER_KEY) || '24'
      return PRESET_TIMER_VALUES.has(saved) ? saved : 'custom'
    } catch {
      return '24'
    }
  })
  const [customHours, setCustomHours] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(SUB_TIMER_KEY) || ''
      return saved && !PRESET_TIMER_VALUES.has(saved) ? saved : '1.5'
    } catch {
      return '1.5'
    }
  })
  const [editing, setEditing] = useState<EditingSub | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const anyBusy = subs.adding || subs.refreshingAll || subs.xrayBusy || subs.mihomoBusy || savingEdit
  const totalCount = subs.xrayEntries.length + subs.mihomoProviders.length

  useEffect(() => {
    let active = true
    void apiCall<{ success?: boolean; autoRefreshHours?: number; comments?: Record<string, string> }>('GET', 'subscriptions/meta')
      .then((res) => {
        if (!active || !res?.success) return
        if (res.comments && typeof res.comments === 'object') {
          setComments(res.comments)
          try { localStorage.setItem(SUB_META_KEY, JSON.stringify(res.comments)) } catch {}
        }
        if (typeof res.autoRefreshHours === 'number' && Number.isFinite(res.autoRefreshHours)) {
          const val = String(res.autoRefreshHours)
          try { localStorage.setItem(SUB_TIMER_KEY, val) } catch {}
          if (PRESET_TIMER_VALUES.has(val)) {
            setRefreshTimer(val)
          } else {
            setRefreshTimer('custom')
            setCustomHours(val)
          }
        }
      })
      .catch(() => {})
    return () => { active = false }
  }, [])

  const persistMeta = (patch: { autoRefreshHours?: number; comments?: Record<string, string> }) => {
    void apiCall('PUT', 'subscriptions/meta', patch).catch(() => {})
  }

  const saveComment = (key: string, value: string) => {
    setComments((prev) => {
      const next = { ...prev }
      const trimmed = value.trim()
      if (trimmed) next[key] = trimmed
      else delete next[key]
      try {
        localStorage.setItem(SUB_META_KEY, JSON.stringify(next))
      } catch {}
      persistMeta({ comments: next })
      return next
    })
  }

  const changeTimer = (value: string) => {
    setRefreshTimer(value)
    if (value === 'custom') {
      const parsed = Number(customHours.replace(',', '.'))
      if (Number.isFinite(parsed) && parsed >= 0.1 && parsed <= 744) {
        try {
          localStorage.setItem(SUB_TIMER_KEY, String(parsed))
        } catch {}
        persistMeta({ autoRefreshHours: parsed })
      }
      return
    }
    try {
      localStorage.setItem(SUB_TIMER_KEY, value)
    } catch {}
    persistMeta({ autoRefreshHours: Number(value) })
    const label = REFRESH_TIMER_OPTIONS.find((o) => o.value === value)?.label ?? value
    showToast(value === '0' ? 'Автообновление подписок выключено' : `Автообновление подписок: каждые ${label}`)
  }

  const commitCustomTimer = (raw: string) => {
    const normalized = raw.trim().replace(',', '.')
    const parsed = Number(normalized)
    if (!Number.isFinite(parsed) || parsed < 0.1 || parsed > 744) {
      showToast('Укажите число часов от 0.1 до 744 (можно дробное, например 0.5 или 1.5)', 'error')
      return
    }
    const cleanNum = Math.round(parsed * 100) / 100
    const clean = String(cleanNum)
    setCustomHours(clean)
    try {
      localStorage.setItem(SUB_TIMER_KEY, clean)
    } catch {}
    persistMeta({ autoRefreshHours: cleanNum })
    showToast(`Автообновление подписок: каждые ${clean} ч`)
  }

  const handleAdd = async () => {
    const prevXrayIds = new Set(subs.xrayEntries.map((e) => e.id))
    const prevMihomoNames = new Set(subs.mihomoProviders.map((p) => p.name))
    const commentToSave = newComment.trim()
    await subs.addAuto()
    if (commentToSave) {
      setNewComment('')
      // Match newly added entry on next render if present, or store by URL hostname fallback
      const addedXray = subs.xrayEntries.find((e) => !prevXrayIds.has(e.id))
      const addedMihomo = subs.mihomoProviders.find((p) => !prevMihomoNames.has(p.name))
      if (addedXray) saveComment(`xray:${addedXray.id}`, commentToSave)
      else if (addedMihomo) saveComment(`mihomo:${addedMihomo.name}`, commentToSave)
    }
  }

  const handleSaveEdit = async () => {
    if (!editing) return
    const url = editing.url.trim()
    if (!url) {
      showToast('Укажите ссылку подписки', 'error')
      return
    }
    setSavingEdit(true)
    try {
      if (editing.core === 'xray') {
        saveComment(`xray:${editing.id}`, editing.comment)
        const existing = subs.xrayEntries.find((e) => e.id === editing.id)
        if (existing) {
          subs.setHwidEdits((prev) => ({ ...prev, [editing.id]: editing.hwid }))
          if (existing.url !== url || (existing.hwid ?? '') !== editing.hwid.trim()) {
            await subs.refreshXray({ ...existing, url, hwid: editing.hwid.trim() || undefined })
          } else {
            showToast('Комментарий подписки сохранён')
          }
        }
      } else {
        saveComment(`mihomo:${editing.name}`, editing.comment)
        const existing = subs.mihomoProviders.find((p) => p.name === editing.name)
        if (existing && existing.url !== url) {
          await subs.refreshMihomo({ ...existing, url })
        } else {
          showToast('Комментарий подписки сохранён')
        }
      }
      setEditing(null)
    } finally {
      setSavingEdit(false)
    }
  }

  return (
    <section className="border-border bg-card flex min-h-[calc(100dvh-84px)] flex-col overflow-hidden rounded-xl border">
      {/* Header */}
      <div className="border-border/70 flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <div className="flex items-center gap-2.5">
          <IconLink size={19} className="text-primary" />
          <h2 className="text-ui-section font-semibold">Подписки</h2>
          <Badge variant="secondary">{totalCount}</Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="border-border/70 bg-input-background/70 flex items-center gap-1.5 rounded-lg border px-2.5 py-1">
            <IconClock size={15} className="text-muted-foreground shrink-0" />
            <span className="text-muted-foreground hidden text-xs sm:inline">Автообновление:</span>
            <select
              aria-label="Интервал автообновления подписок"
              value={refreshTimer}
              disabled={anyBusy}
              onChange={(e) => changeTimer(e.target.value)}
              className="bg-transparent text-sm font-medium outline-none cursor-pointer"
            >
              {REFRESH_TIMER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-popover text-popover-foreground">
                  {opt.label}
                </option>
              ))}
            </select>
            {refreshTimer === 'custom' && (
              <div className="border-border/60 ml-1 flex items-center gap-1 border-l pl-2">
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Свой интервал автообновления в часах"
                  value={customHours}
                  disabled={anyBusy}
                  onChange={(e) => setCustomHours(e.target.value)}
                  onBlur={(e) => commitCustomTimer(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitCustomTimer(customHours)
                  }}
                  placeholder="0.5"
                  className="bg-card border-border/70 h-6 w-14 rounded border px-1.5 text-center font-mono text-xs outline-none focus:border-ring"
                />
                <span className="text-muted-foreground text-xs">ч</span>
              </div>
            )}
          </div>

          <Button size="sm" variant="outline" disabled={anyBusy || totalCount === 0} onClick={() => void subs.refreshAll()}>
            <IconRefresh size={15} className={cn(subs.refreshingAll && 'animate-spin')} />
            {subs.refreshingAll ? 'Обновляем…' : 'Обновить все'}
          </Button>
        </div>
      </div>

      {/* Inline Add Bar */}
      <div className="border-border/60 bg-input-background/35 space-y-2 border-b px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="sm:w-52"
            maxLength={60}
            value={newComment}
            disabled={anyBusy}
            onChange={(event) => setNewComment(event.target.value)}
            placeholder="Комментарий (напр. Основной)"
            aria-label="Комментарий подписки"
          />
          <Input
            type="password"
            className="min-w-[min(100%,240px)] flex-1"
            value={subs.newUrl}
            disabled={anyBusy}
            onChange={(event) => subs.setNewUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && subs.newUrl.trim() && !anyBusy) void handleAdd()
            }}
            placeholder="Ссылка подписки Xray или Mihomo (определится автоматически)"
            autoComplete="off"
            spellCheck={false}
            aria-label="HTTPS-ссылка подписки"
          />
          <Input
            aria-label="HWID (если требуется для Xray)"
            type="password"
            className="sm:w-52"
            maxLength={256}
            value={subs.newHwid}
            disabled={anyBusy}
            onChange={(event) => subs.setNewHwid(event.target.value)}
            placeholder="HWID · необязательно"
            autoComplete="off"
          />
          <Button disabled={anyBusy || !subs.newUrl.trim()} onClick={() => void handleAdd()}>
            <IconPlus size={16} />
            {subs.adding ? 'Определение…' : 'Добавить'}
          </Button>
        </div>
        {(subs.addError || subs.xrayError || subs.mihomoError) && (
          <p role="alert" className="text-destructive text-sm">
            {subs.addError || subs.xrayError || subs.mihomoError}
          </p>
        )}
      </div>

      {/* Table */}
      <div className="flex-1 overflow-x-auto">
        <table className="subscriptions-table w-full text-left text-ui">
          <thead className="border-border/60 bg-input-background/50 text-muted-foreground border-b text-xs uppercase tracking-wide">
            <tr>
              <th className="w-32 px-4 py-3 font-medium">Ядро</th>
              <th className="px-4 py-3 font-medium">Подписка</th>
              <th className="px-4 py-3 font-medium">Детали / HWID</th>
              <th className="w-60 px-4 py-3 text-right font-medium">Действия</th>
            </tr>
          </thead>
          <tbody className="divide-border/50 divide-y">
            {subs.xrayEntries.map((entry, index) => {
              const title = comments[`xray:${entry.id}`] || `Подписка ${index + 1}`
              return (
              <tr key={`xray-${entry.id}`} className="hover:bg-input-background/40 transition-colors">
                <td className="px-4 py-3">
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-xs font-medium text-sky-700 dark:text-sky-400">
                    {subs.isXrayActive && <span className="size-1.5 rounded-full bg-emerald-400" title="Активное ядро" />}
                    Xray
                  </span>
                </td>
                <td className="px-4 py-3">
                  <div className="font-semibold">{title}</div>
                  <div className="text-muted-foreground text-xs">
                    {hostname(entry.url)} · Узлов: {countXraySubscriptionNodes(subs.xrayContent, entry.id)}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <Input
                    aria-label={`HWID Xray ${index + 1}`}
                    type="password"
                    className="h-8 max-w-60"
                    maxLength={256}
                    value={subs.hwidEdits[entry.id] ?? entry.hwid ?? ''}
                    disabled={anyBusy}
                    placeholder="HWID · необязательно"
                    autoComplete="off"
                    onChange={(event) => subs.setHwidEdits((edits) => ({ ...edits, [entry.id]: event.target.value }))}
                  />
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="inline-flex items-center justify-end gap-1.5">
                    {subs.confirmXrayDelete === entry.id ? (
                      <>
                        <Button size="sm" variant="outline" disabled={anyBusy} onClick={() => subs.setConfirmXrayDelete(null)}>
                          Отмена
                        </Button>
                        <Button size="sm" variant="destructive" disabled={anyBusy} onClick={() => void subs.removeXray(entry)}>
                          Удалить
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label="Редактировать подписку Xray"
                          title="Редактировать подписку"
                          disabled={anyBusy}
                          onClick={() =>
                            setEditing({
                              core: 'xray',
                              id: entry.id,
                              comment: comments[`xray:${entry.id}`] || '',
                              url: entry.url,
                              hwid: subs.hwidEdits[entry.id] ?? entry.hwid ?? '',
                            })
                          }
                        >
                          <IconPencil size={14} />
                        </Button>
                        <Button size="sm" variant="outline" disabled={anyBusy || subs.xrayLoading} onClick={() => void subs.refreshXray(entry)}>
                          <IconRefresh size={14} className={cn((subs.xrayBusy || subs.refreshingAll) && 'animate-spin')} />
                          Обновить
                        </Button>
                        <Button size="sm" variant="outline" aria-label="Удалить подписку Xray" disabled={anyBusy} onClick={() => subs.setConfirmXrayDelete(entry.id)}>
                          <IconTrash size={14} />
                        </Button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            )})}

            {subs.mihomoProviders.map((provider, index) => {
              const title = comments[`mihomo:${provider.name}`] || `Подписка ${index + 1}`
              return (
              <tr key={`mihomo-${provider.name}`} className="hover:bg-input-background/40 transition-colors">
                <td className="px-4 py-3">
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-violet-500/35 bg-violet-500/15 px-2 py-0.5 text-xs font-medium text-violet-700 dark:text-violet-300">
                    {subs.isMihomoActive && <span className="size-1.5 rounded-full bg-emerald-400" title="Активное ядро" />}
                    Mihomo
                  </span>
                </td>
                <td className="px-4 py-3">
                  <div className="font-semibold">{title}</div>
                  <div className="text-muted-foreground text-xs">
                    {hostname(provider.url)} · {provider.name}
                  </div>
                </td>
                <td className="text-muted-foreground px-4 py-3 text-sm">YAML-провайдер</td>
                <td className="px-4 py-3 text-right">
                  <div className="inline-flex items-center justify-end gap-1.5">
                    {subs.confirmMihomoDelete === provider.name ? (
                      <>
                        <Button size="sm" variant="outline" disabled={anyBusy} onClick={() => subs.setConfirmMihomoDelete(null)}>
                          Отмена
                        </Button>
                        <Button size="sm" variant="destructive" disabled={anyBusy} onClick={() => void subs.removeMihomo(provider.name)}>
                          Удалить
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label="Редактировать подписку Mihomo"
                          title="Редактировать подписку"
                          disabled={anyBusy}
                          onClick={() =>
                            setEditing({
                              core: 'mihomo',
                              name: provider.name,
                              comment: comments[`mihomo:${provider.name}`] || '',
                              url: provider.url,
                            })
                          }
                        >
                          <IconPencil size={14} />
                        </Button>
                        <Button size="sm" variant="outline" disabled={anyBusy || subs.mihomoLoading} onClick={() => void subs.refreshMihomo(provider)}>
                          <IconRefresh size={14} className={cn((subs.mihomoBusy || subs.refreshingAll) && 'animate-spin')} />
                          Обновить
                        </Button>
                        <Button size="sm" variant="outline" aria-label="Удалить подписку Mihomo" disabled={anyBusy} onClick={() => subs.setConfirmMihomoDelete(provider.name)}>
                          <IconTrash size={14} />
                        </Button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            )})}

            {totalCount === 0 && (
              <tr>
                <td colSpan={4} className="text-muted-foreground px-4 py-6 text-center text-sm">
                  {subs.xrayLoading || subs.mihomoLoading ? 'Загрузка подписок…' : 'Подписок пока нет.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open && !savingEdit) setEditing(null) }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Редактировать подписку</DialogTitle>
          </DialogHeader>
          {editing && (
            <div className="space-y-3 py-1">
              <div className="space-y-1.5">
                <label className="text-muted-foreground text-xs font-medium">Комментарий</label>
                <Input
                  value={editing.comment}
                  maxLength={60}
                  disabled={savingEdit}
                  onChange={(e) => setEditing({ ...editing, comment: e.target.value })}
                  placeholder="Например: Основная, Резерв"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-muted-foreground text-xs font-medium">Ссылка подписки</label>
                <Input
                  value={editing.url}
                  disabled={savingEdit}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => setEditing({ ...editing, url: e.target.value })}
                  placeholder="https://..."
                />
              </div>
              {editing.core === 'xray' && (
                <div className="space-y-1.5">
                  <label className="text-muted-foreground text-xs font-medium">HWID (необязательно)</label>
                  <Input
                    value={editing.hwid}
                    maxLength={256}
                    disabled={savingEdit}
                    autoComplete="off"
                    onChange={(e) => setEditing({ ...editing, hwid: e.target.value })}
                    placeholder="Идентификатор устройства"
                  />
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={savingEdit} onClick={() => setEditing(null)}>
              Отмена
            </Button>
            <Button disabled={savingEdit || !editing?.url.trim()} onClick={() => void handleSaveEdit()}>
              {savingEdit ? 'Сохранение…' : 'Сохранить'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

export function XraySubscriptionsModal({
  open,
  onOpenChange,
  onApplied,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onApplied: () => Promise<unknown>
}) {
  const subs = useSubscriptionsData({ active: open, onApplied })
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!subs.xrayBusy) onOpenChange(next) }}>
      <DialogContent className="max-h-[90dvh] max-w-[min(94vw,700px)]! overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Подписки Xray</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {subs.xrayEntries.length === 0 && !subs.xrayLoading ? (
            <p className="text-muted-foreground text-sm">Подписок пока нет.</p>
          ) : (
            subs.xrayEntries.map((entry, index) => (
              <div key={entry.id} className="border-border flex flex-wrap items-center gap-2 rounded-lg border p-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    Подписка {index + 1} · {hostname(entry.url)}
                  </div>
                  <div className="text-muted-foreground text-xs">Узлов: {countXraySubscriptionNodes(subs.xrayContent, entry.id)}</div>
                </div>
                <Input
                  aria-label={`HWID подписки ${index + 1}`}
                  type="password"
                  className="w-56"
                  maxLength={256}
                  value={subs.hwidEdits[entry.id] ?? entry.hwid ?? ''}
                  disabled={subs.xrayBusy}
                  placeholder="HWID · если требует источник"
                  autoComplete="off"
                  onChange={(event) => subs.setHwidEdits((edits) => ({ ...edits, [entry.id]: event.target.value }))}
                />
                {subs.confirmXrayDelete === entry.id ? (
                  <>
                    <Button size="sm" variant="outline" disabled={subs.xrayBusy} onClick={() => subs.setConfirmXrayDelete(null)}>
                      Отмена
                    </Button>
                    <Button size="sm" variant="destructive" disabled={subs.xrayBusy} onClick={() => void subs.removeXray(entry)}>
                      Подтвердить
                    </Button>
                  </>
                ) : (
                  <>
                    <Button size="sm" variant="outline" disabled={subs.xrayBusy || subs.xrayLoading} onClick={() => void subs.refreshXray(entry)}>
                      Обновить
                    </Button>
                    <Button size="sm" variant="outline" disabled={subs.xrayBusy || subs.xrayLoading} onClick={() => subs.setConfirmXrayDelete(entry.id)}>
                      Удалить
                    </Button>
                  </>
                )}
              </div>
            ))
          )}
        </div>
        <div className="border-border space-y-2 border-t pt-3">
          <Input
            type="password"
            value={subs.newUrl}
            disabled={subs.xrayLoading || subs.xrayBusy}
            onChange={(event) => subs.setNewUrl(event.target.value)}
            placeholder="https://..."
            autoComplete="off"
            spellCheck={false}
          />
          <Input
            type="password"
            maxLength={256}
            value={subs.newHwid}
            disabled={subs.xrayLoading || subs.xrayBusy}
            onChange={(event) => subs.setNewHwid(event.target.value)}
            placeholder="HWID · если требует источник"
            autoComplete="off"
          />
          {subs.xrayError && (
            <p role="alert" className="text-destructive text-sm">
              {subs.xrayError}
            </p>
          )}
          <Button disabled={subs.xrayLoading || subs.xrayBusy || !subs.newUrl.trim()} onClick={() => void subs.addXrayOnly(subs.newUrl, subs.newHwid)}>
            {subs.xrayBusy ? 'Сохранение…' : 'Добавить и загрузить'}
          </Button>
        </div>
        <div className="flex justify-end">
          <Button variant="outline" disabled={subs.xrayBusy} onClick={() => onOpenChange(false)}>
            Закрыть
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

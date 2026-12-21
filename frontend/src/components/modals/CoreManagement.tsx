import './kit-overview.css'
import { SettingInfo } from '@/components/ui/setting-info'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconPuzzle, IconRoute, IconLayersIntersect, IconCpu, IconDots, IconX, IconLoader2, IconPencil, IconCheck } from '@tabler/icons-react'
import { useEffect, useState } from 'react'
import { apiCall } from '../../lib/api'
import { cn } from '@/lib/utils'
import { useAppContext, useModalContext } from '../../lib/store'
import { WdttPlusSettings } from './WdttPlusSettings'
import { Nfqws2Settings } from './Nfqws2Settings'
import { ProtocolIcon, ProtocolName } from '@/components/configuration/ProtocolName'
import { VK_AUTH_URL, tokenFromVkRedirect } from '@/lib/vkToken'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter } from '@/components/ui/alert-dialog'

interface Props {
  onSwitchCore: (core: string) => void
  onOpenUpdate: (core: string) => void
  onOpenSubscriptions: (core: string) => void
  onRefreshStatus: () => void
  embedded?: boolean
  active?: boolean
}

function formatVersion(raw?: string | null): string | null {
  if (!raw) return null
  const clean = raw.trim().replace(/-apk-router$/i, '')
  if (!clean) return null
  return /^v/i.test(clean) ? `v${clean.slice(1)}` : `v${clean}`
}

const CORES = [
  { id: 'xray', label: 'Xray' },
  { id: 'mihomo', label: 'Mihomo' },
]

interface CsqttProfile {
  id: string
  name: string
  peer: string
  hasPassword: boolean
  password?: string
}

interface CsqttStatus {
  captcha?: { redirect_uri: string; session_token?: string } | null
  vkApiNotice?: string | null
  vkAccountNotice?: string | null
  installed: boolean
  running: boolean
  interface: boolean
  ready?: boolean
  diagnostic?: string
  health?: { state: string; message: string; failures: number; restartsInWindow: number; retryAt?: number | null }
  clientVersion?: string
}

interface WdttStatus {
  installed: boolean
  running: boolean
  ready: boolean
  attached: boolean
  clientVersion?: string
}

interface NfqwsStatus {
  search?: { running: boolean; plan?: string; phase?: string; completed?: number; total?: number }
  installed: boolean
  globalReady: boolean
  running: boolean
  mode: 'global' | 'canary'
  device: string
  scope: string
  strategyMode: 'tcp' | 'tcp-quic'
  strategyName?: string
  version?: string
  verifiedTransport: 'tcp' | 'tcp-quic' | 'none' | 'unmeasured'
  lastCheck?: { checkedAt?: string; stale?: boolean; siteCount?: number; requiredQuicSites?: number; tcpSites?: number; http3Sites?: number; results?: Array<{ protocol: 'tcp' | 'h3'; ok: boolean }> } | null
  blocking: Record<string, string>
}

export function CoreManageModal({ onSwitchCore, onOpenUpdate, onRefreshStatus, embedded = false, active = true }: Props) {
  const { state, showToast } = useAppContext()
  const { modals, dispatch } = useModalContext()
  const { currentCore, coreVersions, availableCores, serviceStatus } = state
  type Metric = {memoryBytes:number; uptimeSeconds:number; cpuPercent:number}
  const [metrics, setMetrics] = useState<Record<string, Metric>>({})
  const [controlPending, setControlPending] = useState(false)
  const [csqttStatus, setCsqttStatus] = useState<CsqttStatus | null>(null)
  const [wdttStatus, setWdttStatus] = useState<WdttStatus | null>(null)
  const [nfqwsStatus, setNfqwsStatus] = useState<NfqwsStatus | null>(null)
  const [csqttSummary, setCsqttSummary] = useState<{ profileName?: string; transport?: string; workers?: number } | null>(null)
  const [wdttSummary, setWdttSummary] = useState<{ rtNetwork?: boolean; workers?: number } | null>(null)
  const nfqwsCheck = nfqwsStatus?.lastCheck
  const nfqwsRequired = nfqwsCheck?.siteCount || 3
  const nfqwsTcp = nfqwsCheck?.tcpSites ?? nfqwsCheck?.results?.filter(item => item.protocol === 'tcp' && item.ok).length ?? 0
  const nfqwsRequiredQuic = nfqwsCheck?.requiredQuicSites ?? nfqwsRequired
  const nfqwsQuic = nfqwsCheck?.http3Sites ?? nfqwsCheck?.results?.filter(item => item.protocol === 'h3' && item.ok).length ?? 0
  const nfqwsComplete = nfqwsStatus?.running && nfqwsCheck && nfqwsTcp >= nfqwsRequired && (nfqwsStatus.strategyMode === 'tcp' || nfqwsQuic >= nfqwsRequiredQuic)
  const nfqwsResultColor = nfqwsComplete ? 'border-green-500/30 bg-green-500/10 text-green-400' : nfqwsCheck && nfqwsTcp === 0 && (nfqwsStatus?.strategyMode === 'tcp' || nfqwsQuic === 0) ? 'border-red-500/30 bg-red-500/10 text-red-400' : 'border-amber-500/30 bg-amber-500/10 text-amber-400'

  const [nfqwsError, setNfqwsError] = useState('')
  const [editingWdtt, setEditingWdtt] = useState(false)
  const [editingNfqws, setEditingNfqws] = useState(false)
  const [wdttError, setWdttError] = useState('')
  const [editingCsqtt, setEditingCsqtt] = useState(false)
  const [csqttHashes, setCsqttHashes] = useState('4')
  const [csqttClientVersion, setCsqttClientVersion] = useState('2.0')
  const [csqttWorkers, setCsqttWorkers] = useState('81')
  const [csqttHashMode, setCsqttHashMode] = useState('auto_js')
  const [csqttObfs, setCsqttObfs] = useState('audio')
  const [csqttSrtpMode, setCsqttSrtpMode] = useState('auto')
  const [csqttProfiles, setCsqttProfiles] = useState<CsqttProfile[]>([])
  const [renamingCsqttProfile, setRenamingCsqttProfile] = useState(false)
  const [csqttActiveProfileId, setCsqttActiveProfileId] = useState('default')
  const [csqttSavedProfileState, setCsqttSavedProfileState] = useState('')
  const [csqttSavedSrtpMode, setCsqttSavedSrtpMode] = useState('auto')
  const [csqttFingerprint, setCsqttFingerprint] = useState('firefox')
  const [csqttTurnTransport, setCsqttTurnTransport] = useState('udp')
  const [csqttTurnSubnet, setCsqttTurnSubnet] = useState('')
  const [csqttTurnIpLimit, setCsqttTurnIpLimit] = useState('8')
  const [csqttCustomTurnIps, setCsqttCustomTurnIps] = useState('')
  const [csqttTurnPresets, setCsqttTurnPresets] = useState<{ id: string; title: string; ips: string[] }[]>([])
  const [pingingTurn, setPingingTurn] = useState(false)
  const [turnPings, setTurnPings] = useState<{ id: string; title: string; total: number; answered: number; minMs: number | null; avgMs: number | null; bestIp: string | null }[]>([])
  const [turnPickerOpen, setTurnPickerOpen] = useState(false)
  const [turnDraftSubnet, setTurnDraftSubnet] = useState('')
  const [turnDraftLimit, setTurnDraftLimit] = useState('256')
  const [csqttPeer, setCsqttPeer] = useState('')
  const peerParts = csqttPeer.match(/^\[([^\]]*)\]:(.*)$/) ?? csqttPeer.match(/^([^:]*):(.*)$/)
  const csqttHost = peerParts ? peerParts[1] : csqttPeer
  const csqttPort = peerParts ? peerParts[2] : ''
  function updateCsqttEndpoint(host: string, port: string) {
    const address = host.replace(/^\[|\]$/g, '')
    setCsqttPeer(address.includes(':') ? `[${address}]:${port}` : `${address}:${port}`)
  }
  const [csqttDeviceId, setCsqttDeviceId] = useState('')
  const [csqttPassword, setCsqttPassword] = useState('')
  const [csqttVkToken, setCsqttVkToken] = useState('')
  const [vkAuthOpen, setVkAuthOpen] = useState(false)
  const [vkRedirect, setVkRedirect] = useState('')
  const [vkAuthError, setVkAuthError] = useState('')
  const [csqttManualHashes, setCsqttManualHashes] = useState('')
  const [csqttHasManualHashes, setCsqttHasManualHashes] = useState(false)
  const [csqttLink, setCsqttLink] = useState('')
  const [csqttLinkParsed, setCsqttLinkParsed] = useState(false)
  const [csqttHasPassword, setCsqttHasPassword] = useState(false)
  const [csqttHasVkToken, setCsqttHasVkToken] = useState(false)
  const [csqttError, setCsqttError] = useState('')
  const [captchaResult, setCaptchaResult] = useState('')
  const [savingCsqtt, setSavingCsqtt] = useState(false)
  const [generatingCsqtt, setGeneratingCsqtt] = useState(false)
  const [csqttRestartRequired, setCsqttRestartRequired] = useState(false)
  const [csqttSavedValues, setCsqttSavedValues] = useState({ hashes: 4, workers: 81, peer: '', hashMode: 'auto_js', fingerprint: 'firefox', obfs: 'audio', turnTransport: 'udp', turnSubnet: '', turnIpLimit: '8', customTurnIps: '' })
  const csqtt253Client = csqttClientVersion === '2.5.3-apk-router'
  const csqttApkClient = csqttClientVersion === '2.5.0-apk-router' || csqtt253Client
  const validCsqttNumbers = Number.isInteger(Number(csqttHashes)) && Number(csqttHashes) >= 1 && Number(csqttHashes) <= 6
    && Number.isInteger(Number(csqttWorkers)) && (csqttApkClient
      ? Number(csqttWorkers) >= 3 && Number(csqttWorkers) <= (csqtt253Client ? 100 : 99)
      : Number(csqttWorkers) >= 9 && Number(csqttWorkers) <= 126 && Number(csqttWorkers) % 9 === 0)

  function profileDrafts() {
    return csqttProfiles.map(p => p.id === csqttActiveProfileId
      ? { ...p, peer: csqttPeer.trim(), password: csqttPassword } : p)
  }

  function selectCsqttProfile(id: string) {
    setRenamingCsqttProfile(false)
    const profiles = profileDrafts()
    const selected = profiles.find(p => p.id === id)
    if (!selected) return
    setCsqttProfiles(profiles)
    setCsqttActiveProfileId(id)
    setCsqttPeer(selected.peer)
    setCsqttPassword(selected.password ?? '')
    setCsqttHasPassword(selected.hasPassword)
    setCsqttLink('')
    setCsqttLinkParsed(false)
  }

  function addCsqttProfile() {
    setRenamingCsqttProfile(true)
    const profile: CsqttProfile = { id: `profile-${Date.now()}`, name: `Подключение ${csqttProfiles.length + 1}`, peer: '', hasPassword: false }
    setCsqttProfiles([...profileDrafts(), profile])
    setCsqttActiveProfileId(profile.id)
    setCsqttPeer('')
    setCsqttPassword('')
    setCsqttHasPassword(false)
    setCsqttLink('')
    setCsqttLinkParsed(false)
  }

  function removeCsqttProfile() {
    setRenamingCsqttProfile(false)
    const remaining = csqttProfiles.filter(p => p.id !== csqttActiveProfileId)
    if (!remaining.length) return
    const selected = remaining[0]
    setCsqttProfiles(remaining)
    setCsqttActiveProfileId(selected.id)
    setCsqttPeer(selected.peer)
    setCsqttPassword(selected.password ?? '')
    setCsqttHasPassword(selected.hasPassword)
    setCsqttLink('')
    setCsqttLinkParsed(false)
  }

  async function pingTurnServers() {
    setPingingTurn(true)
    setCsqttError('')
    try {
      const response = await apiCall<{ success: boolean; results?: typeof turnPings; error?: string }>('POST', 'csqtt/turn-ping')
      if (!response.success) throw new Error(response.error || 'Не удалось измерить задержку TURN')
      setTurnPings(response.results ?? [])
    } catch (error) { setCsqttError(error instanceof Error ? error.message : 'Ошибка замера TURN') }
    finally { setPingingTurn(false) }
  }

  useEffect(() => {
    if (!editingCsqtt || !csqttLink.trim()) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const result = await apiCall<{ success: boolean; error?: string; connection?: { peer: string; password: string; hashes: string[]; vkToken: string; workers: number | null } }>('POST', 'csqtt/parse-link', { link: csqttLink.trim() })
        if (cancelled) return
        if (!result.success || !result.connection) throw new Error(result.error || 'Не удалось разобрать ссылку CSQTT')
        const connection = result.connection
        setCsqttPeer(connection.peer)
        setCsqttPassword(connection.password)
        if (connection.hashes.length) {
          setCsqttManualHashes(connection.hashes.join(','))
          setCsqttHashes(String(connection.hashes.length))
          setCsqttHashMode('manual')
        }
        if (connection.vkToken) {
          setCsqttVkToken(connection.vkToken)
          setCsqttHashMode('auto_api')
        }
        if (connection.workers !== null) setCsqttWorkers(String(connection.workers))
        setCsqttLink('')
        setCsqttLinkParsed(true)
        setCsqttError('')
      } catch (error) {
        if (!cancelled) setCsqttError(error instanceof Error ? error.message : 'Не удалось разобрать ссылку CSQTT')
      }
    }, 350)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [csqttLink, csqttActiveProfileId, editingCsqtt])

  async function openCsqttSettings() {
    setRenamingCsqttProfile(false)
    setCsqttError('')
    try {
      const result = await apiCall<{ success: boolean; hashes?: number; workers?: number; peer?: string; deviceId?: string; fingerprint?: string; hashMode?: string; obfs?: string; turnTransport?: string; turnSubnet?: string; turnIpLimit?: number; customTurnIps?: string; turnPresets?: { id: string; title: string; ips: string[] }[]; hasPassword?: boolean; hasVkToken?: boolean; hasManualHashes?: boolean; clientVersion?: string; srtpMode?: string; profiles?: CsqttProfile[]; activeProfileId?: string; error?: string }>('GET', 'csqtt/settings')
      if (!result.success || !result.hashes || !result.workers) throw new Error(result.error || 'Не удалось прочитать параметры CSQTT')
      const profiles = result.profiles ?? [{ id: 'default', name: 'Основное подключение', peer: result.peer ?? '', hasPassword: !!result.hasPassword }]
      const activeProfileId = result.activeProfileId ?? 'default'
      setCsqttProfiles(profiles)
      setCsqttActiveProfileId(activeProfileId)
      setCsqttSavedProfileState(JSON.stringify({ profiles, activeProfileId }))
      setCsqttSrtpMode(result.srtpMode ?? 'auto')
      setCsqttSavedSrtpMode(result.srtpMode ?? 'auto')
      setCsqttHashes(String(result.hashes))
      setCsqttClientVersion(result.clientVersion ?? '2.0')
      setCsqttWorkers(String(result.workers))
      setCsqttPeer(result.peer ?? '')
      setCsqttDeviceId(result.deviceId ?? '')
      setCsqttFingerprint(result.fingerprint ?? 'firefox')
      setCsqttHashMode(result.hashMode ?? 'auto_js')
      setCsqttObfs(result.obfs ?? 'audio')
      setCsqttTurnTransport(result.turnTransport ?? 'udp')
      setCsqttTurnSubnet(result.turnSubnet ?? '')
      setCsqttTurnIpLimit(String(result.turnIpLimit ?? 8))
      setCsqttCustomTurnIps(result.customTurnIps ?? '')
      setCsqttTurnPresets(result.turnPresets ?? [])
      setCsqttPassword('')
      setCsqttVkToken('')
      setCsqttManualHashes('')
      setCsqttHasManualHashes(!!result.hasManualHashes)
      setCsqttLink('')
      setCsqttLinkParsed(false)
      setCsqttHasPassword(!!result.hasPassword)
      setCsqttHasVkToken(!!result.hasVkToken)
      setCsqttSavedValues({ hashes: result.hashes, workers: result.workers, peer: result.peer ?? '', hashMode: result.hashMode ?? 'auto_js', fingerprint: result.fingerprint ?? 'firefox', obfs: result.obfs ?? 'audio', turnTransport: result.turnTransport ?? 'udp', turnSubnet: result.turnSubnet ?? '', turnIpLimit: String(result.turnIpLimit ?? 8), customTurnIps: result.customTurnIps ?? '' })
      setEditingCsqtt(true)
    } catch (error) { setCsqttError(error instanceof Error ? error.message : 'Ошибка CSQTT') }
  }

  async function saveCsqttSettings() {
    setSavingCsqtt(true)
    setCsqttError('')
    try {
      const profiles = profileDrafts()
      const result = await apiCall<{ success: boolean; error?: string }>('PUT', 'csqtt/settings', {
        profiles, activeProfileId: csqttActiveProfileId, ...(csqtt253Client ? { srtpMode: csqttSrtpMode } : {}),
        hashes: Number(csqttHashes), workers: Number(csqttWorkers), peer: csqttPeer.trim(),
        password: csqttPassword, vkToken: csqttVkToken.trim(), hashMode: csqttHashMode,
        fingerprint: csqttFingerprint,
        obfs: csqttObfs, turnTransport: csqttTurnTransport, ...(csqttApkClient ? { turnSubnet: csqttTurnSubnet, turnIpLimit: Number(csqttTurnIpLimit), customTurnIps: csqttCustomTurnIps.trim() } : {}), manualHashes: csqttManualHashes.trim(),
      })
      if (!result.success) throw new Error(result.error || 'Не удалось сохранить параметры CSQTT')
      const savedProfiles = profiles.map(({ password, ...p }) => ({ ...p, hasPassword: p.hasPassword || !!password }))
      setCsqttProfiles(savedProfiles)
      setCsqttSavedProfileState(JSON.stringify({ profiles: savedProfiles, activeProfileId: csqttActiveProfileId }))
      setCsqttSavedSrtpMode(csqttSrtpMode)
      setCsqttRestartRequired(true)
      setCsqttSavedValues({ hashes: Number(csqttHashes), workers: Number(csqttWorkers), peer: csqttPeer.trim(), hashMode: csqttHashMode, fingerprint: csqttFingerprint, obfs: csqttObfs, turnTransport: csqttTurnTransport, turnSubnet: csqttTurnSubnet, turnIpLimit: csqttTurnIpLimit, customTurnIps: csqttCustomTurnIps.trim() })
      if (csqttPassword) setCsqttHasPassword(true)
      if (csqttVkToken) setCsqttHasVkToken(true)
      if (csqttManualHashes.trim()) setCsqttHasManualHashes(true)
      setCsqttPassword('')
      setCsqttVkToken('')
      setCsqttManualHashes('')
      setCsqttLinkParsed(false)
      showToast('Параметры CSQTT сохранены. Нажмите «Применить» для перезапуска CSQTT.')
    } catch (error) { setCsqttError(error instanceof Error ? error.message : 'Ошибка CSQTT') }
    finally { setSavingCsqtt(false) }
  }

  async function generateCsqttManualHashes() {
    setGeneratingCsqtt(true)
    setCsqttError('')
    try {
      const result = await apiCall<{ success: boolean; hashes?: string; error?: string }>('POST', 'csqtt/manual-hashes', { count: Number(csqttHashes) })
      if (!result.success || !result.hashes) throw new Error(result.error || 'VK не вернул хеши')
      setCsqttManualHashes(result.hashes)
      showToast(`${csqttHashes} хеш(а) создано. Сохраните и примените настройки в течение 10 минут.`)
    } catch (error) { setCsqttError(error instanceof Error ? error.message : 'Не удалось создать хеши') }
    finally { setGeneratingCsqtt(false) }
  }

  async function restartCsqtt() {
    setSavingCsqtt(true)
    setCsqttError('')
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('POST', 'csqtt/restart', {})
      if (!result.success) throw new Error(result.error || 'Не удалось перезапустить CSQTT')
      setCsqttRestartRequired(false)
      setEditingCsqtt(false)
      await refreshCsqttStatus()
      showToast('CSQTT перезапущен с сохранёнными параметрами')
    } catch (error) { setCsqttError(error instanceof Error ? error.message : 'Ошибка CSQTT') }
    finally { setSavingCsqtt(false) }
  }

  async function refreshCsqttStatus() {
    try {
      setCsqttStatus(await apiCall<CsqttStatus>('GET', 'csqtt/status'))
    } catch {
      setCsqttStatus(null)
    }
  }

  async function submitCsqttCaptcha() {
    setControlPending(true)
    setCsqttError('')
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('POST', 'csqtt/captcha', { result: captchaResult.trim(), session_token: csqttStatus?.captcha?.session_token ?? '' })
      if (!result.success) throw new Error(result.error || 'Не удалось передать результат капчи')
      setCaptchaResult('')
      showToast('Результат капчи передан клиенту')
      await refreshCsqttStatus()
    } catch (error) { setCsqttError(error instanceof Error ? error.message : 'Ошибка капчи') }
    finally { setControlPending(false) }
  }

  async function refreshWdttStatus() {
    try { setWdttStatus(await apiCall<WdttStatus>('GET', 'wdtt-plus/status')) }
    catch { setWdttStatus(null) }
  }

  async function refreshNfqwsStatus() {
    try { setNfqwsStatus(await apiCall<NfqwsStatus>('GET', 'nfqws2/status')) }
    catch { setNfqwsStatus(null) }
  }

  async function controlNfqws(action: 'start' | 'stop') {
    setControlPending(true)
    setNfqwsError('')
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('POST', 'nfqws2/control', { action })
      if (!result.success) throw new Error(result.error || 'Не удалось изменить состояние nfqws2')
      await refreshNfqwsStatus()
      showToast(action === 'start' ? 'nfqws2 запущен' : 'nfqws2 остановлен; очередь пропускает трафик')
    } catch (error) { setNfqwsError(error instanceof Error ? error.message : 'Ошибка nfqws2') }
    finally { setControlPending(false) }
  }

  async function attachNfqwsToXray() {
    if (!window.confirm('Подключить nfqws2 к маршрутизации Xray? Xray перезапустится, поэтому действующие VPN-соединения кратковременно прервутся.')) return
    setControlPending(true)
    setNfqwsError('')
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('POST', 'nfqws2/attach-xray', {})
      if (!result.success) throw new Error(result.error || 'Не удалось подключить nfqws2 к Xray')
      showToast('nfqws2 подключён к Xray; теперь его можно выбрать в маршрутах')
      window.location.reload()
    } catch (error) { setNfqwsError(error instanceof Error ? error.message : 'Ошибка подключения nfqws2') }
    finally { setControlPending(false) }
  }

  async function manageAddon(addon: 'csqtt' | 'wdtt-plus' | 'nfqws2', action: 'install' | 'remove') {
    const name = addon === 'csqtt' ? 'CSQTT' : addon === 'wdtt-plus' ? 'WDTT Plus' : 'nfqws2 · zapret2'
    setAddonConfirmation({ addon, action, name })
  }

  const [addonConfirmation, setAddonConfirmation] = useState<{ addon: 'csqtt' | 'wdtt-plus' | 'nfqws2'; action: 'install' | 'remove'; name: string } | null>(null)

  async function submitAddon() {
    if (!addonConfirmation) return
    const { addon, action, name } = addonConfirmation
    setControlPending(true)
    setCsqttError('')
    setWdttError('')
    setNfqwsError('')
    try {
      const result = await apiCall<{ success: boolean; restarted?: boolean; error?: string }>('POST', `addons/${action}`, { addon, confirm: true })
      if (!result.success) throw new Error(result.error || `Не удалось ${action === 'remove' ? 'удалить' : 'установить'} ${name}`)
      await Promise.all([refreshCsqttStatus(), refreshWdttStatus(), refreshNfqwsStatus()])
      showToast(`${name} ${action === 'remove' ? 'удалён' : 'установлен'}${result.restarted ? '; Xray перезапущен' : ''}`)
      if (result.restarted) window.location.reload()
      else onRefreshStatus()
    } catch (error) {
      const message = error instanceof Error ? error.message : `Ошибка управления ${name}`
      if (addon === 'csqtt') setCsqttError(message)
      else if (addon === 'wdtt-plus') setWdttError(message)
      else setNfqwsError(message)
    } finally { setControlPending(false); setAddonConfirmation(null) }
  }

  async function controlWdtt(action: 'start' | 'stop' | 'restart') {
    setControlPending(true)
    setWdttError('')
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('POST', 'wdtt-plus/control', { action })
      if (!result.success) throw new Error(result.error || 'Не удалось управлять WDTT Plus')
      showToast(action === 'stop' ? 'WDTT Plus остановлен' : 'WDTT Plus запускается; VK-звонки и SOCKS5 появятся после подключения')
      await refreshWdttStatus()
    } catch (error) { setWdttError(error instanceof Error ? error.message : 'Ошибка WDTT Plus') }
    finally { setControlPending(false) }
  }

  async function attachWdttToXray() {
    setControlPending(true)
    setWdttError('')
    try {
      const result = await apiCall<{ success: boolean; restarted?: boolean; error?: string }>('POST', 'wdtt-plus/attach-xray', {})
      if (!result.success) throw new Error(result.error || 'Не удалось добавить WDTT Plus в Xray')
      showToast(result.restarted ? 'WDTT Plus добавлен, Xray перезапущен с новым узлом' : 'WDTT Plus добавлен; Xray загрузит узел при переключении')
      await refreshWdttStatus()
      close()
      window.location.reload()
    } catch (error) { setWdttError(error instanceof Error ? error.message : 'Ошибка WDTT Plus') }
    finally { setControlPending(false) }
  }

  async function controlService(action: 'start' | 'stop' | 'hardRestart') {
    setControlPending(true)
    dispatch({ type: 'SET_SERVICE_STATUS', status: 'pending', pendingText: 'Управление ядром...' })
    try {
      const result = await apiCall<{ success: boolean; error?: string; output?: string }>('POST', 'control', { action })
      showToast(result.success ? action === 'start' ? 'Ядро запущено' : action === 'stop' ? 'Ядро остановлено' : 'Ядро перезапущено' : result.error || result.output || 'Ошибка управления ядром', result.success ? 'success' : 'error')
    } catch (error) { showToast(error instanceof Error ? error.message : 'Ошибка управления ядром', 'error') }
    finally { setControlPending(false); onRefreshStatus() }
  }

  async function controlCsqtt(action: 'start' | 'stop' | 'restart') {
    setControlPending(true)
    setCsqttError('')
    try {
      const result = await apiCall<{ success: boolean; error?: string }>('POST', 'csqtt/control', { action })
      if (!result.success) throw new Error(result.error || 'Не удалось управлять CSQTT')
      showToast(action === 'start' ? 'Процесс CSQTT запущен; проверяем туннель' : action === 'stop' ? 'CSQTT остановлен' : 'Процесс CSQTT перезапущен; проверяем туннель')
      await refreshCsqttStatus()
    } catch (error) { setCsqttError(error instanceof Error ? error.message : 'Ошибка CSQTT') }
    finally { setControlPending(false) }
  }

  const isOpen = embedded ? active : modals.showCoreManageModal
  useEffect(() => {
    if (!isOpen) return
    let live = true
    const load = async () => {
      try {
        const data = await apiCall<{coreMetrics:Record<string,Metric>}>('GET','status',undefined,{timeoutMs:4000})
        if (live) setMetrics(data.coreMetrics ?? {})
      } catch { if (live) setMetrics({}) }
    }
    void load()
    const timer = window.setInterval(load,5000)
    return () => {live=false; window.clearInterval(timer)}
  }, [isOpen])

  const refreshModuleSummaries = async () => {
    try {
      const c = await apiCall<{ success?: boolean; workers?: number; turnTransport?: string; activeProfileId?: string; activeProfile?: string; profiles?: Array<{ id: string; name: string }> }>('GET', 'csqtt/settings')
      if (c && c.success !== false) {
        const activeId = c.activeProfileId || c.activeProfile || 'default'
        const prof = c.profiles?.find((p) => p.id === activeId)
        setCsqttSummary({
          profileName: prof?.name,
          transport: c.turnTransport === 'tcp_tls' ? 'TCP/TLS' : c.turnTransport ? c.turnTransport.toUpperCase() : undefined,
          workers: c.workers,
        })
      }
    } catch { /* ignore */ }
    try {
      const w = await apiCall<{ success?: boolean; workers?: number; rtNetwork?: boolean }>('GET', 'wdtt-plus/settings')
      if (w && w.success !== false) {
        setWdttSummary({ rtNetwork: !!w.rtNetwork, workers: w.workers })
      }
    } catch { /* ignore */ }
  }

  useEffect(() => {
    if (isOpen) {
      void refreshCsqttStatus()
      void refreshWdttStatus()
      void refreshNfqwsStatus()
      void refreshModuleSummaries()
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const timer = window.setInterval(() => { void refreshCsqttStatus(); void refreshWdttStatus(); void refreshNfqwsStatus() }, 5000)
    return () => window.clearInterval(timer)
  }, [isOpen])

  const close = () => {
    setVkAuthOpen(false)
    setVkRedirect('')
    setVkAuthError('')
    setEditingCsqtt(false)
    setEditingWdtt(false)
    setEditingNfqws(false)
    setCsqttPassword('')
    setCsqttVkToken('')
    setCsqttManualHashes('')
    setCsqttLink('')
    setCsqttLinkParsed(false)
    dispatch({ type: 'SHOW_MODAL', modal: 'showCoreManageModal', show: false })
  }

  const closeCurrentView = () => {
    if (editingWdtt) { setEditingWdtt(false); return }
    if (editingNfqws) { setEditingNfqws(false); return }
    if (editingCsqtt) { setEditingCsqtt(false); return }
    close()
  }
  const editing = editingCsqtt || editingWdtt || editingNfqws
  useEffect(() => {
    if (!embedded || !editing) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prevOverflow
    }
  }, [embedded, editing])
  const [discard,setDiscard] = useState(false)
  const [childDirty,setChildDirty] = useState(false)
  const csqttDirty = !!csqttLink.trim() || csqttSrtpMode !== csqttSavedSrtpMode || JSON.stringify({ profiles: csqttProfiles, activeProfileId: csqttActiveProfileId }) !== csqttSavedProfileState || Number(csqttHashes) !== csqttSavedValues.hashes || Number(csqttWorkers) !== csqttSavedValues.workers || csqttPeer.trim() !== csqttSavedValues.peer || csqttHashMode !== csqttSavedValues.hashMode || csqttFingerprint !== csqttSavedValues.fingerprint || csqttObfs !== csqttSavedValues.obfs || csqttTurnTransport !== csqttSavedValues.turnTransport || csqttTurnSubnet !== csqttSavedValues.turnSubnet || csqttTurnIpLimit !== csqttSavedValues.turnIpLimit || csqttCustomTurnIps.trim() !== csqttSavedValues.customTurnIps || !!csqttPassword || !!csqttVkToken || !!csqttManualHashes
  function requestClose(){
    if (editingCsqtt ? csqttDirty : childDirty) setDiscard(true)
    else close()
  }

  const mainBody = (
    <>
        {editingWdtt ? <WdttPlusSettings onDirty={setChildDirty} onCancel={embedded ? requestClose : closeCurrentView} onBack={() => setEditingWdtt(false)} onRefresh={() => { void refreshWdttStatus(); void refreshModuleSummaries() }} /> : editingNfqws ? <Nfqws2Settings onDirty={setChildDirty} onCancel={embedded ? requestClose : closeCurrentView} onBack={() => setEditingNfqws(false)} onRefresh={() => void refreshNfqwsStatus()} /> : editingCsqtt ? <div className="flex min-h-0 flex-col gap-2"><div data-csqtt-settings-body className="min-h-0 space-y-2 overflow-y-auto pr-1 [--spacing-ui-control:2.25rem] [&_input]:h-9 [&_select]:h-9 [&_button]:min-h-0">
          <div className="grid grid-cols-1 items-end gap-2 border-b pb-2 md:grid-cols-2">
            <div className="flex items-end gap-1.5">
              <label className="min-w-0 flex-1 text-sm font-medium">Подключение{renamingCsqttProfile ? <Input className="mt-1 h-9" aria-label="Название подключения" maxLength={80} value={csqttProfiles.find(p => p.id === csqttActiveProfileId)?.name ?? ''} onChange={event => setCsqttProfiles(profiles => profiles.map(p => p.id === csqttActiveProfileId ? { ...p, name: event.target.value } : p))} /> : <select className="bg-input-background border-border mt-1 h-9 w-full rounded-md border px-2 text-sm" value={csqttActiveProfileId} onChange={event => selectCsqttProfile(event.target.value)} disabled={savingCsqtt}>{csqttProfiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</label>
              <Button size="sm" variant="outline" className="h-9 w-9 shrink-0 p-0" aria-label={renamingCsqttProfile ? 'Завершить переименование' : 'Переименовать подключение'} title={renamingCsqttProfile ? 'Готово' : 'Переименовать'} disabled={savingCsqtt} onClick={() => setRenamingCsqttProfile(value => !value)}>{renamingCsqttProfile ? <IconCheck size={16} /> : <IconPencil size={16} />}</Button>
              <Button size="sm" variant="outline" className="h-9 shrink-0 px-2.5" disabled={savingCsqtt || csqttProfiles.length >= 32} onClick={addCsqttProfile}>Добавить</Button>
              <Button size="sm" variant="outline" className="h-9 shrink-0 px-2.5" disabled={savingCsqtt || csqttProfiles.length < 2} onClick={removeCsqttProfile}>Удалить</Button>
            </div>
            <label className="min-w-0 text-sm font-medium">Ссылка CSQTT · необязательно<SettingInfo label="Ссылка CSQTT">Можно заполнить сервер, порт и пароль вручную. Вставленная ссылка автоматически заполняет адрес, пароль, хеши, VK-токен и число потоков, если они есть в ссылке. Изменения применяются после сохранения.</SettingInfo><Input className="mt-1" aria-label="Ссылка CSQTT" type="password" autoComplete="off" value={csqttLink} onChange={event => { setCsqttLink(event.target.value); setCsqttLinkParsed(false); setCsqttError('') }} placeholder="Вставьте csqtt://… или заполните поля ниже" /></label>
          </div>
          {csqttDeviceId && !csqtt253Client && <p className="text-muted-foreground break-all text-xs">Device ID:<SettingInfo label="Device ID">Постоянный идентификатор роутера. Сервер CSQTT может привязывать к нему пароль; для другого устройства нужен новый пароль или сброс привязки.</SettingInfo> <span className="select-all">{csqttDeviceId}</span></p>}
          {csqttStatus?.diagnostic && <p role="alert" className="text-sm text-amber-400">{csqttStatus.diagnostic}</p>}
          {csqttLinkParsed && <p className="text-xs text-green-400">Параметры ссылки подставлены. Сохраните изменения.</p>}
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_110px] gap-2">
              <label className="min-w-0 text-sm font-medium">Сервер<Input className="mt-1" aria-label="Сервер CSQTT" value={csqttHost} onChange={event => updateCsqttEndpoint(event.target.value, csqttPort)} placeholder="IP или домен" /></label>
              <label className="text-sm font-medium">Порт<Input className="mt-1" aria-label="Порт CSQTT" type="number" min="1" max="65535" value={csqttPort} onChange={event => updateCsqttEndpoint(csqttHost, event.target.value)} placeholder="46000" /></label>
            </div>
            <label className="min-w-0 text-sm font-medium">Пароль сервера <SettingInfo label="Пароль сервера">Пароль от сервера CSQTT. Пустое поле сохраняет прежний пароль. Пароль хранится отдельно для каждого подключения.</SettingInfo><span className={csqttHasPassword ? 'text-green-400' : 'text-amber-400'}>{csqttHasPassword ? '· сохранён' : '· не сохранён'}</span><Input className="mt-1" type="password" autoComplete="new-password" value={csqttPassword} onChange={(event) => setCsqttPassword(event.target.value)} placeholder={csqttHasPassword ? 'Новый пароль (пусто = без изменений)' : 'Введите пароль'} /></label>
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2"><label className="block text-sm font-medium">Общий VK-аккаунт <SettingInfo label="VK-токен">Нужен для автоматического получения звонков и создания ручных хешей. Вставьте токен или получите через вход VK; пустое поле сохраняет прежний.</SettingInfo><span className={csqttHasVkToken ? 'text-green-400' : 'text-amber-400'}>{csqttHasVkToken ? '· сохранён' : '· не сохранён'}</span><Input className="mt-1" type="password" autoComplete="off" value={csqttVkToken} onChange={(event) => setCsqttVkToken(event.target.value)} placeholder={csqttHasVkToken ? 'Новый токен (пусто = без изменений)' : 'Введите токен'} /></label><Button className="h-ui-control bg-[#0077ff] text-white hover:bg-[#0066dd]" onClick={() => { setVkRedirect(''); setVkAuthError(''); setVkAuthOpen(true) }}>Войти в VK</Button></div>
            <div className="grid grid-cols-2 content-start gap-2">
              {csqttClientVersion.startsWith('2.1.9') && csqttHashMode === 'auto_js'
                ? <label className="min-w-0 text-sm font-medium">Звонки<SettingInfo label="Звонки">В Авто ВК клиент 2.1.9 использует один звонок и распределяет по нему потоки.</SettingInfo><Input className="mt-1" value="1 · Авто ВК" readOnly /></label>
                : <label className="min-w-0 text-sm font-medium">Хеши<SettingInfo label="Хеши">Число используемых ручных ссылок/хешей: 1–6. В Авто API число звонков определяется потоками, а Авто ВК 2.1.9 использует один звонок.</SettingInfo>{csqttHashMode === 'auto_api' ? ' · автоматически' : ''}<select className="bg-input-background border-border mt-1 h-9 w-full rounded-md border px-2 text-sm disabled:opacity-50" value={csqttHashes} disabled={csqttHashMode === 'auto_api'} onChange={(event) => setCsqttHashes(event.target.value)}>{Array.from({ length: 6 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</select></label>}
              <label className="min-w-0 text-sm font-medium">Потоки<SettingInfo label="Потоки">Общий пул параллельных соединений для всех устройств. Больше потоков может увеличить скорость, но также расход CPU и памяти.</SettingInfo><select className="bg-input-background border-border mt-1 h-9 w-full rounded-md border px-2 text-sm" value={csqttWorkers} onChange={(event) => setCsqttWorkers(event.target.value)}>{csqtt253Client && Number(csqttWorkers) % 10 !== 0 && <option value={csqttWorkers}>{csqttWorkers} · текущее</option>}{(csqtt253Client ? Array.from({ length: 10 }, (_, i) => (i + 1) * 10) : csqttApkClient ? Array.from({ length: 97 }, (_, i) => i + 3) : Array.from({ length: 14 }, (_, i) => (i + 1) * 9)).map((workers) => <option key={workers} value={workers}>{workers}</option>)}</select></label>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-4">
            <label className="text-sm font-medium">Режим хешей<SettingInfo label="Режим хешей">Ручной — готовые ссылки. Авто API — звонки через VK API; число звонков определяется версией клиента и потоками. Авто ВК — получение звонков клиентом. Автоматическим режимам нужен VK-токен.</SettingInfo><select className="bg-input-background border-border mt-1 h-9 w-full rounded-md border px-2 text-sm" value={csqttHashMode} onChange={(event) => setCsqttHashMode(event.target.value)}><option value="manual">Ручной</option><option value="auto_api">Авто API</option><option value="auto_js">Авто ВК</option></select></label>
            {csqtt253Client ? <label className="text-sm font-medium">Режим SRTP<SettingInfo label="Режим SRTP">Авто — DTLS-SRTP с переходом к WRAP-SRTP. DTLS-SRTP — рукопожатие DTLS. WRAP-SRTP — обёртка с производными ключами без рукопожатия DTLS.</SettingInfo><select className="bg-input-background border-border mt-1 h-9 w-full rounded-md border px-2 text-sm" aria-label="Режим SRTP" value={csqttSrtpMode} onChange={event => setCsqttSrtpMode(event.target.value)}><option value="auto">Авто</option><option value="dtls-srtp">DTLS-SRTP</option><option value="wrap-srtp">WRAP-SRTP</option></select></label> : <label className="text-sm font-medium">Маскировка<SettingInfo label="Маскировка">Простая — профиль audio, средняя — video. Выбор влияет на оформление трафика клиента и не гарантирует отсутствие ограничений VK.</SettingInfo><select className="bg-input-background border-border mt-1 h-9 w-full rounded-md border px-2 text-sm" value={csqttObfs} onChange={(event) => setCsqttObfs(event.target.value)}><option value="audio">Простая</option><option value="video">Средняя</option></select></label>}
            <label className="text-sm font-medium">Транспорт<SettingInfo label="Транспорт">UDP — обычный режим. TCP — соединение с TURN по TCP; TLS используется при адресе turns:. Это транспорт туннеля, а не правило запрета QUIC для сайтов.</SettingInfo><select className="bg-input-background border-border mt-1 h-9 w-full rounded-md border px-2 text-sm" value={csqttTurnTransport} onChange={(event) => { setCsqttTurnTransport(event.target.value); if (event.target.value !== 'udp') setCsqttTurnSubnet('') }}><option value="udp">UDP</option><option value="tcp_tls">TCP (TLS при turns:)</option></select></label>
          <label className="block text-sm font-medium">Отпечаток<SettingInfo label="Отпечаток">Семейство браузерного профиля для запросов VK. Это не только User-Agent: клиент также хранит параметры профиля. Изменение применяется после перезапуска.</SettingInfo><select className="bg-input-background border-border mt-1 h-9 w-full rounded-md border px-2 text-sm" value={csqttFingerprint} onChange={(event) => setCsqttFingerprint(event.target.value)}><option value="firefox">Firefox</option><option value="chrome">Chrome</option><option value="safari">Safari</option><option value="edge">Edge</option><option value="opera">Opera</option></select></label>
          </div>
          {csqttHashMode === 'manual' && <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto]"><label className="block text-sm font-medium">Ссылки или хеши VK <SettingInfo label="Ссылки и хеши VK">Готовые ссылки звонков через запятую. Пустое поле сохраняет прежние. Создание кнопкой требует сохранённого токена; затем сохраните и примените в течение 10 минут.</SettingInfo><span className={csqttHasManualHashes ? 'text-green-400' : 'text-amber-400'}>{csqttHasManualHashes ? '· сохранены' : '· не сохранены'}</span><Input type="password" autoComplete="off" value={csqttManualHashes} onChange={(event) => setCsqttManualHashes(event.target.value)} placeholder={csqttHasManualHashes ? 'Новые ссылки через запятую (пусто = без изменений)' : 'До 6 ссылок через запятую'} /></label><Button size="sm" variant="outline" disabled={generatingCsqtt || !validCsqttNumbers || !csqttHasVkToken} onClick={() => void generateCsqttManualHashes()}>{generatingCsqtt ? 'Создание звонков…' : `Создать и заполнить ${csqttHashes} хеш(а)`}</Button></div>}


          {csqttApkClient && <div className="text-sm font-medium">TURN подсети
            <Button variant="outline" className="mt-1 flex h-9 w-full justify-between" disabled={csqttTurnTransport !== 'udp'} onClick={() => { setTurnDraftSubnet(csqttTurnSubnet); setTurnDraftLimit(csqttTurnIpLimit); setTurnPickerOpen(true) }}><span>{csqttTurnPresets.find(p => p.id === csqttTurnSubnet)?.title ?? (csqttTurnSubnet === 'custom' ? 'Сохранённые IP' : 'Автоматически')}</span><span aria-hidden="true">›</span></Button>
          </div>}
          {csqttError && <p role="alert" className="text-sm text-red-500">{csqttError}</p>}
          </div><div className="bg-card relative z-10 -mx-4 flex shrink-0 justify-end gap-2 border-t px-4 py-3"><Button variant="outline" onClick={embedded ? requestClose : closeCurrentView}>Отмена</Button><Button disabled={savingCsqtt || !csqttDirty || !!csqttLink.trim() || !validCsqttNumbers || !csqttHost.trim() || !/^\d+$/.test(csqttPort) || Number(csqttPort) < 1 || Number(csqttPort) > 65535 || (csqttHashMode === 'manual' && !csqttHasManualHashes && !csqttManualHashes.trim())} onClick={async () => { await saveCsqttSettings(); void refreshModuleSummaries() }}>Сохранить</Button>{csqttRestartRequired && <Button disabled={savingCsqtt || csqttDirty} onClick={restartCsqtt}>Применить</Button>}</div>
        </div> : <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="text-muted-foreground px-1 text-xs font-medium uppercase tracking-wide">Основные ядра</div>
            <div className="space-y-1.5">
              {CORES.map((core) => {
                const isActive = currentCore === core.id
                const isInstalled = availableCores.includes(core.id)
                const version = coreVersions[core.id as keyof typeof coreVersions]
                const corePill =
                  core.id === 'xray'
                    ? 'border-sky-500/35 bg-sky-500/15 text-sky-700 dark:text-sky-400'
                    : 'border-violet-500/35 bg-violet-500/15 text-violet-700 dark:text-violet-300'

                return (
                  <div
                    key={core.id}
                    className={cn(
                      'flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2 transition-colors',
                      isActive ? 'border-primary/40 bg-primary/5' : 'border-border/70 bg-input-background/40',
                    )}
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className={cn('rounded-md border px-2 py-0.5 text-xs font-semibold', corePill)}>
                        {core.label}
                      </span>
                      {isActive && (
                        <Badge variant="outline" className={serviceStatus === 'running' ? 'rounded-sm border-none bg-emerald-500/15 px-2 text-xs text-emerald-500' : 'rounded-sm border-none bg-amber-500/15 px-2 text-xs text-amber-400'}>
                          {serviceStatus === 'running' ? 'Работает' : 'Остановлен'}
                        </Badge>
                      )}
                      {!isInstalled && (
                        <Badge variant="outline" className="rounded-sm border-none bg-red-500/15 px-2 text-xs text-red-400">
                          Не установлено
                        </Badge>
                      )}
                      {isInstalled && <span className="text-muted-foreground font-mono text-xs">{version || 'Установлено'}</span>}
                    </div>
                    <div className="flex shrink-0 flex-nowrap items-center gap-1.5 whitespace-nowrap">
                      {isInstalled && <Button variant="outline" size="sm" onClick={() => { close(); onOpenUpdate(core.id) }}>Обновить</Button>}
                      {!isActive && isInstalled && (
                        <Button
                          size="sm"
                          disabled={controlPending || serviceStatus === 'pending'}
                          onClick={() => {
                            close()
                            onSwitchCore(core.id)
                          }}
                        >
                          Переключить
                        </Button>
                      )}
                      {isActive && <>
                        {serviceStatus === 'running' ? <>
                          <Button variant="outline" size="sm" disabled={controlPending} onClick={() => void controlService('hardRestart')}>Перезагрузить</Button>
                          <Button variant="outline" size="sm" className="hover:border-destructive/50 hover:text-destructive" disabled={controlPending} onClick={() => void controlService('stop')}>Остановить</Button>
                        </> : <Button size="sm" disabled={controlPending || serviceStatus === 'pending'} onClick={() => void controlService('start')}>Запустить</Button>}
                      </>}
                      {!isInstalled && <Button size="sm" onClick={() => { close(); onOpenUpdate(core.id) }}>Установить</Button>}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-muted-foreground px-1 text-xs font-medium uppercase tracking-wide">Дополнительные сервисы</div>
            <div className="space-y-1.5">
              <div className="border-border/70 bg-input-background/40 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold whitespace-nowrap"><ProtocolName name="CSQTT" /></span>
                    {csqttStatus && (
                      <Badge variant="outline" className={csqttStatus.ready ? 'rounded-sm border-none bg-emerald-500/15 px-2 text-xs text-emerald-500' : 'rounded-sm border-none bg-amber-500/15 px-2 text-xs text-amber-400'}>
                        {csqttStatus.ready ? 'Работает' : csqttStatus.health?.state === 'restarting' ? 'Восстановление' : csqttStatus.running ? 'Проверка туннеля' : csqttStatus.installed ? 'Остановлен' : 'Не установлен'}
                      </Badge>
                    )}
                    <span className="text-muted-foreground font-mono text-xs">{csqttStatus?.clientVersion ? `v${csqttStatus.clientVersion}` : 'Сервис'}{csqttStatus?.interface ? ' · csqtt0' : ''}</span>
                  </div>
                  {csqttStatus?.health && !csqttStatus.ready && <p className="text-muted-foreground mt-1 max-w-100 text-xs">{csqttStatus.health.message}{csqttStatus.health.failures > 0 ? ` · неудачных проверок: ${csqttStatus.health.failures}` : ''}{csqttStatus.health.retryAt ? ` · следующая попытка после ${new Date(csqttStatus.health.retryAt * 1000).toLocaleTimeString()}` : ''}</p>}
                  {csqttStatus?.vkApiNotice && <p className="mt-1 max-w-100 text-xs text-amber-400">{csqttStatus.vkApiNotice}</p>}
                  {csqttStatus?.vkAccountNotice && <p className="mt-1 max-w-100 text-xs text-amber-400">{csqttStatus.vkAccountNotice}</p>}
                  {csqttStatus?.diagnostic && <p role="alert" className="mt-1 max-w-100 text-xs text-amber-400">{csqttStatus.diagnostic}</p>}
                </div>
                <div className="flex shrink-0 flex-nowrap items-center gap-1.5 whitespace-nowrap">
                  <Button size="sm" variant="secondary" disabled={!csqttStatus?.installed} onClick={() => void openCsqttSettings()}>Настроить</Button>
                  {csqttStatus?.installed && (csqttStatus.running ? <>
                    <Button variant="outline" size="sm" disabled={controlPending} onClick={() => void controlCsqtt('restart')}>Перезагрузить</Button>
                    <Button variant="outline" size="sm" disabled={controlPending} onClick={() => void controlCsqtt('stop')}>Остановить</Button>
                  </> : <>
                    <Button variant="outline" size="sm" disabled={controlPending || Boolean(csqttStatus.vkApiNotice)} onClick={() => void controlCsqtt('start')}>Запустить</Button>
                    {csqttStatus.vkApiNotice && <Button variant="outline" size="sm" disabled={controlPending} onClick={() => void controlCsqtt('stop')}>Остановить</Button>}
                  </>)}
                  {csqttStatus && <Button variant="outline" size="sm" className={csqttStatus.installed ? 'hover:border-destructive/50 hover:text-destructive' : ''} disabled={controlPending} onClick={() => void manageAddon('csqtt', csqttStatus.installed ? 'remove' : 'install')}>{csqttStatus.installed ? 'Удалить' : 'Установить'}</Button>}
                </div>
              </div>
              {csqttStatus?.captcha && <div className="space-y-2 rounded-md border border-amber-500 p-3"><p>VK запросил капчу.</p><a className="text-blue-400 underline" href={csqttStatus.captcha.redirect_uri} target="_blank" rel="noopener noreferrer">Открыть капчу VK</a><p className="text-muted-foreground text-xs">После ручного прохождения вставьте success_token из ответа captchaNotRobot.check (вкладка «Сеть» в инструментах браузера). Автоматическое получение результата из другой вкладки пока не поддерживается.</p><Input type="password" autoComplete="off" value={captchaResult} onChange={(event) => setCaptchaResult(event.target.value)} placeholder="Результат прохождения капчи" /><Button disabled={controlPending || !captchaResult.trim()} onClick={() => void submitCsqttCaptcha()}>Передать результат</Button></div>}
              {csqttError && <p role="alert" className="text-sm text-red-500">{csqttError}</p>}

              <div className="border-border/70 bg-input-background/40 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold whitespace-nowrap"><ProtocolName name="WDTT Plus" /></span>
                    {wdttStatus && <Badge variant="outline" className={wdttStatus.ready ? 'rounded-sm border-none bg-emerald-500/15 px-2 text-xs text-emerald-500' : 'rounded-sm border-none bg-amber-500/15 px-2 text-xs text-amber-400'}>{wdttStatus.ready ? 'Работает' : wdttStatus.running ? 'Туннель не отвечает' : wdttStatus.installed ? 'Остановлен' : 'Не установлен'}</Badge>}
                    <span className="text-muted-foreground font-mono text-xs">{wdttStatus?.clientVersion ?? 'v18'} · SOCKS5</span>
                  </div>
                  {!wdttStatus?.attached && <p className="text-muted-foreground mt-0.5 text-xs">Узел Xray не добавлен</p>}
                </div>
                <div className="flex shrink-0 flex-nowrap items-center gap-1.5 whitespace-nowrap">
                  <Button size="sm" variant="secondary" disabled={!wdttStatus?.installed} onClick={() => setEditingWdtt(true)}>Настроить</Button>
                  {wdttStatus?.installed && (wdttStatus.running ? <>
                    <Button variant="outline" size="sm" disabled={controlPending} onClick={() => void controlWdtt('restart')}>Перезагрузить</Button>
                    <Button variant="outline" size="sm" disabled={controlPending} onClick={() => void controlWdtt('stop')}>Остановить</Button>
                  </> : <Button variant="outline" size="sm" disabled={controlPending} onClick={() => void controlWdtt('start')}>Запустить</Button>)}
                  {wdttStatus?.ready && !wdttStatus.attached && <Button variant="outline" size="sm" disabled={controlPending} onClick={() => void attachWdttToXray()}>В Xray</Button>}
                  {wdttStatus && <Button variant="outline" size="sm" className={wdttStatus.installed ? 'hover:border-destructive/50 hover:text-destructive' : ''} disabled={controlPending} onClick={() => void manageAddon('wdtt-plus', wdttStatus.installed ? 'remove' : 'install')}>{wdttStatus.installed ? 'Удалить' : 'Установить'}</Button>}
                </div>
              </div>
              {wdttError && <p role="alert" className="text-sm text-red-500">{wdttError}</p>}

              <div className="border-border/70 bg-input-background/40 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold whitespace-nowrap"><ProtocolName name="nfqws2 · zapret2" tag="nfqws-direct" /></span>
                  {nfqwsStatus && <Badge variant="outline" className={nfqwsStatus.running ? 'rounded-sm border-none bg-emerald-500/15 px-2 text-xs text-emerald-500' : 'rounded-sm border-none bg-amber-500/15 px-2 text-xs text-amber-400'}>{nfqwsStatus.running ? nfqwsStatus.mode === 'global' ? 'Работает' : 'Пробный режим' : nfqwsStatus.installed ? 'Остановлен' : 'Не установлен'}</Badge>}
                  {nfqwsStatus?.installed && <Badge variant="outline" title={`Последняя проверка активной стратегии: ${nfqwsStatus.lastCheck?.checkedAt ? new Date(nfqwsStatus.lastCheck.checkedAt).toLocaleString('ru-RU') : 'не выполнялась'}.`} className={cn('rounded-sm px-2 font-mono text-xs', nfqwsResultColor)}>{nfqwsStatus.lastCheck ? `TCP ${nfqwsStatus.lastCheck.tcpSites ?? nfqwsStatus.lastCheck.results?.filter(item => item.protocol === 'tcp' && item.ok).length ?? 0}/${nfqwsStatus.lastCheck.siteCount || 3} · QUIC ${nfqwsStatus.lastCheck.http3Sites ?? nfqwsStatus.lastCheck.results?.filter(item => item.protocol === 'h3' && item.ok).length ?? 0}/${nfqwsStatus.lastCheck.requiredQuicSites ?? nfqwsStatus.lastCheck.siteCount ?? 3}` : `${nfqwsStatus.strategyMode === 'tcp' ? 'TCP' : 'TCP + QUIC'} · не проверено`}</Badge>}
                  {nfqwsStatus?.search?.running && <Badge variant="outline" className="rounded-sm border-sky-500/30 bg-sky-500/10 px-2 text-xs text-sky-400"><IconLoader2 className="mr-1 size-3 animate-spin" />Подбор</Badge>}
                </div>
                <div className="flex shrink-0 flex-nowrap items-center gap-1.5 whitespace-nowrap">
                  {nfqwsStatus?.installed && <Button size="sm" variant="secondary" onClick={() => setEditingNfqws(true)}>Настроить</Button>}
                  {nfqwsStatus?.installed && !nfqwsStatus.globalReady && <Button size="sm" variant="outline" disabled={controlPending} onClick={() => void attachNfqwsToXray()}>В Xray</Button>}
                  {nfqwsStatus?.installed && <Button size="sm" variant="outline" disabled={controlPending} onClick={() => void controlNfqws(nfqwsStatus.running ? 'stop' : 'start')}>{nfqwsStatus.running ? 'Остановить' : 'Запустить'}</Button>}
                  {nfqwsStatus && <Button size="sm" variant="outline" className={nfqwsStatus.installed ? 'hover:border-destructive/50 hover:text-destructive' : ''} disabled={controlPending} onClick={() => void manageAddon('nfqws2', nfqwsStatus.installed ? 'remove' : 'install')}>{nfqwsStatus.installed ? 'Удалить' : 'Установить'}</Button>}
                </div>
              </div>
              {nfqwsError && <p role="alert" className="text-sm text-red-500">{nfqwsError}</p>}
            </div>
          </div>
        </div>}
    </>
  )

  return (
    <>
    {embedded ? (
      <section className="kit-overview">
        <h2><IconCpu size={19}/> Ядра</h2>
        <div className="kit-grid kit-engines">
              {CORES.map((core) => {
                const isActive = currentCore === core.id
                const isInstalled = availableCores.includes(core.id)
                const version = coreVersions[core.id]
                const metric = metrics[core.id]
                const isRunningCore = isActive && serviceStatus === 'running'
                return (
          <article key={core.id} className={cn("kit-card",isActive && "kit-current")}>
            <div className="kit-top">
              <span className="kit-icon">{core.id === 'xray' ? <IconRoute/> : <IconLayersIntersect/>}</span>
              <strong>{core.label}</strong>
                      <span className="inline-flex items-center gap-1.5 text-sm">
                        <span
                          className={cn(
                            'size-2 shrink-0 rounded-full',
                            isRunningCore ? 'bg-emerald-400' : isActive ? 'bg-amber-400' : 'bg-muted-foreground/50',
                          )}
                        />
                        <span className={isRunningCore ? 'font-medium text-emerald-400' : 'text-muted-foreground'}>
                          {isRunningCore ? 'Активно' : isActive ? 'Остановлено' : 'Не активно'}
                        </span>
                      </span>
                    </div>
            <div className="kit-detail">{isInstalled ? formatVersion(version) || 'Установлено' : 'Не установлено'}{metric && ` · RAM ${(metric.memoryBytes / 1048576).toFixed(1)} МиБ · CPU ${metric.cpuPercent}% · ${Math.floor(metric.uptimeSeconds/3600)} ч ${Math.floor(metric.uptimeSeconds/60)%60} мин`}</div>
            <div className="kit-actions">
              {isActive && <Button size="sm" disabled={controlPending} onClick={() => void controlService(isRunningCore ? 'hardRestart' : 'start')}>{isRunningCore ? 'Перезапустить' : 'Запустить'}</Button>}
                      {isActive ? (
                        <>
                          <Button size="sm" variant="outline" disabled={controlPending} onClick={() => onOpenUpdate(core.id)}>
                            Обновить
                          </Button>
                {isRunningCore && <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button size="icon-sm" variant="outline" aria-label={`Действия ${core.label}`} disabled={controlPending}>
                                  <IconDots size={15} />
                                </Button>
                              }
                            />
                            <DropdownMenuContent align="end" className="min-w-40">
                {isRunningCore && (
                                <>

                                  <DropdownMenuItem onClick={() => void controlService('stop')}>Остановить</DropdownMenuItem>
                                </>

                              )}
                            </DropdownMenuContent>
                </DropdownMenu>}
                        </>
              ) : isInstalled ? (
                        <>
                          <Button size="sm" disabled={controlPending} onClick={() => onSwitchCore(core.id)}>
                            Переключить
                          </Button>
                <Button size="sm" variant="outline" disabled={controlPending} onClick={() => onOpenUpdate(core.id)}>Обновить</Button>
                        </>
                      ) : (
                        <Button size="sm" variant="outline" disabled={controlPending} onClick={() => onOpenUpdate(core.id)}>
                          Установить
                        </Button>
                      )}
                    </div>
          </article>
                )
              })}
            </div>
        <h2><IconPuzzle size={19}/> Модули</h2>
        <div className="kit-grid kit-modules">
              {[
                {
                  id: 'csqtt' as const,
                  name: 'CSQTT',
                  version: formatVersion(csqttStatus?.clientVersion),
                  subtitle: 'Туннель через VK TURN',
                  installed: !!csqttStatus?.installed,
                  running: !!(csqttStatus?.ready || (csqttStatus?.running && csqttStatus?.interface)),
                  statusText: csqttStatus?.ready || (csqttStatus?.running && csqttStatus?.interface)
                    ? 'Работает'
                    : csqttStatus?.installed
                      ? 'Остановлен'
                      : 'Не установлен',
                  info: [
                    csqttSummary?.profileName,
                    csqttSummary?.transport,
                    csqttSummary?.workers ? `${csqttSummary.workers} пот.` : null,
                  ].filter(Boolean).join(' · ') || (csqttStatus?.interface ? 'Интерфейс csqtt0 активен' : 'Интерфейс отключён'),
                  hint: csqttStatus?.interface ? 'Интерфейс csqtt0 подключён' : 'Интерфейс csqtt0 отключён',
                  onConfigure: () => void openCsqttSettings(),
                  onToggle: () => void controlCsqtt(csqttStatus?.running ? 'stop' : 'start'),
                  onRestart: () => void controlCsqtt('restart'),
                  onManage: () => void manageAddon('csqtt', csqttStatus?.installed ? 'remove' : 'install'),
                },
                {
                  id: 'wdtt-plus' as const,
                  name: 'WDTT Plus',
                  version: formatVersion(wdttStatus?.clientVersion),
                  subtitle: 'Локальный SOCKS5 · UDP',
                  installed: !!wdttStatus?.installed,
                  running: !!wdttStatus?.ready,
                  statusText: wdttStatus?.ready ? 'Работает' : wdttStatus?.installed ? 'Остановлен' : 'Не установлен',
                  info: [
                    wdttSummary ? (wdttSummary.rtNetwork ? 'TCP/TLS' : 'DTLS · UDP') : null,
                    wdttSummary?.workers ? `${wdttSummary.workers} пот.` : null,
                    wdttStatus?.attached ? 'Подключён к ядру' : 'Не подключён к ядру',
                  ].filter(Boolean).join(' · '),
                  hint: wdttStatus?.attached ? 'Узел подключён к ядру маршрутизации' : 'Узел не подключён к ядру',
                  onConfigure: () => setEditingWdtt(true),
                  onToggle: () => void controlWdtt(wdttStatus?.running ? 'stop' : 'start'),
                  onRestart: () => void controlWdtt('restart'),
                  onManage: () => void manageAddon('wdtt-plus', wdttStatus?.installed ? 'remove' : 'install'),
                },
                {
                  id: 'nfqws2' as const,
                  name: 'nfqws2 · zapret2',
                  version: formatVersion(nfqwsStatus?.version),
                  subtitle: nfqwsStatus?.strategyName || 'Обход DPI на прямом WAN',
                  installed: !!nfqwsStatus?.installed,
                  running: !!nfqwsStatus?.running,
                  statusText: nfqwsStatus?.running ? 'Работает' : nfqwsStatus?.installed ? 'Остановлен' : 'Не установлен',
                  info: [
                    nfqwsStatus?.strategyMode === 'tcp' ? 'TCP' : 'TCP + QUIC',
                    nfqwsCheck && !nfqwsCheck.stale
                      ? `TCP ${nfqwsTcp}/${nfqwsRequired} · QUIC ${nfqwsQuic}/${nfqwsRequiredQuic}`
                      : 'Не проверено',
                  ].join(' · '),
                  hint: nfqwsCheck?.checkedAt
                    ? `Последняя проверка: ${new Date(nfqwsCheck.checkedAt).toLocaleString('ru-RU')}`
                    : 'Проверка стратегии ещё не выполнялась',
                  onConfigure: () => setEditingNfqws(true),
                  onToggle: () => void controlNfqws(nfqwsStatus?.running ? 'stop' : 'start'),
                  onRestart: null,
                  onManage: () => void manageAddon('nfqws2', nfqwsStatus?.installed ? 'remove' : 'install'),
                },
              ].map((mod) => (
          <article key={mod.id} className="kit-card">
            <div className="kit-top">
              <span className="kit-icon"><ProtocolIcon id={mod.id} size={22} /></span>
              <strong>{mod.name}</strong>
                    <span className="inline-flex items-center gap-1.5 text-sm">
                      <span
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          mod.running ? 'bg-emerald-400' : mod.installed ? 'bg-amber-400' : 'bg-muted-foreground/50',
                        )}
                      />
                      <span className={mod.running ? 'font-medium text-emerald-400' : 'text-muted-foreground'}>
                        {mod.statusText}
                      </span>
                    </span>
                  </div>
            <div className="kit-detail" title={mod.subtitle}>
              {mod.installed && mod.version && <span>{mod.version}</span>}
              <span className="kit-subtitle truncate">{mod.subtitle}</span>
            </div>
            {mod.installed && <div className="kit-info truncate" title={mod.hint}>{mod.info}</div>}
            <div className="kit-actions">
                    {mod.installed ? (
                      <>
                        <Button size="sm" variant="secondary" onClick={mod.onConfigure}>
                          Настроить
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button size="icon-sm" variant="outline" aria-label={`Действия ${mod.name}`} disabled={controlPending}>
                                <IconDots size={15} />
                              </Button>
                            }
                          />
                          <DropdownMenuContent align="end" className="min-w-40">
                            {mod.onRestart && mod.running && (
                              <DropdownMenuItem onClick={mod.onRestart}>Перезагрузить</DropdownMenuItem>
                            )}
                            <DropdownMenuItem onClick={mod.onToggle}>
                              {mod.running ? 'Остановить' : 'Запустить'}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onClick={mod.onManage}>
                              Удалить модуль
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </>
                    ) : (
                      <Button size="sm" variant="outline" disabled={controlPending} onClick={mod.onManage}>
                        Установить
                      </Button>
                    )}
                  </div>
          </article>
              ))}
            </div>
        {editing && <Dialog open onOpenChange={open=>{if(!open) requestClose()}}>
          <DialogContent className="kit-editor" style={{width: editingCsqtt ? 760 : editingWdtt ? 680 : 960}} showCloseButton={false}>
            <DialogHeader className="kit-heading">
              <DialogTitle>{editingCsqtt ? 'CSQTT' : editingWdtt ? 'WDTT Plus' : 'nfqws2 · zapret2'}</DialogTitle>
              <Button variant="ghost" size="icon-sm" aria-label="Закрыть настройки" onClick={requestClose}><IconX/></Button>
            </DialogHeader>
            {mainBody}
            <AlertDialog open={discard} onOpenChange={setDiscard}>
              <AlertDialogContent size="sm">
                <AlertDialogHeader><AlertDialogTitle>Закрыть без сохранения?</AlertDialogTitle>
                <AlertDialogDescription>Изменения настроек модуля будут потеряны.</AlertDialogDescription></AlertDialogHeader>
                <AlertDialogFooter><Button variant="outline" onClick={()=>setDiscard(false)}>Продолжить</Button>
                <Button variant="destructive" onClick={()=>{setDiscard(false);close()}}>Сбросить изменения</Button></AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </DialogContent>
        </Dialog>}
      </section>
    ) : (
      <Dialog open={modals.showCoreManageModal} onOpenChange={(open) => !open && closeCurrentView()}>
        <DialogContent showCloseButton={!editingCsqtt && !editingWdtt && !editingNfqws} className={editingCsqtt ? 'flex! max-h-[95dvh] max-w-[min(96vw,960px)]! flex-col gap-2 overflow-hidden p-4! pb-0!' : editingWdtt ? 'flex! max-h-[95dvh] max-w-[min(96vw,900px)]! flex-col overflow-hidden pb-0!' : editingNfqws ? 'flex! max-h-[95dvh] max-w-[min(96vw,860px)]! flex-col gap-3 overflow-hidden p-4' : 'max-w-[min(96vw,760px)]!'}>
          {(editingCsqtt || editingWdtt || editingNfqws) && <Button variant="ghost" size="icon" className="text-ring hover:bg-muted! absolute top-4 right-4 transition-colors hover:text-foreground" aria-label="Вернуться к управлению ядром" onClick={closeCurrentView}><IconX className="size-6" /></Button>}
          <DialogHeader className="shrink-0">
            <DialogTitle className={`flex items-center gap-2 ${editingNfqws ? 'pr-8' : 'pb-3'}`}>
              <IconCpu size={24} className="text-chart-2" /> {editingWdtt ? 'Настройка WDTT Plus · Экспериментальный' : editingCsqtt ? 'Настройка CSQTT' : editingNfqws ? 'Настройка nfqws2' : 'Управление ядром'}
            </DialogTitle>
          </DialogHeader>
          {mainBody}
        </DialogContent>
      </Dialog>
    )}
    <Dialog open={turnPickerOpen} onOpenChange={setTurnPickerOpen}>
      <DialogContent className="flex! max-h-[95dvh] max-w-[min(96vw,560px)]! flex-col gap-3 overflow-hidden p-5!">
        <DialogHeader><DialogTitle>Выбор TURN подсетей</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Если все подсети выключены — используются адреса из ответа VK.</p>
        <div className="min-h-0 space-y-2 overflow-y-auto">
          {csqttTurnPresets.map(subnet => {
            const eligible = turnDraftLimit === '256' || subnet.ips.length >= Number(turnDraftLimit)
            const selected = eligible && turnDraftSubnet === subnet.id
            const ping = turnPings.find(p => p.id === subnet.id)
            const ranked = turnPings.filter(p => p.minMs !== null && (turnDraftLimit === '256' || p.total >= Number(turnDraftLimit))).sort((a, b) => a.minMs! - b.minMs!)
            const rank = ranked.findIndex(p => p.id === subnet.id)
            const color = rank < 0 ? 'text-red-400' : rank < Math.ceil(ranked.length / 3) ? 'text-green-400' : rank < Math.ceil(2 * ranked.length / 3) ? 'text-amber-400' : 'text-red-400'
            return <button type="button" role="switch" aria-checked={selected} aria-label={subnet.title} disabled={!eligible} key={subnet.id} onClick={() => setTurnDraftSubnet(selected ? '' : subnet.id)} className={cn('flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left disabled:opacity-40', selected ? 'bg-primary/15' : 'bg-input-background')}>
              <span className="min-w-0 flex-1"><span className="block text-base font-medium">{subnet.title}</span><span className="text-sm text-muted-foreground">{subnet.ips.length} IP в пуле</span></span>
              {eligible && (pingingTurn ? <IconLoader2 className="size-4 animate-spin text-primary" /> : ping && <span className={cn('text-sm tabular-nums', color)} title="Минимальная задержка UDP от роутера">{ping.minMs === null ? 'Нет ответа' : Math.round(ping.minMs) + ' мс'}</span>)}
              <span aria-hidden="true" className={cn('flex h-6 w-10 shrink-0 items-center rounded-full p-0.5', selected ? 'bg-primary' : 'bg-muted')}><span className={cn('size-5 rounded-full bg-white transition-transform', selected && 'translate-x-4')} /></span>
            </button>
          })}
        </div>
        <label className="flex items-center justify-between gap-3 rounded-xl bg-input-background px-4 py-3 text-sm font-medium">Количество используемых IP
          <select aria-label="Количество используемых IP" className="h-9 rounded-full border border-border bg-card px-3 text-sm" value={turnDraftLimit} onChange={event => { const limit = event.target.value; setTurnDraftLimit(limit); if (limit !== '256' && !csqttTurnPresets.some(p => p.id === turnDraftSubnet && p.ips.length >= Number(limit))) setTurnDraftSubnet(csqttTurnPresets.find(p => p.ips.length >= Number(limit))?.id ?? '') }}>
            <option value="256">ВСЕ</option>{['1','2','4','9'].map(n => <option key={n} value={n}>{n}</option>)}{!['256','1','2','4','9'].includes(turnDraftLimit) && <option value={turnDraftLimit}>{turnDraftLimit}</option>}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3"><Button variant="outline" className="h-11 rounded-full" disabled={pingingTurn} onClick={pingTurnServers}>{pingingTurn ? 'Пинг…' : 'Проверить пинг'}</Button><Button className="h-11 rounded-full" onClick={() => { setCsqttTurnSubnet(turnDraftSubnet); setCsqttTurnIpLimit(turnDraftLimit); setTurnPickerOpen(false) }}>Готово</Button></div>
      </DialogContent>
    </Dialog>

    <Dialog open={vkAuthOpen} onOpenChange={open => { setVkAuthOpen(open); if (!open) { setVkRedirect(''); setVkAuthError('') } }}>
      <DialogContent className="max-w-[min(94vw,580px)]!">
        <DialogHeader className="shrink-0"><DialogTitle>Получить токен VK</DialogTitle></DialogHeader>
        <ol className="text-muted-foreground list-decimal space-y-2 pl-5 text-sm">
          <li>Откройте вход VK и подтвердите разрешения приложения.</li>
          <li>Когда появится пустая страница blank.html, скопируйте её полный адрес из адресной строки.</li>
          <li>Вставьте ссылку ниже. Панель извлечёт access_token; сохраните настройки CSQTT.</li>
        </ol>
        <a href={VK_AUTH_URL} target="_blank" rel="noopener noreferrer" className="bg-primary text-primary-foreground inline-flex h-9 items-center justify-center rounded-md px-4 text-sm font-medium">Открыть вход VK</a>
        <Input type="password" autoComplete="off" value={vkRedirect} onChange={event => { setVkRedirect(event.target.value); setVkAuthError('') }} placeholder="https://oauth.vk.ru/blank.html#access_token=…" aria-label="Итоговая ссылка VK" />
        <p className="text-muted-foreground text-xs">Пароль вводится на сайте VK. Итоговая ссылка содержит секретный токен: не отправляйте её другим людям. Получение токена не запускает CSQTT.</p>
        {vkAuthError && <p role="alert" className="text-sm text-red-400">{vkAuthError}</p>}
        <Button disabled={!vkRedirect.trim()} onClick={() => {
          try {
            const result = tokenFromVkRedirect(vkRedirect)
            setCsqttVkToken(result.token); setVkRedirect(''); setVkAuthError(''); setVkAuthOpen(false)
            showToast(result.expiresIn ? 'Токен получен с ограниченным сроком действия. Сохраните настройки CSQTT.' : 'Токен получен. Сохраните настройки CSQTT.')
          } catch (error) { setVkAuthError(error instanceof Error ? error.message : 'Не удалось извлечь токен') }
        }}>Использовать токен</Button>
      </DialogContent>
    </Dialog>
    <AlertDialog open={Boolean(addonConfirmation)} onOpenChange={open => { if (!open && !controlPending) setAddonConfirmation(null) }}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{addonConfirmation?.action === 'remove' ? 'Удалить' : 'Установить'} {addonConfirmation?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {addonConfirmation?.action === 'remove'
              ? 'Клиент будет удалён, настройки сохранятся. Перед удалением проверим пакет для повторной установки. Для восстановления потребуется доступ к GitHub. Сначала переключите маршруты, использующие этот компонент.'
              : 'Скачаем клиент из GitHub и используем сохранённые настройки.'}
            {' При изменении конфигурации Xray VPN-соединения кратковременно прервутся.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" disabled={controlPending} onClick={() => setAddonConfirmation(null)}>Отмена</Button>
          <Button variant={addonConfirmation?.action === 'remove' ? 'destructive' : 'default'} disabled={controlPending} onClick={() => void submitAddon()}>{controlPending ? 'Выполняется…' : addonConfirmation?.action === 'remove' ? 'Удалить' : 'Установить'}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  )
}

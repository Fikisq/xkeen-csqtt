import { AnimatePresence, motion } from 'framer-motion'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { LoginForm } from './components/auth/Login'
import type { CodeMirrorRef } from './components/configuration/CodeMirror'
import { ConfigPanel } from './components/configuration/ConfigPanel'
import { StatusBar } from './components/status/StatusBar'
import { Toast } from './components/ui/toast'
import { apiCall, capitalize, clashFetch } from './lib/api'
import { LazyBoundary, lazyLoad, useLazyMount } from './lib/loader'
import { fetchClashProxies, getAppState, useAppActions, useModalContext, useSettings } from './lib/store'
import { applyTheme, THEME_MEDIA_QUERY } from './lib/theme'
import { linkProviderToVpn } from './lib/mihomoSubscription'
import { isAwgInput, importAwg, addAwgProxy } from './lib/amneziaWg'
import { type Config, type ThemeMode } from './lib/types'
import { parseClashApiCredentials } from './lib/utils'
import { parse as parseJsonc } from 'jsonc-parser'
import { defaultMihomoChoices, mihomoRouteTags, readMihomoDevices, readMihomoFullBypass, isMihomoFullRoute } from './lib/mihomoDeviceRouting'
import { readSelections, resolveSelections } from './lib/mihomoRoutingBackup'
import { transferXrayFullBypass } from './lib/fullBypassTransfer'
import { monitorCoreSwitch } from './lib/coreSwitchMonitor'

const CommentsWarningModal = lazyLoad(() => import('./components/modals/CommentsWarning'), 'CommentsWarningModal')
const CoreManageModal = lazyLoad(() => import('./components/modals/CoreManagement'), 'CoreManageModal')
const UpdateModal = lazyLoad(() => import('./components/modals/Update'), 'UpdateModal')
const ImportModal = lazyLoad(() => import('./components/modals/AddOutbound'), 'ImportModal')
const TemplateModal = lazyLoad(() => import('./components/modals/Templates'), 'TemplateModal')
const SettingsModal = lazyLoad(() => import('./components/modals/Settings'), 'SettingsModal')
const GeoScanModal = lazyLoad(() => import('./components/modals/GeoScan'), 'GeoScanModal')
const XraySubscriptionsModal = lazyLoad(() => import('./components/modals/XraySubscriptions'), 'XraySubscriptionsModal')
const MihomoSubscriptionsModal = lazyLoad(() => import('./components/modals/MihomoSubscriptions'), 'MihomoSubscriptionsModal')

function useThemeMode(theme: ThemeMode) {
  useEffect(() => {
    applyTheme(theme)
    if (theme !== 'auto') return

    const media = window.matchMedia(THEME_MEDIA_QUERY)
    const syncTheme = () => applyTheme('auto')

    media.addEventListener('change', syncTheme)
    return () => media.removeEventListener('change', syncTheme)
  }, [theme])
}

interface ModalManagerProps {
  onSwitchCore: (core: string) => void
  onRefreshStatus: () => void
  onInstalled: () => void
  onGenerate: (uri: string) => { content: string; type: string } | null
  onAddToConfig: (content: string, type: string, position: 'start' | 'end') => void
  onImportTemplate: (url: string) => Promise<void>
  openModal: (modal: string) => void
  onOpenSubscriptions: (core: string) => void
}

const ModalManager = memo(function ModalManager({
  onSwitchCore,
  onRefreshStatus,
  onInstalled,
  onGenerate,
  onAddToConfig,
  onImportTemplate,
  openModal,
  onOpenSubscriptions,
}: ModalManagerProps) {
  const { modals, dispatch } = useModalContext()

  const mountCommentsWarning = useLazyMount(modals.showCommentsWarningModal)
  const mountCoreManage = useLazyMount(modals.showCoreManageModal)
  const mountUpdate = useLazyMount(modals.showUpdateModal)
  const mountImport = useLazyMount(modals.showImportModal)
  const mountTemplate = useLazyMount(modals.showTemplateModal)
  const mountSettings = useLazyMount(modals.showSettingsModal)
  const mountGeoScan = useLazyMount(modals.showGeoScanModal)

  return (
    <>
      {mountCommentsWarning && (
        <LazyBoundary>
          <CommentsWarningModal />
        </LazyBoundary>
      )}
      {mountCoreManage && (
        <LazyBoundary>
          <CoreManageModal
            onSwitchCore={onSwitchCore}
            onOpenSubscriptions={onOpenSubscriptions}
            onRefreshStatus={onRefreshStatus}
            onOpenUpdate={(core: string) => {
              dispatch({ type: 'SET_UPDATE_MODAL_CORE', core })
              openModal('showUpdateModal')
            }}
          />
        </LazyBoundary>
      )}
      {mountUpdate && (
        <LazyBoundary>
          <UpdateModal onInstalled={onInstalled} />
        </LazyBoundary>
      )}
      {mountImport && (
        <LazyBoundary>
          <ImportModal onGenerate={onGenerate} onAddToConfig={onAddToConfig} />
        </LazyBoundary>
      )}
      {mountTemplate && (
        <LazyBoundary>
          <TemplateModal onImport={onImportTemplate} />
        </LazyBoundary>
      )}
      {mountSettings && (
        <LazyBoundary>
          <SettingsModal />
        </LazyBoundary>
      )}
      {mountGeoScan && (
        <LazyBoundary>
          <GeoScanModal />
        </LazyBoundary>
      )}
    </>
  )
})

function AppContent({ onLogout }: { onLogout: () => void }) {
  const { dispatch, showToast } = useAppActions()
  const [xraySubscriptionsOpen, setXraySubscriptionsOpen] = useState(false)
  const mountXraySubscriptions = useLazyMount(xraySubscriptionsOpen)
  const [mihomoSubscriptionsOpen, setMihomoSubscriptionsOpen] = useState(false)
  const mountMihomoSubscriptions = useLazyMount(mihomoSubscriptionsOpen)
  useEffect(() => {
    const open = () => setMihomoSubscriptionsOpen(true)
    window.addEventListener('mihomo:open-subscriptions', open)
    return () => window.removeEventListener('mihomo:open-subscriptions', open)
  }, [])
  const editorRef = useRef<CodeMirrorRef | null>(null)
  const coreSwitchInProgress = useRef(false)
  const configActionsRef = useRef<{ switchTab: (index: number) => void; getActiveIndex: () => number }>({
    switchTab: () => { },
    getActiveIndex: () => 0,
  })

  const checkStatus = useCallback(async () => {
    const data = await apiCall<any>('GET', 'control')
    if (!data.success) return null
    const currentCore = data.currentCore || 'xray'
    dispatch({
      type: 'SET_CORE_INFO',
      currentCore,
      coreVersions: getAppState().coreVersions,
      availableCores: data.cores || [],
    })
    dispatch({ type: 'SET_SERVICE_STATUS', status: data.running ? 'running' : 'stopped' })
    return currentCore
  }, [dispatch])

  const loadConfigs = useCallback(
    async (core?: string, skipProxies = false, silent = false): Promise<Config[]> => {
      if (!silent) dispatch({ type: 'SET_CONFIGS_LOADING', loading: true })
      try {
        const result = await apiCall<any>('GET', core ? `configs?core=${core}` : 'configs', undefined, {timeoutMs: 15000})
        if (result.success && result.configs) {
          const configs: Config[] = result.configs.map((c: any) => ({ ...c, savedContent: c.content, isDirty: false }))
          dispatch({ type: 'SET_CONFIGS', configs })
          const yamlConfig = configs.find((c: any) => c.file.endsWith('/config.yaml') || c.file === 'config.yaml')
          const { port, secret, unix } = yamlConfig
            ? parseClashApiCredentials(yamlConfig.content)
            : { port: null, secret: null, unix: null }
          dispatch({ type: 'SET_DASHBOARD_PORT', port, secret, unix } as any)
          const appState = getAppState()
          const activeCores = core ?? appState.currentCore
          if ((port || unix) && activeCores === 'mihomo' && !skipProxies && appState.serviceStatus === 'running') {
            fetchClashProxies(port ?? '', secret, false, unix)
          }
          return configs
        } else {
          if (!silent) dispatch({ type: 'SET_CONFIGS_LOADING', loading: false })
          showToast('Не удалось загрузить конфигурации', 'error')
        }
      } catch (e: any) {
        if (!silent) dispatch({ type: 'SET_CONFIGS_LOADING', loading: false })
        showToast(`${e.message}`, 'error')
      }
      return []
    },
    [dispatch, showToast]
  )

  const checkVersion = useCallback(
    async (showUpdateToast = false) => {
      try {
        const data = await apiCall<any>('GET', 'version')
        if (!data.success) return

        const ui = data['xkeen-ui']
        if (!ui) return

        let isOutdatedCore = false
        const coreVersions: Record<string, string> = {}
        for (const core of ['mihomo', 'xray']) {
          if (data[core]?.version) {
            coreVersions[core] = data[core].version
            if (data[core].outdated) isOutdatedCore = true
          }
        }

        dispatch({
          type: 'SET_VERSION',
          version: ui.version,
          isOutdatedUI: !!ui.outdated,
          isOutdatedCore,
        })

        if (Object.keys(coreVersions).length > 0) {
          const appState = getAppState()
          dispatch({
            type: 'SET_CORE_INFO',
            currentCore: appState.currentCore,
            coreVersions: { ...appState.coreVersions, ...coreVersions },
            availableCores: appState.availableCores,
          })
        }

        if (!showUpdateToast) return
        if (ui.show_toast) showToast({ title: 'Доступно обновление', body: 'Доступна новая версия XKeen UI', persistent: true, id: 'update-ui', ...(ui.link && { action: { url: ui.link } }) })

        for (const core of ['mihomo', 'xray']) {
          const entry = data[core]
          if (entry?.show_toast) {
            showToast({
              title: 'Доступно обновление',
              body: `Доступна новая версия ${capitalize(core)}`,
              persistent: true,
              id: `update-${core}`,
              ...(entry.link ? { action: { url: entry.link } } : {}),
            })
          }
        }
      } catch {
        /* ignore */
      }
    },
    [dispatch, showToast]
  )

  useEffect(() => {
    const loadSettings = async () => {
      const data = await apiCall<any>('GET', 'settings')
      if (data.success)
        dispatch({
          type: 'SET_SETTINGS',
          settings: {
            timezone: data.log.timezone,
            authEnabled: !!data.auth?.enabled,
          },
        })
    }

    const init = async () => {
      try {
        await loadSettings()
        const currentCore = await checkStatus()
        if (currentCore) loadConfigs(currentCore)
        checkVersion(true)
      } catch {
        showToast('Ошибка инициализации', 'error')
      }
    }

    init()
  }, [checkStatus, loadConfigs, dispatch, showToast, checkVersion])

  const switchCore = useCallback(
    async (core: string) => {
      if (coreSwitchInProgress.current) {
        showToast('Дождитесь завершения синхронизации ядра', 'error')
        return
      }
      const appState = getAppState()
      if (core === appState.currentCore) {
        showToast('Это ядро уже активно', 'error')
        return
      }
      if (appState.configs.some(config => config.isDirty)) {
        showToast('Сначала сохраните изменения в редакторе конфигурации', 'error')
        return
      }
      const old = appState.currentCore
      const switchApiCall = <T,>(method: string, endpoint: string, body?: unknown) => apiCall<T>(method, endpoint, body, {timeoutMs: endpoint === 'control' && method === 'POST' ? 300000 : method === 'GET' ? 15000 : 60000})
      const file = core === 'mihomo' ? '/opt/etc/mihomo/config.yaml' : '/opt/etc/xray/configs/00_config.json'
      let switched = false
      let originalTarget: string | null = null
      let transferredTarget: string | null = null
      let transferredDevices = 0
      let stopMonitoring = () => {}
      let monitorPublish: Promise<void> = Promise.resolve()
      coreSwitchInProgress.current = true
      dispatch({ type: 'SET_SERVICE_STATUS', status: 'pending', pendingText: 'Переключение...' })
      try {
        // Only explicitly requested whole-device bypasses cross the core boundary.
        const targetResponse = await switchApiCall<{success: boolean; configs: Array<{file: string; content: string}>}>('GET', `configs?core=${core}`)
        let content = targetResponse.configs?.find(item => item.file === file)?.content
        if (!targetResponse.success || !content) throw new Error('Не удалось прочитать настройки выбранного ядра')
        if (old === 'xray' && core === 'mihomo') {
          const source = await switchApiCall<{success: boolean; configs: Array<{file: string; content: string}>}>('GET', 'configs?core=xray')
          const xray = source.configs?.find(item => item.file === '/opt/etc/xray/configs/00_config.json')?.content
          if (!source.success || !xray) throw new Error('Не удалось прочитать полный обход Xray')
          const transfer = transferXrayFullBypass(xray, content)
          transferredDevices = transfer.devices.length
          const bypassIps = readMihomoDevices(transfer.content).filter(profile => profile.choices['__disabled:VPN'] !== 'true' && profile.choices.VPN === 'DIRECT').map(profile => profile.ip)
          const preflight = await switchApiCall<{success: boolean; error?: string}>('POST', 'mihomo/device-direct', {ips: bypassIps, validate_only: true})
          if (!preflight.success) throw new Error(preflight.error || 'Не удалось проверить устройства полного обхода')
          if (transfer.content !== content) {
            const fresh = await switchApiCall<{configs: Array<{file: string; content: string}>}>('GET', 'configs?core=mihomo')
            if (fresh.configs?.find(item => item.file === file)?.content !== content) throw new Error('Настройки Mihomo изменились. Повторите переключение')
            originalTarget = content
            const saved = await switchApiCall<{success: boolean; error?: string}>('PUT', 'configs?core=mihomo&validate=mihomo', {file, content: transfer.content, previous_content: content})
            if (!saved.success) throw new Error(saved.error || 'Mihomo не принял полный обход')
            transferredTarget = transfer.content
            content = transfer.content
          }
        }
        dispatch({ type: 'SET_SERVICE_STATUS', status: 'pending', pendingText: 'Переключение...' })
        stopMonitoring = monitorCoreSwitch(core,
          () => apiCall('GET', 'control', undefined, {timeoutMs: 3000}),
          data => {
            monitorPublish = (async () => {
              dispatch({ type: 'SET_CONFIGS_LOADING', loading: true })
              dispatch({ type: 'SET_CONFIGS', configs: [] })
              dispatch({ type: 'SET_DASHBOARD_PORT', port: null, secret: null, unix: null } as any)
              dispatch({ type: 'SET_CORE_INFO', currentCore: data.currentCore, coreVersions: getAppState().coreVersions, availableCores: data.cores })
              dispatch({ type: 'SET_SERVICE_STATUS', status: 'running' })
              await loadConfigs(data.currentCore)
            })()
            return monitorPublish
          })
        const result = await switchApiCall<{success: boolean; error?: string}>('POST', 'control', { action: 'switchCore', core })
        if (!result.success) throw new Error(result.error || 'Не удалось переключить ядро')
        switched = true
        if (core === 'mihomo') {
          const {port, secret, unix} = parseClashApiCredentials(content)
          if (!port && !unix) throw new Error('В Mihomo не настроен API для применения выбора подключений')
          const live = await clashFetch<{proxies: Record<string, {all?: string[]; now?: string}>}>(port ?? '', 'proxies', {secret, unix, timeoutMs: 5000})
          const defaults = defaultMihomoChoices(content)
          const aliases = Object.fromEntries(Object.entries(defaults).filter(([tag, group]) => tag === 'VPN' || group !== defaults.VPN))
          const {selections: selected, skipped} = resolveSelections(readSelections(content), live.proxies, aliases)
          for (const [group, node] of Object.entries(selected)) {
            await clashFetch(port ?? '', `proxies/${encodeURIComponent(group)}`, {method: 'PUT', secret, unix, body: {name: node}, retry: false, timeoutMs: 10000})
          }
          if (skipped.length) showToast(`Mihomo запущен. Недоступен прежний выбор групп: ${skipped.join(', ')}. Используется сохранённый выбор ядра`, 'error')
          const routes = mihomoRouteTags(content).filter(route => route !== 'VPN')
          const direct = (initial: string): boolean => {
            let name = initial
            const seen = new Set<string>()
            while (name && !seen.has(name)) {
              if (name === 'DIRECT' || /без\s*(?:vpn|впн)/i.test(name)) return true
              seen.add(name)
              name = selected[name] ?? live.proxies[name]?.now ?? ''
            }
            return false
          }
          const profiles = readMihomoDevices(content)
          const ips = profiles.filter(profile => profile.choices['__disabled:VPN'] !== 'true' && isMihomoFullRoute(profile.choices.VPN) && direct(profile.choices.VPN)).map(profile => profile.ip)
          const bypass = await switchApiCall<{success: boolean; error?: string}>('POST', 'mihomo/device-direct', {ips})
          if (!bypass.success) throw new Error(bypass.error || 'Не удалось перенести локальные исключения Mihomo')
          const selective = profiles.some(profile => !direct(profile.choices.VPN) || routes.some(route => !direct(profile.choices[route] === defaults[route] ? defaults[route] : profile.choices[route])))
          const global = await switchApiCall<{success: boolean; error?: string}>('POST', 'mihomo/global-direct', {enabled: readMihomoFullBypass(content) && direct(defaults.VPN) && !selective && routes.every(route => direct(defaults[route]))})
          if (!global.success) throw new Error(global.error || 'Не удалось применить общий режим Mihomo')
        } else {
          const bypass = await switchApiCall<{success: boolean; error?: string}>('POST', 'xray/sync-bypass')
          if (!bypass.success) throw new Error(bypass.error || 'Не удалось перенести локальные исключения Xray')
        }
        dispatch({ type: 'SHOW_MODAL', modal: 'showCoreManageModal', show: false })
        showToast(`Ядро изменено на ${capitalize(core)}.${transferredDevices ? ` Перенесён полный обход устройств: ${transferredDevices}` : ' Используются его сохранённые настройки'}`)
        const data = await switchApiCall<any>('GET', 'control')
        if (!data.success) throw new Error('Не удалось обновить состояние выбранного ядра')
        stopMonitoring()
        await monitorPublish
        if (data.success) {
          dispatch({ type: 'SET_CONFIGS_LOADING', loading: true })
          dispatch({ type: 'SET_CONFIGS', configs: [] })
          dispatch({ type: 'SET_DASHBOARD_PORT', port: null, secret: null, unix: null } as any)
          dispatch({ type: 'SET_CORE_INFO', currentCore: data.currentCore, coreVersions: getAppState().coreVersions, availableCores: data.cores })
          dispatch({ type: 'SET_SERVICE_STATUS', status: data.running ? 'running' : 'stopped' })
          await loadConfigs(data.currentCore)
        }
      } catch (error) {
        stopMonitoring()
        await monitorPublish
        if (switched) {
          const reverted = await switchApiCall<{success: boolean}>('POST', 'control', {action: 'switchCore', core: old}).catch(() => null)
          if (!reverted?.success) showToast('Не удалось вернуть прежнее ядро. Проверьте статус XKeen', 'error')
        }
        if (originalTarget && transferredTarget) {
          const fresh = await switchApiCall<{configs: Array<{file: string; content: string}>}>('GET', `configs?core=${core}`).catch(() => null)
          if (fresh?.configs?.find(item => item.file === file)?.content === transferredTarget) {
            const restored = await switchApiCall<{success: boolean}>('PUT', `configs?core=${core}&validate=${core}`, {file, content: originalTarget, previous_content: transferredTarget}).catch(() => null)
            if (!restored?.success) showToast('Не удалось восстановить конфигурацию выбранного ядра', 'error')
          }
        }
        showToast(error instanceof Error ? error.message : 'Не удалось переключить ядро', 'error')
        const data = await switchApiCall<any>('GET', 'control').catch(() => null)
        if (data?.success) {
          dispatch({type: 'SET_CORE_INFO', currentCore: data.currentCore, coreVersions: getAppState().coreVersions, availableCores: data.cores})
          dispatch({ type: 'SET_DASHBOARD_PORT', port: null, secret: null, unix: null } as any)
          await loadConfigs(data.currentCore)
        }
        dispatch({ type: 'SET_SERVICE_STATUS', status: data?.running ? 'running' : 'stopped' })
      } finally {
        stopMonitoring()
        coreSwitchInProgress.current = false
      }
    },
    [dispatch, showToast, loadConfigs]
  )

  const generateConfig = useCallback((uri: string) => {
    const currentCore = getAppState().currentCore
    if (isAwgInput(uri)) {
      if (currentCore !== 'mihomo') throw new Error('AWG 3.1 доступен только в Mihomo')
      const version = /v?(\d+)\.(\d+)\.(\d+)/.exec(getAppState().coreVersions.mihomo ?? '')
      if (version && (+version[1] < 1 || (+version[1] === 1 && (+version[2] < 19 || (+version[2] === 19 && +version[3] < 30))))) {
        throw new Error('Для AWG 3.1 обновите Mihomo до v1.19.30 или новее')
      }
      return importAwg(uri)
    }
    if (typeof (window as any).generateConfigForCore === 'function')
      return (window as any).generateConfigForCore(uri, currentCore, editorRef.current?.getValue() ?? '')
    throw new Error('Parser not loaded')
  }, [])

  const importTemplate = useCallback(
    async (url: string) => {
      const activeIndex = configActionsRef.current.getActiveIndex()
      const active = getAppState().configs[activeIndex]
      if (active?.isDirty && !confirm('Несохраненные изменения будут потеряны. Продолжить?')) throw new Error('Отменено')
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const content = await res.text()
      if (editorRef.current) {
        editorRef.current.setValue(content)
        dispatch({ type: 'UPDATE_CONFIG_DIRTY', index: activeIndex, isDirty: true, content })
      }
      showToast('Шаблон импортирован')
    },
    [dispatch, showToast]
  )

  const addToConfig = useCallback(
    (generated: string, type: string, position: 'start' | 'end') => {
      const appState = getAppState()
      const core = appState.currentCore
      let targetIndex = configActionsRef.current.getActiveIndex()

      if (core === 'mihomo') {
        targetIndex = appState.configs.findIndex((c) => c.file.endsWith('/config.yaml') || c.file === 'config.yaml')
        if (targetIndex === -1) {
          showToast('Файл config.yaml не найден', 'error')
          return
        }
      } else {
        try {
          try {
            const obj = parseJsonc(appState.configs[targetIndex].content)
            if (!Array.isArray(obj.outbounds)) throw new Error()
          } catch {
            targetIndex = appState.configs.findIndex((cfg) => {
              try {
                return Array.isArray(parseJsonc(cfg.content).outbounds)
              } catch {
                return false
              }
            })
            if (targetIndex === -1) {
              showToast('Массив outbounds не найден', 'error')
              return
            }
          }
        } catch (e: any) {
          showToast(`${e.message}`, 'error')
          return
        }
      }

      if (targetIndex !== configActionsRef.current.getActiveIndex()) configActionsRef.current.switchTab(targetIndex)

      setTimeout(() => {
        const editorWrapper = editorRef.current
        if (!editorWrapper) return
        let current = editorWrapper.getValue()
        if (core === 'mihomo' && type === 'awg-proxy') {
          try { editorWrapper.replaceAll(addAwgProxy(current, generated)) }
          catch (error) { showToast(error instanceof Error ? error.message : 'Ошибка добавления AWG', 'error') }
          return
        }
        const lineAtOffset = (text: string, offset: number) => text.slice(0, Math.min(offset, text.length)).split('\n').length
        const scrollToLine = (line: number) => setTimeout(() => editorWrapper.revealLine(Math.max(1, line)), 0)
        const insertAtOffset = (offset: number, text: string, scrollLine?: number) => {
          editorWrapper.replaceRange(offset, offset, text)
          if (core === 'mihomo' && type === 'proxy-provider') {
            const withVpn = linkProviderToVpn(editorWrapper.getValue(), generated)
            if (withVpn !== editorWrapper.getValue()) editorWrapper.replaceAll(withVpn)
          }
          scrollToLine(scrollLine ?? editorWrapper.offsetToLineColumn(offset).lineNumber)
        }

        if (core === 'mihomo') {
          const marker = type === 'proxy' ? 'proxies:' : 'proxy-providers:'
          const markerRegex = new RegExp(`^${marker}(.*)$`, 'm')
          const markerMatch = current.match(markerRegex)

          if (!markerMatch) {
            const eofStr = current.endsWith('\n') ? '' : '\n'
            const insertPos = current.length
            const targetLine = lineAtOffset(current, insertPos) + (eofStr ? 2 : 1)
            insertAtOffset(insertPos, `${eofStr}${marker}\n${generated}\n`, targetLine)
            return
          }

          const markerIdx = markerMatch.index!
          let markerLineEnd = current.indexOf('\n', markerIdx)
          if (markerLineEnd === -1) markerLineEnd = current.length
          else markerLineEnd += 1

          const lineContent = markerMatch[1].trim()
          if (lineContent === '[]' || lineContent === 'null') {
            const pre = current.slice(0, markerIdx)
            const post = current.slice(markerLineEnd)
            current = pre + marker + '\n' + post
            editorWrapper.replaceAll(current)
            markerLineEnd = markerIdx + marker.length + 1
          }

          if (position === 'start') {
            const line = lineAtOffset(current, markerLineEnd)
            insertAtOffset(markerLineEnd, generated + '\n', line)
          } else {
            const afterMarker = markerLineEnd
            const nextKeyMatch = current.slice(afterMarker).search(/^[a-zA-Z0-9_-]+:/m)
            const insertOffset = nextKeyMatch === -1 ? current.length : afterMarker + nextKeyMatch
            let textToInsert = generated + '\n'

            let targetLine = lineAtOffset(current, insertOffset)

            if (nextKeyMatch === -1 && !current.endsWith('\n')) {
              textToInsert = '\n' + textToInsert
              targetLine += 1
            }

            insertAtOffset(insertOffset, textToInsert, targetLine)
          }
        } else {
          try {
            const obj = parseJsonc(current)
            if (position === 'start') obj.outbounds.unshift(JSON.parse(generated))
            else obj.outbounds.push(JSON.parse(generated))
            editorWrapper.replaceAll(JSON.stringify(obj, null, 2))
            scrollToLine(position === 'start' ? 1 : editorWrapper.getLineCount())
          } catch (e: any) {
            showToast(`Ошибка парсинга: ${e.message}`, 'error')
          }
        }
      }, 150)
    },
    [showToast]
  )

  const logout = onLogout
  const onInstalled = useCallback(() => void checkVersion(), [checkVersion])
  const openModal = useCallback(
    (modal: string) => setTimeout(() => dispatch({ type: 'SHOW_MODAL', modal: modal as any, show: true }), 0),
    [dispatch]
  )

  return (
    <div className="bg-muted dark:bg-background flex min-h-dvh flex-col">
      <main className="flex flex-1 flex-col">
        <div className="flex min-w-0 w-full flex-1 flex-col gap-3 px-3 py-3">
          <StatusBar
            onOpenCoreManage={() => openModal('showCoreManageModal')}
            onOpenSettings={() => openModal('showSettingsModal')}
            onRefreshStatus={() => void checkStatus()}
            onOpenUpdate={(core: string) => {
              dispatch({ type: 'SET_UPDATE_MODAL_CORE', core })
              openModal('showUpdateModal')
            }}
            onLogout={logout}
          />
          <ConfigPanel
            editorRef={editorRef}
            configActionsRef={configActionsRef}
            onOpenTemplate={() => openModal('showTemplateModal')}
            onOpenGeoScan={() => openModal('showGeoScanModal')}
            onOpenBackups={() => openModal('showBackupsModal')}
            onRefreshConfigs={() => loadConfigs(undefined, false, true)}
          />
        </div>
      </main>
      <Toast />
      <ModalManager
        onSwitchCore={switchCore}
        onRefreshStatus={() => { void checkStatus() }}
        onInstalled={onInstalled}
        onGenerate={generateConfig}
        onAddToConfig={addToConfig}
        onImportTemplate={importTemplate}
        openModal={openModal}
        onOpenSubscriptions={(core) => core === 'mihomo' ? setMihomoSubscriptionsOpen(true) : setXraySubscriptionsOpen(true)}
      />
      {mountXraySubscriptions && <LazyBoundary><XraySubscriptionsModal open={xraySubscriptionsOpen} onOpenChange={setXraySubscriptionsOpen} onApplied={() => loadConfigs(undefined, false, true)} /></LazyBoundary>}
      {mountMihomoSubscriptions && <LazyBoundary><MihomoSubscriptionsModal open={mihomoSubscriptionsOpen} onOpenChange={setMihomoSubscriptionsOpen} onApplied={() => loadConfigs(undefined, false, true)} /></LazyBoundary>}
    </div>
  )
}

type AuthState = 'loading' | 'login' | 'setup' | 'authenticated'

export default function App() {
  const [authState, setAuthState] = useState<AuthState>('loading')
  const theme = useSettings((s) => s.theme)

  useThemeMode(theme)

  useEffect(() => {
    fetch('/api/auth/login')
      .then((r) => r.json())
      .then((data) => {
        if (!data.enabled || data.authenticated) setAuthState('authenticated')
        else if (!data.has_password) setAuthState('setup')
        else setAuthState('login')
      })
      .catch(() => setAuthState('login'))
  }, [])

  const handleLogout = useCallback(async () => {
    await fetch('/api/auth/logout', { method: 'POST' })
    setAuthState('login')
  }, [])

  if (authState === 'loading') return null

  return (
    <AnimatePresence mode="wait">
      {authState === 'login' || authState === 'setup' ? (
        <motion.div key="login" initial={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
          <LoginForm mode={authState} onAuth={() => setAuthState('authenticated')} />
          <Toast />
        </motion.div>
      ) : (
        <motion.div key="app" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
          <AppContent onLogout={handleLogout} />
        </motion.div>
      )}
    </AnimatePresence>
  )
}

import { replaceRemovedNode } from '@/lib/xraySubscriptionNodes'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { IconBolt } from '@tabler/icons-react'
import { apiCall } from '@/lib/api'
import { parse as parseJsonc } from 'jsonc-parser'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { DeviceSidebar } from '@/components/configuration/DeviceSidebar'
import { ProtocolName, latencyTone } from '@/components/configuration/ProtocolName'
import { cn } from '@/lib/utils'
import { groupRuRows, isRuGroup, reorderRuGroups, ruBranchResources, sameRuGroup } from '@/lib/xrayRuGroup'
import { routeLabel } from '@/components/configuration/RouteIcon'
import { RoutingTable, type RoutingRule as TableRule } from './RoutingTable'
import { outboundTitle, outboundTransport } from './Selectors'
import { useOutboundLatency } from './useOutboundLatency'
import { XrayDeviceRoutingTable } from './XrayDeviceRoutingTable'
import { ConnectionDiagnostics } from '@/components/modals/ConnectionDiagnostics'
import { ConnectionPicker } from '@/components/modals/ConnectionPicker'
import { updateSelectedOutbounds } from '@/lib/xrayBulkRouting'
import { addCustomIpRoute, addCustomRoute, baseRuleTag, isFullBypass, readDeviceIps, removeCustomRoute, renameCustomRoute, routeTags, updateDeviceRules, updateGlobalRules, validDeviceIp, type RoutingRule as XrayRule } from '@/lib/xrayDeviceRouting'

const DISABLED_SOURCE = '192.0.2.255'
function ProtocolDetails({ outbound }: { outbound: { tag: string; protocol: string; streamSettings?: { network?: string; security?: string } } }) {
  if (outbound.tag === 'wdtt-plus') return <span className="text-muted-foreground text-[13px]">socks5 · tcp/udp</span>
  if (!['vless', 'vmess', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'shadowsocks'].includes(outbound.protocol)) {
    return <span className="text-muted-foreground text-[13px]">{outbound.tag === 'direct' ? 'Напрямую; правила ресурсов действуют' : outboundTransport(outbound)}</span>
  }
  const quic = ['hysteria', 'hysteria2', 'tuic'].includes(outbound.protocol)
  const protocol = outbound.protocol === 'hysteria' ? 'hysteria2' : outbound.protocol
  const network = quic ? 'quic' : outbound.streamSettings?.network === 'raw' ? 'tcp' : outbound.streamSettings?.network ?? 'tcp'
  const security = quic ? 'tls' : outbound.streamSettings?.security ?? 'none'
  return <span className="text-muted-foreground text-[13px]">{[protocol, network, security].map(value => value.toLowerCase()).join(' · ')}</span>
}
const PROTOCOL_ORDER_KEY = 'xkeen-xray-protocol-card-order'
const managed = (rule: XrayRule, tags: string[]) => tags.includes(baseRuleTag(rule))
const disabled = (rule: XrayRule) => Array.isArray(rule.sourceIP) && rule.sourceIP.length === 1 && rule.sourceIP[0] === DISABLED_SOURCE

function placeBypassFirst(changed: XrayRule[]): XrayRule[] {
  const index = changed.findIndex(rule => baseRuleTag(rule) === 'VPN')
  const services = routeTags(changed).filter(name => name !== 'VPN')
  const first = changed.findIndex(rule => services.includes(baseRuleTag(rule)))
  if (index < 0 || first < 0 || index < first) return changed
  const moved = [...changed]
  const [vpnRule] = moved.splice(index, 1)
  moved.splice(first, 0, vpnRule)
  return moved
}

function destination(rule: XrayRule): string {
  if (baseRuleTag(rule) === 'VPN' && isFullBypass(rule)) return '@bypass'
  return rule.balancerTag ? `@balancer:${rule.balancerTag}` : rule.outboundTag ?? ''
}

function toTable(rule: XrayRule): TableRule {
  return {
    id: baseRuleTag(rule), enabled: !disabled(rule), description: isRuGroup(rule) ? 'RU · RoscomVPN' : routeLabel(baseRuleTag(rule)),
    network: (rule.network ?? '') as TableRule['network'],
    inboundTag: Array.isArray(rule.inboundTag) ? rule.inboundTag as string[] : [],
    outboundTag: destination(rule), domain: rule.domain ?? [], ip: rule.ip ?? [],
    port: typeof rule.port === 'string' ? rule.port : '', sourcePort: '',
    sourceIP: rule.sourceIP ?? [],
  }
}

type Props = {
  content: string
  onChange: (change: (rules: XrayRule[]) => XrayRule[]) => Promise<boolean>
  onDeviceChange: (ip: string, change: (rules: XrayRule[]) => XrayRule[]) => Promise<boolean>
  onError: (message: string) => void
  utilities?: ReactNode
}

export function XrayGlobalRoutingTable({ content, onChange, onDeviceChange, onError, utilities }: Props) {
  const [deviceIp, setDeviceIp] = useState(() => {
    try { const ip = localStorage.getItem('xkeen-selected-device') ?? ''; return validDeviceIp(ip) ? ip : '' } catch { return '' }
  })
  const [pendingIps, setPendingIps] = useState<string[]>(() => {
    try { const saved = JSON.parse(localStorage.getItem('xkeen-pending-devices') ?? '[]'); return Array.isArray(saved) ? saved.filter(ip => typeof ip === 'string' && validDeviceIp(ip)).slice(0, 64) : [] } catch { return [] }
  })
  const [newIp, setNewIp] = useState('')
  const [addIpOpen, setAddIpOpen] = useState(false)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [autoSwitchInfo, setAutoSwitchInfo] = useState<{ enabled: boolean; target: string; fallbackActive: boolean } | null>(null)
  useEffect(() => {
    let live = true
    const load = () => {
      void apiCall<{ success?: boolean; settings?: { enabled?: boolean; target?: string }; fallbackActive?: boolean }>('GET', 'autoswitch', undefined, { timeoutMs: 5000 })
        .then((res) => {
          if (live && res?.success && res.settings) {
            setAutoSwitchInfo({
              enabled: Boolean(res.settings.enabled),
              target: res.settings.target === 'wdtt-plus' ? 'WDTT Plus' : 'CSQTT',
              fallbackActive: Boolean(res.fallbackActive),
            })
          }
        })
        .catch(() => {})
    }
    load()
    const timer = setInterval(load, 15000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])
  const [selection, setSelection] = useState<{ scope: string; ids: string[] }>({ scope: '', ids: [] })
  const [bulkApplying, setBulkApplying] = useState(false)
  const bulkLock = useRef(false)
  const gridRef = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(() => window.innerWidth >= 1536 ? 7 : window.innerWidth >= 1024 ? 6 : window.innerWidth >= 640 ? 3 : 2)
  const [pinned, setPinned] = useState<string[] | null>(() => {
    try { const value = JSON.parse(localStorage.getItem('xkeen-visible-connections') || 'null'); return Array.isArray(value) ? value.filter(tag => typeof tag === 'string') : null } catch { return null }
  })
  useEffect(() => {
    const grid = gridRef.current; if (!grid) return
    const update = () => setColumns(Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length))
    update(); const observer = new ResizeObserver(update); observer.observe(grid)
    return () => observer.disconnect()
  }, [])
  useEffect(() => { try { localStorage.setItem('xkeen-visible-connections', JSON.stringify(pinned)) } catch { /* Browser storage unavailable. */ } }, [pinned])
  const [testingAll, setTestingAll] = useState(false)
  const automaticPingStarted = useRef(false)
  const [draggedProtocol, setDraggedProtocol] = useState<string | null>(null)
  const [dragOverProtocol, setDragOverProtocol] = useState<string | null>(null)
  const [protocolOrder, setProtocolOrder] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(PROTOCOL_ORDER_KEY) ?? '[]')
      return Array.isArray(saved) ? saved.filter((tag): tag is string => typeof tag === 'string') : []
    } catch { return [] }
  })
  const { latencies, pingPending, ping } = useOutboundLatency()
  const parsed = useMemo(() => parseJsonc(content), [content])
  const rules: XrayRule[] = Array.isArray(parsed?.routing?.rules) ? parsed.routing.rules : []
  const tags = routeTags(rules)
  const devices = readDeviceIps(rules)
  const deviceTabs = [...new Set([...devices, ...pendingIps])]
  useEffect(() => { try { localStorage.setItem('xkeen-selected-device', deviceIp) } catch { /* Browser storage unavailable. */ } }, [deviceIp])
  useEffect(() => { try { localStorage.setItem('xkeen-pending-devices', JSON.stringify(pendingIps)) } catch { /* Browser storage unavailable. */ } }, [pendingIps])
  const addDeviceTab = () => {
    const ip = newIp.trim()
    if (!validDeviceIp(ip) || deviceTabs.includes(ip)) return
    setPendingIps(current => [...current.filter(item => !devices.includes(item)), ip].slice(-64))
    setSelection({ scope: ip, ids: [] }); setDeviceIp(ip); setAddIpOpen(false); setNewIp('')
  }
  const own = groupRuRows(rules.map((rule, index) => ({ rule, index })).filter(({ rule }) => managed(rule, tags)))
  const vpn = own.find(({ rule }) => baseRuleTag(rule) === 'VPN')
  const fullBypass = isFullBypass(vpn?.rule)
  const deviceVpn = deviceIp ? rules.find(rule => baseRuleTag(rule) === `device:${deviceIp}:VPN`) : undefined
  const selectedVpn = deviceIp ? deviceVpn : vpn?.rule
  const selectedRuleIds = selection.scope === deviceIp && !isFullBypass(selectedVpn)
    ? selection.ids.filter(id => rules.some(rule => baseRuleTag(rule).replace(/^disabled:/, '') === id)) : []
  const selectRules = (ids: string[]) => setSelection({ scope: deviceIp, ids })
  const selectedDestinations = selectedRuleIds.map(id => rules.find(rule => baseRuleTag(rule).replace(/^disabled:/, '') === id)).map(rule => rule ? destination(rule) : '')
  const activeProtocol = selectedRuleIds.length ? selectedDestinations.every(tag => tag === selectedDestinations[0]) ? selectedDestinations[0] : undefined : selectedVpn?.outboundTag
  const outbounds: Array<{ tag: string; protocol: string; label: string; removed?: boolean }> = Array.isArray(parsed?.outbounds)
    ? parsed.outbounds.filter((out: any) => typeof out?.tag === 'string' && (!out.tag.startsWith('proxy-') || rules.some(rule => rule.outboundTag === out.tag))).map((out: any) => ({ tag: out.tag, protocol: out.protocol ?? '', removed: out.xkeenSubscriptionRemoved === true, label: out.tag === 'direct' ? 'direct' : out.tag === 'block' ? 'blocked' : outboundTitle(out) })) : []
  const replaceOutbound = async (id: string, from: string, to: string, all: boolean): Promise<boolean> => {
    if (!outbounds.some(out => out.tag === from && out.removed) || !outbounds.some(out => out.tag === to && !out.removed)) return false
    try { return await onChange(current => replaceRemovedNode(current, id, from, to, all)) }
    catch (error) { onError(error instanceof Error ? error.message : 'Не удалось заменить подключение'); return false }
  }
  const balancers: string[] = Array.isArray(parsed?.routing?.balancers)
    ? parsed.routing.balancers.map((item: any) => item?.tag).filter((tag: unknown): tag is string => typeof tag === 'string') : []
  const destinations = [...outbounds, ...balancers.filter(tag => tag !== 'auto-vless').map(tag => ({ tag: `@balancer:${tag}`, protocol: 'balancer', label: `Автовыбор: ${tag}` })), { tag: '@bypass', protocol: 'freedom', label: '🔓 Полный обход без VPN' }]
  const protocolCards = outbounds.filter(out => !out.removed && ['vless', 'hysteria', 'hysteria2', 'tuic', 'freedom', 'socks'].includes(out.protocol.toLowerCase()) && out.tag !== 'block' && !out.tag.startsWith('proxy-'))
    .sort((a, b) => {
      const rank = (tag: string) => tag === 'direct' ? 0 : tag === 'csqtt' ? 2 : tag === 'wdtt-plus' ? 3 : tag === 'nfqws-direct' ? 4 : 1
      return rank(a.tag) - rank(b.tag)
    })
  const orderedCards = protocolOrder.length
    ? [...protocolOrder.map(tag => protocolCards.find(out => out.tag === tag)).filter((out): out is typeof protocolCards[number] => !!out), ...protocolCards.filter(out => !protocolOrder.includes(out.tag))]
    : protocolCards
  const cardLimit = columns * 3
  const chosenCards = pinned === null ? orderedCards : orderedCards.filter(out => pinned.includes(out.tag))
  const activeCard = orderedCards.find(out => out.tag === selectedVpn?.outboundTag)
  const visibleCards = chosenCards.slice(0, cardLimit)
  if (activeCard && !visibleCards.some(out => out.tag === activeCard.tag)) { visibleCards.splice(Math.max(0, cardLimit - 1), 1, activeCard) }
  const toggleCard = (tag: string) => {
    const tags = visibleCards.map(out => out.tag)
    setPinned(tags.includes(tag) ? tags.filter(item => item !== tag) : [...tags, tag].slice(0, cardLimit))
  }

  function moveProtocol(source: string, target: string) {
    if (source === target) return
    const tags = orderedCards.map(out => out.tag)
    const from = tags.indexOf(source)
    const to = tags.indexOf(target)
    if (from < 0 || to < 0) return
    tags.splice(from, 1)
    tags.splice(to, 0, source)
    setProtocolOrder(tags)
    try { window.localStorage.setItem(PROTOCOL_ORDER_KEY, JSON.stringify(tags)) } catch { /* Browser storage may be unavailable. */ }
  }

  async function pingAll() {
    setTestingAll(true)
    try { for (const out of visibleCards) await ping(out.tag) }
    finally { setTestingAll(false) }
  }

  const pingTargetKey = visibleCards.map(out => out.tag).join('|')
  useEffect(() => {
    if (automaticPingStarted.current || !pingTargetKey) return
    automaticPingStarted.current = true
    void pingAll()
  }, [pingTargetKey])

  const run = (change: (rules: XrayRule[]) => XrayRule[]) => {
    void onChange(change).catch(error => onError(error instanceof Error ? error.message : 'Не удалось изменить правило'))
  }

  const applySelectedOutbound = async (tag: string): Promise<boolean> => {
    if (bulkLock.current || !selectedRuleIds.length) return false
    if (!destinations.some(out => out.tag === tag && tag !== '@bypass')) { onError('Выберите существующее исходящее подключение'); return false }
    bulkLock.current = true
    setBulkApplying(true)
    const snapshot = selection
    try {
      const change = (current: XrayRule[]) => updateSelectedOutbounds(current, selectedRuleIds, tag, deviceIp)
      const applied = deviceIp ? await onDeviceChange(deviceIp, change) : await onChange(change)
      if (applied) setSelection(current => current === snapshot ? { scope: deviceIp, ids: [] } : current)
      return applied
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Не удалось изменить исходящее выбранных правил')
      return false
    } finally { bulkLock.current = false; setBulkApplying(false) }
  }

  const chooseVpn = (tag: string) => {
    if (bulkLock.current) return
    if (tag !== '@bypass' && selectedRuleIds.length) { void applySelectedOutbound(tag); return }
    selectRules([])
    if (deviceIp) {
      void onDeviceChange(deviceIp, current => updateDeviceRules(current, deviceIp, 'VPN', tag)).catch(error => onError(error instanceof Error ? error.message : 'Не удалось изменить сервер устройства'))
      return
    }
    run(current => {
      if (tag === '@bypass') {
        const changed = updateGlobalRules(current, 'VPN', tag)
        return placeBypassFirst(changed)
      }
      const index = current.findIndex(rule => baseRuleTag(rule) === 'VPN')
      if (index < 0) throw new Error('Общее правило VPN не найдено')
      const target = tag.startsWith('@balancer:')
        ? { balancerTag: tag.slice(10) }
        : { outboundTag: tag }
      return current.map((rule, i) =>
        i === index
          ? {
              ...rule,
              ruleTag: tag === 'direct' ? 'VPN|split' : 'VPN',
              outboundTag: undefined,
              balancerTag: undefined,
              ...target,
            }
          : rule
      )
    })
  }

  const inScope = (rule: XrayRule, ip: string) => ip
    ? baseRuleTag(rule).replace(/^disabled:/, '').startsWith(`device:${ip}:`)
    : managed(rule, routeTags(rules))
  const selectedRules = rules.filter(rule => inScope(rule, deviceIp))
  const exportRules = () => {
    const data = JSON.stringify({ format: 'xkeen-routing-rules-v1', scope: deviceIp ? 'device' : 'global', deviceIp: deviceIp || undefined, rules: selectedRules }, null, 2)
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `xkeen-rules-${deviceIp || 'global'}-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const importRules = async (file: File) => {
    try {
      if (file.size > 1024 * 1024) throw new Error('Файл правил слишком большой')
      const data = JSON.parse(await file.text())
      if (data?.format !== 'xkeen-routing-rules-v1' || data.scope !== (deviceIp ? 'device' : 'global') || (deviceIp && data.deviceIp !== deviceIp) || !Array.isArray(data.rules) || !data.rules.length || data.rules.length > 100) throw new Error('Файл не соответствует выбранной таблице правил')
      const imported: XrayRule[] = data.rules
      const names = new Set<string>()
      const validTargets = new Set(outbounds.map(out => out.tag))
      for (const rule of imported) {
        if (!rule || rule.type !== 'field' || typeof rule.ruleTag !== 'string' || rule.ruleTag.length > 160) throw new Error('Некорректное правило в файле')
        const name = baseRuleTag(rule).replace(/^disabled:/, '')
        if (deviceIp ? !name.startsWith(`device:${deviceIp}:`) : !routeTags(imported).includes(name)) throw new Error('Правило другого устройства или неизвестной категории')
        if (names.has(name)) throw new Error('В файле повторяются категории правил')
        names.add(name)
        if (!(rule.outboundTag && validTargets.has(rule.outboundTag)) && !(rule.balancerTag && balancers.includes(rule.balancerTag))) throw new Error(`Исходящее для «${name}» отсутствует в конфигурации`)
        if (rule.sourceIP && (!Array.isArray(rule.sourceIP) || rule.sourceIP.length !== 1 || ![deviceIp, DISABLED_SOURCE].includes(rule.sourceIP[0]))) throw new Error('Некорректный IP источника в файле')
        if (deviceIp && !rule.sourceIP) throw new Error('В правиле устройства отсутствует IP источника')
        for (const field of ['domain', 'ip', 'inboundTag'] as const) {
          const values = rule[field]
          if (values !== undefined && (!Array.isArray(values) || values.length > 256 || values.some(value => typeof value !== 'string' || value.length > 512))) throw new Error(`Некорректное поле ${field}`)
        }
        if (rule.network && !['tcp', 'udp', 'tcp,udp'].includes(rule.network)) throw new Error('Некорректный тип сети')
      }
      if (!names.has(deviceIp ? `device:${deviceIp}:VPN` : 'VPN')) throw new Error('В файле отсутствует маршрут по умолчанию')
      if (!window.confirm(`Заменить ${deviceIp ? `правила ${deviceIp}` : 'общие правила'} из файла «${file.name}»?`)) return
      const replace = (current: XrayRule[]) => {
        const positions = current.map((rule, index) => inScope(rule, deviceIp) ? index : -1).filter(index => index >= 0)
        if (!positions.length) throw new Error('Текущая таблица правил не найдена')
        const first = positions[0]
        return [...current.slice(0, first), ...imported, ...current.slice(first).filter(rule => !inScope(rule, deviceIp))]
      }
      const applied = deviceIp ? await onDeviceChange(deviceIp, replace) : await onChange(replace)
      if (!applied) throw new Error('Не удалось применить импортированные правила')
    } catch (error) { onError(error instanceof Error ? error.message : 'Не удалось импортировать правила') }
  }

  const edit = (id: string, row: TableRule, isNew: boolean) => {
    const targetValid = row.outboundTag === '@bypass' ? !isNew && id === 'VPN' : row.outboundTag.startsWith('@balancer:') ? balancers.includes(row.outboundTag.slice(10)) : outbounds.some(out => out.tag === row.outboundTag)
    if (!targetValid) { onError('Выберите существующее исходящее подключение'); return }
    if (isNew && (!row.description.trim() || row.description.length > 40 || /[<>\r\n]/.test(row.description))) { onError('Укажите название правила: от 1 до 40 символов'); return }
    if (isNew && (!row.domain.length && !row.ip.length || !!row.domain.length && !!row.ip.length)) { onError('Для нового правила укажите домены или IP'); return }
    if (row.port && !/^\d{1,5}(?:-\d{1,5})?(?:,\d{1,5}(?:-\d{1,5})?)*$/.test(row.port)) { onError('Неверный формат порта'); return }
    run(current => {
      if (isNew) {
        const added = row.domain.length ? addCustomRoute(current, row.description, row.domain) : addCustomIpRoute(current, row.description, row.ip)
        const tag = `custom:${encodeURIComponent(row.description.trim())}`
        return applyRow(added, tag, row)
      }
      const original = current.find(rule => baseRuleTag(rule) === id)
      if (!original || !managed(original, routeTags(current))) throw new Error('Правило изменилось. Обновите страницу')
      const tag = baseRuleTag(original)
      let changed = current
      if (tag.startsWith('custom:') && row.description.trim() !== routeLabel(tag)) {
        changed = renameCustomRoute(changed, tag, row.description)
        const nextTag = `custom:${encodeURIComponent(row.description.trim())}`
        changed = changed.map(rule => {
          const name = baseRuleTag(rule)
          return name.startsWith('disabled:device:') && name.endsWith(`:${tag}`)
            ? { ...rule, ruleTag: rule.ruleTag!.replace(`:${tag}`, `:${nextTag}`) } : rule
        })
      }
      const finalTag = tag.startsWith('custom:') ? `custom:${encodeURIComponent(row.description.trim())}` : tag
      return applyRow(changed, finalTag, row)
    })
  }

  function applyRow(current: XrayRule[], tag: string, row: TableRule): XrayRule[] {
    const original = current.find(rule => baseRuleTag(rule) === tag)
    if (!original) throw new Error('Правило не найдено')
    const groupTags = isRuGroup(original) ? ['RU', 'RU_IP'] : [tag]
    if (isRuGroup(original) && (!row.domain.length || !row.ip.length)) throw new Error('Для RU укажите категории доменов и IP')
    if (tag === 'VPN' && (row.domain.length !== (original.domain?.length ?? 0) || row.ip.length !== (original.ip?.length ?? 0))) throw new Error('Ресурсы маршрута по умолчанию менять нельзя')
    const withFields = current.map(rule => {
      const name = baseRuleTag(rule).replace(/^disabled:/, '')
      const sameResource = groupTags.some(groupTag => name === groupTag || name.startsWith('device:') && name.endsWith(`:${groupTag}`))
      if (!sameResource) return rule
      if (!groupTags.includes(name)) return { ...rule, ...ruBranchResources(rule, row.domain, row.ip) }
      return { ...rule, network: row.network || 'tcp,udp', inboundTag: row.inboundTag.length ? row.inboundTag : undefined,
        ...ruBranchResources(rule, row.domain, row.ip),
        port: row.port || undefined }
    })
    const currentDestination = destination(withFields.find(rule => baseRuleTag(rule) === tag)!)
    const selected = currentDestination === row.outboundTag ? withFields : groupTags.reduce((changed, groupTag) => updateGlobalRules(changed, groupTag, row.outboundTag), withFields)
    const ordered = tag === 'VPN' && row.outboundTag === '@bypass' ? placeBypassFirst(selected) : selected
    return ordered.map(rule => groupTags.includes(baseRuleTag(rule)) ? { ...rule, sourceIP: row.enabled ? undefined : [DISABLED_SOURCE] } : rule)
  }

  return <div className="space-y-5 p-3">
    <div className="grid gap-4 lg:grid-cols-[210px_minmax(0,1fr)]">
    <div className="lg:sticky lg:top-3 lg:self-start">
      <DeviceSidebar devices={deviceTabs} selected={deviceIp} onSelect={ip => { setSelection({ scope: ip, ids: [] }); setDeviceIp(ip) }} onAdd={() => setAddIpOpen(true)} onDiagnostics={() => setDiagnosticsOpen(true)} onRemove={ip => {
        if (!window.confirm(`Удалить отдельные правила ${ip}?`)) return
        if (devices.includes(ip)) void onDeviceChange(ip, current => current.filter(rule => !baseRuleTag(rule).replace(/^disabled:/, '').startsWith(`device:${ip}:`)))
        setPendingIps(current => current.filter(item => item !== ip))
        if (deviceIp === ip) { setSelection({ scope: '', ids: [] }); setDeviceIp('') }
      }} />
    </div>
    <div className="protocol-container min-w-0 space-y-4">
    <ConnectionDiagnostics open={diagnosticsOpen} onOpenChange={setDiagnosticsOpen} devices={deviceTabs} selectedDevice={deviceIp} titles={Object.fromEntries(outbounds.map(out => [out.tag, out.label]))} />
    <ConnectionPicker open={pickerOpen} onOpenChange={setPickerOpen} connections={orderedCards.map(out => ({tag: out.tag, label: out.label, details: outboundTransport((parsed.outbounds as any[]).find(raw => raw.tag === out.tag))}))} shown={visibleCards.map(out => out.tag)} limit={cardLimit} activeTag={activeProtocol} onToggle={toggleCard} latencies={latencies} pingPending={pingPending} ping={ping} />
    <Dialog open={addIpOpen} onOpenChange={open => { setAddIpOpen(open); if (!open) setNewIp('') }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Добавить устройство</DialogTitle></DialogHeader>
        <Input value={newIp} onChange={event => setNewIp(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter') addDeviceTab()
        }} placeholder="192.168.0.20" aria-label="IP нового устройства" />
        <DialogFooter><Button disabled={!validDeviceIp(newIp) || deviceTabs.includes(newIp.trim())} onClick={addDeviceTab}>Добавить</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <section className="protocols">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-base font-semibold">Протоколы</h3>
          {autoSwitchInfo && (
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('xkeen-open-panel', { detail: 'autoswitch' }))}
              title="Открыть настройки автопереключения"
              className={cn(
                'inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
                !autoSwitchInfo.enabled
                  ? 'border-border/70 bg-input-background/60 text-muted-foreground hover:text-foreground'
                  : autoSwitchInfo.fallbackActive
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-400 hover:bg-amber-500/20'
                    : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/15',
              )}
            >
              <span className="size-1.5 shrink-0 rounded-full bg-current" />
              {!autoSwitchInfo.enabled ? (
                <span>Автопереключение: выкл</span>
              ) : autoSwitchInfo.fallbackActive ? (
                <span className="inline-flex items-center gap-1">
                  Автопереключение активно · <ProtocolName name={autoSwitchInfo.target} />
                </span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  Автопереключение → <ProtocolName name={autoSwitchInfo.target} /> · ожидание
                </span>
              )}
            </button>
          )}
        </div>
        {selectedRuleIds.length > 0 && <span className="text-primary text-sm">Для выбранных правил: {selectedRuleIds.length}</span>}
        <div className="ml-auto flex items-center gap-2"><Button size="sm" variant="outline" onClick={() => setPickerOpen(true)}>Все подключения ({orderedCards.length})</Button><Button size="sm" variant="outline" disabled={testingAll || pingPending !== null} onClick={() => void pingAll()}><IconBolt size={16} /> {testingAll ? 'Проверка…' : 'Пинг'}</Button></div>
      </div>
      <div ref={gridRef} className="protocol-grid mt-3">
        {visibleCards.map(out => (
          <div
            key={out.tag}
            draggable
            onDragStart={event => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', out.tag)
              setDraggedProtocol(out.tag)
            }}
            onDragOver={event => {
              if (draggedProtocol && draggedProtocol !== out.tag) {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                if (dragOverProtocol !== out.tag) setDragOverProtocol(out.tag)
              }
            }}
            onDragLeave={() => {
              if (dragOverProtocol === out.tag) setDragOverProtocol(null)
            }}
            onDrop={event => {
              event.preventDefault()
              const src = draggedProtocol || event.dataTransfer.getData('text/plain')
              if (src && src !== out.tag) moveProtocol(src, out.tag)
              setDraggedProtocol(null)
              setDragOverProtocol(null)
            }}
            onDragEnd={() => {
              setDraggedProtocol(null)
              setDragOverProtocol(null)
            }}
            title="Нажмите для выбора или перетащите, чтобы изменить порядок"
            className={cn(
              'relative cursor-grab select-none rounded-md border text-ui transition-all active:cursor-grabbing',
              draggedProtocol === out.tag && 'opacity-50',
              dragOverProtocol === out.tag && 'ring-2 ring-primary border-primary',
              activeProtocol === out.tag && !isFullBypass(selectedVpn)
                ? 'border-blue-400 bg-blue-500/20'
                : 'border-ring/40 hover:border-blue-400 hover:bg-blue-500/10',
            )}
          >
            <div
              role="button"
              tabIndex={bulkApplying ? -1 : 0}
              aria-disabled={bulkApplying}
              aria-pressed={activeProtocol === out.tag && !isFullBypass(selectedVpn)}
              onClick={() => { if (!bulkApplying) chooseVpn(out.tag) }}
              onKeyDown={(event) => {
                if (!bulkApplying && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault()
                  chooseVpn(out.tag)
                }
              }}
              className={cn('flex h-full min-w-0 w-full flex-col gap-1 px-3 py-1.5 text-left', bulkApplying && 'cursor-wait opacity-60')}
            >
              <span title={out.label} className="line-clamp-2 h-10 shrink-0 w-full min-w-0 break-words pr-16 font-medium leading-5"><ProtocolName name={out.label} tag={out.tag} /></span>
              <span className="line-clamp-1 shrink-0 w-full break-words leading-5"><ProtocolDetails outbound={(parsed.outbounds as any[]).find(raw => raw.tag === out.tag)} /></span>
            </div>
            <button
              type="button"
              draggable={false}
              onMouseDown={(e) => e.stopPropagation()}
              className={cn('absolute right-2 top-1.5 w-16 cursor-pointer rounded p-1 text-xs font-normal tabular-nums hover:bg-blue-500/20', latencyTone(latencies[out.tag]?.ms, latencies[out.tag]?.error))}
              disabled={testingAll || pingPending !== null}
              onClick={(e) => { e.stopPropagation(); void ping(out.tag) }}
              title={latencies[out.tag]?.error || 'Проверить соединение через узел'}
              aria-label={`Пинг ${out.label}`}
            >
              {pingPending === out.tag ? '…' : latencies[out.tag]?.ms !== undefined ? `${latencies[out.tag].ms} мс` : latencies[out.tag]?.error ? '✕' : <IconBolt size={17} />}
            </button>
          </div>
        ))}
      </div>
    </section>
    {deviceIp ? <XrayDeviceRoutingTable key={deviceIp} deviceIp={deviceIp} content={content} onReplaceOutbound={replaceOutbound} onChange={change => onDeviceChange(deviceIp, change)} onError={onError} utilities={utilities} onImportFile={importRules} onExportRules={exportRules} selectedRuleIds={selectedRuleIds} onSelectionChange={selectRules} onApplyOutbound={applySelectedOutbound} bulkApplying={bulkApplying} /> : <>
    {fullBypass && <p className="text-muted-foreground text-xs">Полный обход активен: все общие правила ниже сохранены, но временно недоступны.</p>}
    <RoutingTable
      rules={own.map(({ rule }) => toTable(rule))}
      showTitle={false}
      outbounds={destinations} inbounds={[]} onReplaceOutbound={replaceOutbound}
      disabled={fullBypass || bulkApplying} latencies={latencies} pingPending={pingPending} onPing={tag => void ping(tag)}
      selectedRuleIds={selectedRuleIds} onSelectionChange={selectRules} onApplyOutbound={applySelectedOutbound}
      toolbarAction={<><Button size="sm" disabled={bulkApplying} variant={fullBypass ? 'default' : 'outline'} aria-pressed={fullBypass} onClick={() => chooseVpn(fullBypass ? 'direct' : '@bypass')}>🔓 Полный обход без VPN: {fullBypass ? 'включён' : 'выключен'}</Button>{utilities}</>}
      onImportFile={importRules} onExportRules={exportRules}
      onAddRule={row => edit('', row, true)}
      onEditRule={(id, row) => edit(id, row, false)}
      onDeleteSelected={async ids => {
        if(bulkLock.current)return false;bulkLock.current=true;setBulkApplying(true)
        try{return await onChange(current=>ids.filter(id=>id!=='VPN').reduce((changed,id)=>{
          const selected=changed.find(rule=>baseRuleTag(rule)===id);if(!selected)return changed
          return (isRuGroup(selected)?['RU','RU_IP']:[id]).reduce((rules,tag)=>removeCustomRoute(rules,tag).filter(rule=>!baseRuleTag(rule).startsWith('disabled:device:')||!baseRuleTag(rule).endsWith(`:${tag}`)),changed)
        },current))}catch(error){onError(error instanceof Error?error.message:'Не удалось удалить правила');return false}finally{bulkLock.current=false;setBulkApplying(false)}
      }}
      onDeleteRule={id => run(current => {
        const selected = current.find(rule => baseRuleTag(rule) === id)
        if (!selected) throw new Error('Правило уже удалено')
        const tag = baseRuleTag(selected)
        const groupTags = isRuGroup(selected) ? ['RU', 'RU_IP'] : [tag]
        return groupTags.reduce((changed, groupTag) => removeCustomRoute(changed, groupTag).filter(rule => !baseRuleTag(rule).startsWith('disabled:device:') || !baseRuleTag(rule).endsWith(`:${groupTag}`)), current)
      })}
      onReorder={(from, to) => run(current => reorderRuGroups(current, rule => managed(rule, routeTags(current)), from, to))}
      onToggleEnabled={id => run(current => {
        const selected = current.find(rule => baseRuleTag(rule) === id)
        if (!selected) throw new Error('Правило уже удалено')
        return current.map(rule => baseRuleTag(rule) === id || sameRuGroup(rule, selected) ? { ...rule, sourceIP: disabled(rule) ? undefined : [DISABLED_SOURCE] } : rule)
      })}
      canDelete={row => row.id !== 'VPN'}
      canReorder={row => row.id !== 'VPN'}
      canToggle={row => row.id !== 'VPN'}
    />
    </>}
    </div></div>
  </div>
}

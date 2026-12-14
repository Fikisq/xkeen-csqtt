import type { SubscriptionNode } from './xraySubscriptionNodes'

export function subscriptionNotice(uri: string): boolean {
  let name = ''
  try { name = decodeURIComponent(uri.split('#')[1] ?? '').toLowerCase() } catch { /* invalid fragment */ }
  return /приложение не поддерживается|установите incy|unsupported application/.test(name)
}

export function jsonSubscriptionNodes(content: string): SubscriptionNode[] {
  const data = JSON.parse(content)
  const profiles = Array.isArray(data) ? data : [data]
  if (!profiles.length || profiles.length > 64) throw new Error('Нужно 1–64 профиля Xray')
  return profiles.map((profile, index) => {
    if (!profile || !Array.isArray(profile.outbounds)) throw new Error('В JSON-профиле нет outbounds Xray')
    const proxies = profile.outbounds.filter((n: any) => typeof n?.protocol === 'string' && !['freedom', 'blackhole', 'dns', 'loopback'].includes(n.protocol))
    if (proxies.length !== 1) throw new Error('JSON-профиль должен содержать одно подключение; профили с несколькими выходами требуют отдельной настройки')
    const node = structuredClone(proxies[0])
    if (node.proxySettings?.tag !== undefined || node.streamSettings?.sockopt?.dialerProxy !== undefined) throw new Error('Цепочка исходящих JSON-профиля пока не поддерживается; настройки не изменены')
    const endpoint = node.settings?.vnext?.[0] ?? node.settings?.servers?.[0] ?? node.settings
    if (typeof endpoint?.address !== 'string' || !endpoint.address || ['0.0.0.0', '::'].includes(endpoint.address) || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535) throw new Error('JSON-профиль содержит служебную заглушку вместо сервера')
    node.tag = `imported-${index + 1}`
    node.xkeenDisplayName = String(profile.remarks ?? profile.remark ?? endpoint.address).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 100)
    return node
  })
}

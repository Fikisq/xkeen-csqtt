export type SubscriptionNode = { tag: string; protocol: string; xkeenDisplayName?: string; xkeenSubscriptionRemoved?: boolean; [key: string]: any }

export function subscriptionOwns(tag: string, id: string): boolean {
  return id === 'legacy' ? /^sub-\d+$/.test(tag) : tag.startsWith(`sub-${id}-`)
}

function identity(node: SubscriptionNode): string {
  const settings = node.settings ?? {}
  const endpoint = settings.vnext?.[0] ?? settings.servers?.[0] ?? settings
  return JSON.stringify([node.protocol, endpoint.address ?? null, endpoint.port ?? null, endpoint.users?.[0]?.id ?? endpoint.id ?? null])
}

function references(value: unknown, tag: string): boolean {
  if (typeof value === 'string') return value === tag
  if (!value || typeof value !== 'object') return false
  return Object.values(value).some(item => references(item, tag))
}

export function mergeSubscriptionNodes(config: { outbounds?: SubscriptionNode[]; routing?: unknown }, id: string, incoming: SubscriptionNode[]): SubscriptionNode[] {
  const all = config.outbounds ?? []
  const old = all.filter(node => subscriptionOwns(node.tag, id))
  const used = new Set<SubscriptionNode>()
  const reserved = new Set(all.map(node => node.tag))
  const fresh = incoming.map(node => {
    const available = old.filter(before => !used.has(before))
    const exact = available.filter(before => identity(before) === identity(node))
    const named = available.filter(before => node.xkeenDisplayName && before.xkeenDisplayName === node.xkeenDisplayName && before.protocol === node.protocol)
    const found = exact.length === 1 ? exact[0] : named.length === 1 ? named[0] : undefined
    let tag: string
    if (found) { used.add(found); tag = found.tag }
    else {
      let index = 1
      const prefix = id === 'legacy' ? 'sub-' : `sub-${id}-`
      while (reserved.has(`${prefix}${String(index).padStart(2, '0')}`)) index++
      tag = `${prefix}${String(index).padStart(2, '0')}`
      reserved.add(tag)
    }
    const result = { ...node, tag }
    delete result.xkeenSubscriptionRemoved
    return result
  })
  const archived = old.filter(node => !used.has(node) && (references(config.routing, node.tag) || all.some(other => other !== node && references(other, node.tag))))
    .map(node => ({ ...node, xkeenSubscriptionRemoved: true }))
  return [...fresh, ...archived, ...all.filter(node => !subscriptionOwns(node.tag, id))]
}

export function replaceRemovedNode<T extends { ruleTag?: string; outboundTag?: string }>(rules: T[], id: string, from: string, to: string, all: boolean): T[] {
  return rules.map(rule => rule.outboundTag === from && (all || rule.ruleTag?.replace(/^disabled:/, '').split('|')[0] === id)
    ? { ...rule, outboundTag: to } : rule)
}

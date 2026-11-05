import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeSubscriptionNodes, replaceRemovedNode, type SubscriptionNode } from '../src/lib/xraySubscriptionNodes.ts'

const node = (tag: string, address: string): SubscriptionNode => ({ tag, protocol: 'vless', settings: { address, port: 443, id: 'user' }, xkeenDisplayName: address })

test('reordering and inserting nodes preserves selected connections and reserves retired tags', () => {
  const config = { outbounds: [node('sub-01', 'a'), node('sub-02', 'b'), node('sub-03', 'gone')], routing: { rules: [{ outboundTag: 'sub-03' }] } }
  const output = mergeSubscriptionNodes(config, 'legacy', [node('ignored', 'b'), node('ignored', 'a'), node('ignored', 'new')])
  assert.deepEqual(output.map(n => n.tag), ['sub-02', 'sub-01', 'sub-04', 'sub-03'])
  assert.equal(output[3].xkeenSubscriptionRemoved, true)
  assert.equal(config.routing.rules[0].outboundTag, 'sub-03')
})

test('unused removed nodes are collected and returning nodes recover their original tag', () => {
  const archived = { ...node('sub-01', 'a'), xkeenSubscriptionRemoved: true }
  assert.deepEqual(mergeSubscriptionNodes({ outbounds: [archived] }, 'legacy', []), [])
  const output = mergeSubscriptionNodes({ outbounds: [archived] }, 'legacy', [node('ignored', 'a')])
  assert.equal(output[0].tag, 'sub-01')
  assert.equal(output[0].xkeenSubscriptionRemoved, undefined)
})

test('a named connection can update its endpoint without changing its route tag', () => {
  const output = mergeSubscriptionNodes({ outbounds: [node('sub-01', 'a')] }, 'legacy', [{ ...node('ignored', 'b'), xkeenDisplayName: 'a' }])
  assert.equal(output[0].tag, 'sub-01')
  assert.equal(output[0].settings.address, 'b')
})

test('single replacement and all-device replacement preserve bypass and unrelated rules', () => {
  const rules = [
    { ruleTag: 'device:192.0.2.1:VPN|bypass', outboundTag: 'direct' },
    { ruleTag: 'disabled:device:192.0.2.1:Discord', outboundTag: 'sub-04' },
    { ruleTag: 'Discord|selector', outboundTag: 'sub-04' },
    { ruleTag: 'VPN', outboundTag: 'sub-01' },
  ]
  const one = replaceRemovedNode(rules, 'device:192.0.2.1:Discord', 'sub-04', 'csqtt', false)
  assert.equal(one[1].outboundTag, 'csqtt'); assert.equal(one[2].outboundTag, 'sub-04')
  const all = replaceRemovedNode(rules, 'Discord', 'sub-04', 'sub-02', true)
  assert.deepEqual(all.map(r => r.outboundTag), ['direct', 'sub-02', 'sub-02', 'sub-01'])
  assert.equal(all[1].ruleTag, rules[1].ruleTag)
})

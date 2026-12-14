import assert from 'node:assert/strict'
import test from 'node:test'
import { jsonSubscriptionNodes, subscriptionNotice } from '../src/lib/xraySubscriptionJson.ts'

const connection = { protocol: 'vless', tag: 'proxy', settings: { vnext: [{ address: 'example.org', port: 443, users: [{ id: 'test-user' }] }] }, streamSettings: { network: 'grpc', grpcSettings: { serviceName: 'service' }, security: 'tls', tlsSettings: { serverName: 'example.org' } } }
test('JSON profiles retain connection settings without importing Android listeners or routes', () => {
  const profile = { remarks: 'Server', outbounds: [connection, { tag: 'direct', protocol: 'freedom' }], inbounds: [{ port: 1080 }], routing: { rules: [{ outboundTag: 'block' }] } }
  const nodes = jsonSubscriptionNodes(JSON.stringify([profile, { ...profile, remarks: 'Second' }]))
  assert.equal(nodes.length, 2)
  assert.deepEqual(nodes[0].streamSettings, connection.streamSettings)
  assert.equal(nodes[0].xkeenDisplayName, 'Server')
  assert.equal(nodes[0].inbounds, undefined)
  assert.equal(nodes[0].routing, undefined)
})
test('rejects invalid, ambiguous and chained profiles instead of importing partial connections', () => {
  assert.throws(() => jsonSubscriptionNodes('[]'))
  assert.throws(() => jsonSubscriptionNodes(JSON.stringify({ outbounds: [connection, connection] })))
  assert.throws(() => jsonSubscriptionNodes(JSON.stringify({ outbounds: [{ ...connection, proxySettings: { tag: 'chain' } }] })))
  assert.throws(() => jsonSubscriptionNodes(JSON.stringify({ outbounds: [{ ...connection, settings: { address: '0.0.0.0', port: 0 } }] })))
})
test('recognizes the provider unsupported-client notices', () => {
  assert.equal(subscriptionNotice('vless://test@example.org#' + encodeURIComponent('⚠️ Приложение не поддерживается')), true)
  assert.equal(subscriptionNotice('vless://test@example.org#' + encodeURIComponent('📲 Установите Incy или Happ')), true)
  assert.equal(subscriptionNotice('vless://test@example.org#Normal'), false)
})

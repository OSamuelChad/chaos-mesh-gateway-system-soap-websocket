const test = require('node:test')
const assert = require('node:assert')
const { parseEnvelope, toClientMessage } = require('./consumer')

const sample = {
  eventId: 'e1', type: 'breaker.opened', timestamp: '2026-12-10T12:00:00Z', source: 'service-resilience', data: {},
}

test('parseEnvelope aceita o envelope do contrato', () => {
  assert.strictEqual(parseEnvelope(Buffer.from(JSON.stringify(sample))).eventId, 'e1')
})

test('parseEnvelope rejeita envelope sem eventId', () => {
  const { eventId, ...bad } = sample
  assert.throws(() => parseEnvelope(Buffer.from(JSON.stringify(bad))), /eventId/)
})

test('toClientMessage preserva eventId e tipo e define o nível', () => {
  const m = toClientMessage(sample)
  assert.strictEqual(m.type, 'event')
  assert.strictEqual(m.eventType, 'breaker.opened')
  assert.strictEqual(m.eventId, 'e1')
  assert.strictEqual(m.level, 'critical')
})

test('toClientMessage trata tipo desconhecido como info', () => {
  assert.strictEqual(toClientMessage({ ...sample, type: 'x.y' }).level, 'info')
})

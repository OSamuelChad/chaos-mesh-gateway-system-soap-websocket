import { describe, expect, it } from 'vitest'
import { realtimeUrl, toLogEntry } from './events.js'

const msg = {
  type: 'event',
  eventId: 'abc-123',
  eventType: 'breaker.opened',
  text: 'Circuit breaker ABERTO',
  timestamp: '2026-12-10T12:00:00Z',
}

describe('toLogEntry', () => {
  it('mantém tipo e eventId e escolhe o tom pelo tipo', () => {
    const entry = toLogEntry(msg)
    expect(entry).toMatchObject({ eventType: 'breaker.opened', eventId: 'abc-123', tone: 'error', message: 'Circuit breaker ABERTO' })
    expect(entry.time).toMatch(/\d{2}:\d{2}:\d{2}/)
  })

  it('usa tom info para tipo desconhecido', () => {
    expect(toLogEntry({ ...msg, eventType: 'x.y' }).tone).toBe('info')
  })
})

describe('realtimeUrl', () => {
  it('usa ws em http e wss em https', () => {
    expect(realtimeUrl({ protocol: 'http:', host: 'localhost:3000' })).toBe('ws://localhost:3000/realtime/ws')
    expect(realtimeUrl({ protocol: 'https:', host: 'app.test' })).toBe('wss://app.test/realtime/ws')
  })
})

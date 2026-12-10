// Eventos do broker (RabbitMQ) repassados pelo service-realtime via WebSocket.

const TONE_BY_TYPE = {
  'payment.approved': 'ok',
  'payment.failed': 'error',
  'chaos.injected': 'warn',
  'breaker.opened': 'error',
  'breaker.closed': 'ok',
}

/** Converte a mensagem { type: 'event', ... } do WebSocket em uma entrada do painel de atividade. */
export function toLogEntry(msg) {
  return {
    message: msg.text,
    tone: TONE_BY_TYPE[msg.eventType] ?? 'info',
    eventType: msg.eventType,
    eventId: msg.eventId,
    time: new Date(msg.timestamp ?? msg.ts).toLocaleTimeString('pt-BR'),
  }
}

/** URL do WebSocket na mesma origem (o Nginx ou o Vite encaminham /realtime ao service-realtime). */
export function realtimeUrl(loc = window.location) {
  const proto = loc.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${loc.host}/realtime/ws`
}

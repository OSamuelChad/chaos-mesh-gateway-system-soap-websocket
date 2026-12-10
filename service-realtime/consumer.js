// Assinante do service-realtime (MOM, Publicar-Assinar).
// Fila própria e durável (realtime.q) ligada à exchange chaos.events com o
// binding "#" (recebe todos os eventos). Cada evento é repassado aos
// dashboards conectados por WebSocket; ack manual só depois do repasse.
const amqp = require('amqplib')

const EXCHANGE = 'chaos.events'
const QUEUE = 'realtime.q'
const BINDING = '#'
const RETRY_MS = 3000

// Nível visual de cada tipo de evento no dashboard.
const LEVEL = {
  'payment.approved': 'info',
  'payment.failed': 'warn',
  'chaos.injected': 'warn',
  'breaker.opened': 'critical',
  'breaker.closed': 'info',
}

function describe(ev) {
  const d = ev.data || {}
  switch (ev.type) {
    case 'payment.approved': return `Pagamento aprovado ${d.paymentId ?? ''} (${d.amount ?? '?'} ${d.currency ?? ''})`.trim()
    case 'payment.failed': return `Pagamento negado ${d.paymentId ?? ''}: ${d.reason ?? 'sem motivo'}`.replace('  ', ' ')
    case 'chaos.injected': return `Caos injetado: ${d.mode} ${d.value}${d.unit ?? ''} em ${d.target}`
    case 'breaker.opened': return 'Circuit breaker ABERTO'
    case 'breaker.closed': return 'Circuit breaker FECHADO'
    default: return ev.type
  }
}

/** Valida o envelope { eventId, type, timestamp, source, data }. */
function parseEnvelope(buf) {
  const ev = JSON.parse(buf.toString('utf8'))
  for (const k of ['eventId', 'type', 'timestamp', 'source']) {
    if (typeof ev[k] !== 'string' || !ev[k]) throw new Error(`campo "${k}" ausente`)
  }
  return ev
}

/** Monta a mensagem enviada ao WebSocket (type "event"). */
function toClientMessage(ev) {
  return {
    type: 'event',
    eventId: ev.eventId,
    eventType: ev.type,
    source: ev.source,
    timestamp: ev.timestamp,
    level: LEVEL[ev.type] || 'info',
    text: describe(ev),
    data: ev.data || {},
    ts: Date.parse(ev.timestamp) || Date.now(),
  }
}

/**
 * Conecta e consome com reconexão automática.
 * onEvent(msg) devolve quantos clientes receberam.
 */
function startConsumer({ url, onEvent, log, onStatus = () => {} }) {
  let stopped = false
  let conn = null

  async function run() {
    while (!stopped) {
      try {
        conn = await amqp.connect(url)
        const closed = new Promise((resolve) => {
          conn.on('close', resolve)
          conn.on('error', (err) => log(`[REALTIME] erro na conexão: ${err.message}`))
        })
        const ch = await conn.createChannel()
        await ch.assertExchange(EXCHANGE, 'topic', { durable: true })
        await ch.assertQueue(QUEUE, { durable: true })
        await ch.bindQueue(QUEUE, EXCHANGE, BINDING)
        await ch.prefetch(1)
        await ch.consume(QUEUE, (msg) => {
          if (!msg) return
          let ev
          try { ev = parseEnvelope(msg.content) } catch (err) {
            log(`[REALTIME] mensagem inválida, descartada: ${err.message}`)
            return ch.nack(msg, false, false)
          }
          const delivered = onEvent(toClientMessage(ev))
          log(`[REALTIME] eventId=${ev.eventId} type=${ev.type} -> ${delivered} cliente(s)${msg.fields.redelivered ? ' (reentrega)' : ''}`)
          ch.ack(msg)
        }, { noAck: false })
        onStatus(true)
        log(`[REALTIME] aguardando eventos em ${QUEUE} (${BINDING})...`)
        await closed
        onStatus(false)
        log('[REALTIME] conexão com o broker perdida, reconectando...')
      } catch (err) {
        onStatus(false)
        log(`[REALTIME] broker indisponível: ${err.message} (nova tentativa em 3s)`)
      }
      if (!stopped) await new Promise((r) => setTimeout(r, RETRY_MS))
    }
  }
  run()

  return {
    async stop() {
      stopped = true
      try { await conn?.close() } catch { /* já fechada */ }
    },
  }
}

module.exports = { startConsumer, toClientMessage, parseEnvelope, describe, EXCHANGE, QUEUE, BINDING }

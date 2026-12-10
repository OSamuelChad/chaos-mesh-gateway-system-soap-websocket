// service-realtime: servidor WebSocket puro (lib "ws") + página HTML estática.
// - Clientes enviam mensagens JSON; o servidor faz broadcast para todos.
// - Um "watcher" consulta a topologia do API Gateway e transmite alertas quando a saúde muda.
const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { WebSocketServer, WebSocket } = require('ws')
const { startConsumer } = require('./consumer')

const PORT = Number(process.env.PORT || 8090)
const GATEWAY_URL = process.env.GATEWAY_URL || 'http://localhost:8080'
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin'
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'password'
const WATCH_INTERVAL_MS = Number(process.env.WATCH_INTERVAL_MS || 2000)
const BROADCAST_TOKEN = process.env.BROADCAST_TOKEN || '' // vazio = endpoint HTTP /broadcast desativado
const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672/'
const HISTORY_SIZE = 50 // últimos eventos reenviados a quem abre o dashboard depois
const HEARTBEAT_MS = 15000
const MAX_TEXT = 500
const MAX_NAME = 24
const INDEX_HTML = path.join(__dirname, 'public', 'index.html')

// DECISÃO 1 — armazenamento: Map<id, {ws, name, ip, connectedAt, isAlive}> em memória.
// Chave = id gerado no servidor; busca/remoção O(1) e fácil de iterar para o broadcast.
const clients = new Map()
const recentEvents = []
let brokerUp = false

const log = (msg) => console.log(`${new Date().toISOString()} [ws] ${msg}`)

// ---------- HTTP (página estática, health e broadcast administrativo) ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (req.method === 'GET' && url.pathname === '/') {
    return fs.readFile(INDEX_HTML, (err, data) => {
      if (err) { res.writeHead(500); return res.end('index.html não encontrado') }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(data)
    })
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ service: 'realtime', status: 'UP', clients: clients.size, broker: brokerUp ? 'connected' : 'disconnected' }))
  }
  // Mecanismo de envio de atualizações pelo servidor: POST /broadcast {"level":"warn","text":"..."}
  if (req.method === 'POST' && url.pathname === '/broadcast') {
    if (!BROADCAST_TOKEN) return json(res, 503, { error: 'defina BROADCAST_TOKEN para habilitar' })
    const given = Buffer.from(req.headers['x-broadcast-token'] || '')
    const expected = Buffer.from(BROADCAST_TOKEN)
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected))
      return json(res, 401, { error: 'token inválido' })
    try {
      const body = JSON.parse(await readBody(req, 2048))
      const sent = broadcast(alertMessage(body.level, String(body.text || ''), 'admin'))
      return json(res, 200, { delivered: sent })
    } catch {
      return json(res, 400, { error: 'JSON inválido' })
    }
  }
  json(res, 404, { error: 'não encontrado' })
})

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(obj))
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('grande demais')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

// ---------- WebSocket ----------
// DECISÃO 4 — formato: JSON com campo "type" (permite vários tipos de evento na mesma conexão).
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 })

wss.on('connection', (ws, req) => {
  // DECISÃO 2 — identificação: id aleatório gerado pelo servidor + apelido opcional (mensagem "hello").
  const id = crypto.randomBytes(4).toString('hex')
  const client = { ws, id, name: `visitante-${id.slice(0, 4)}`, ip: req.socket.remoteAddress, connectedAt: Date.now(), isAlive: true }
  clients.set(id, client)
  log(`CONEXÃO ABERTA id=${id} ip=${client.ip} (online: ${clients.size})`)

  send(ws, { type: 'welcome', id, name: client.name, online: presence(), ts: Date.now() })
  send(ws, { type: 'history', events: recentEvents, ts: Date.now() })
  broadcast({ type: 'system', text: `${client.name} entrou`, online: presence(), ts: Date.now() }, id)

  ws.on('pong', () => { client.isAlive = true })

  ws.on('message', (data, isBinary) => {
    if (isBinary) return send(ws, errorMessage('apenas texto JSON é aceito'))
    const raw = data.toString('utf8')
    log(`MENSAGEM RECEBIDA id=${id} (${raw.length} bytes): ${raw.slice(0, 120)}`)
    let msg
    try { msg = JSON.parse(raw) } catch { return send(ws, errorMessage('JSON inválido')) }
    handleClientMessage(client, msg)
  })

  // DECISÃO 3 — desconexão: 'close' remove do Map; 'error' só registra (o 'close' sempre vem depois);
  // heartbeat ping/pong derruba conexões "mortas" (queda de rede sem fechar o socket).
  ws.on('close', (code) => {
    clients.delete(id)
    log(`CONEXÃO ENCERRADA id=${id} code=${code} (online: ${clients.size})`)
    broadcast({ type: 'system', text: `${client.name} saiu`, online: presence(), ts: Date.now() })
  })
  ws.on('error', (err) => log(`ERRO id=${id}: ${err.message}`))
})

function handleClientMessage(client, msg) {
  switch (msg && msg.type) {
    case 'hello': {
      const name = cleanText(msg.name, MAX_NAME)
      if (!name) return send(client.ws, errorMessage('nome vazio'))
      const old = client.name
      client.name = name
      send(client.ws, { type: 'welcome', id: client.id, name, online: presence(), ts: Date.now() })
      broadcast({ type: 'system', text: `${old} agora é ${name}`, online: presence(), ts: Date.now() })
      break
    }
    case 'chat': {
      const text = cleanText(msg.text, MAX_TEXT)
      if (!text) return send(client.ws, errorMessage('mensagem vazia'))
      broadcast({ type: 'chat', from: client.name, fromId: client.id, text, ts: Date.now() })
      break
    }
    case 'alert': {
      const text = cleanText(msg.text, MAX_TEXT)
      if (!text) return send(client.ws, errorMessage('alerta vazio'))
      broadcast(alertMessage(msg.level, text, client.name))
      break
    }
    default:
      send(client.ws, errorMessage('tipo desconhecido (use hello, chat ou alert)'))
  }
}

const LEVELS = new Set(['info', 'warn', 'critical'])
const alertMessage = (level, text, source) => ({
  type: 'alert', level: LEVELS.has(level) ? level : 'info', text: cleanText(text, MAX_TEXT), source, ts: Date.now(),
})
const errorMessage = (text) => ({ type: 'error', text, ts: Date.now() })
const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '')
const presence = () => [...clients.values()].map((c) => ({ id: c.id, name: c.name }))

function send(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj))
}

/** Envia para todos os clientes abertos (exceto `exceptId`). Devolve quantos receberam. */
function broadcast(obj, exceptId) {
  const payload = JSON.stringify(obj)
  let n = 0
  for (const c of clients.values()) {
    if (c.id !== exceptId && c.ws.readyState === WebSocket.OPEN) { c.ws.send(payload); n++ }
  }
  log(`BROADCAST type=${obj.type} -> ${n} cliente(s)`)
  return n
}

// Heartbeat: quem não respondeu ao ping anterior é encerrado.
const heartbeat = setInterval(() => {
  for (const c of clients.values()) {
    if (!c.isAlive) { log(`SEM RESPOSTA id=${c.id}; encerrando`); c.ws.terminate(); continue }
    c.isAlive = false
    c.ws.ping()
  }
}, HEARTBEAT_MS)

// ---------- Watcher da malha (fonte de eventos reais) ----------
let token = ''
let lastNodes = null
let lastBreaker = null
let gatewayUp = null

async function gatewayFetch(pathname, opts = {}) {
  const res = await fetch(GATEWAY_URL + pathname, { ...opts, signal: AbortSignal.timeout(3000) })
  return res
}

async function login() {
  const res = await gatewayFetch('/api/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD }),
  })
  if (!res.ok) throw new Error(`login falhou (HTTP ${res.status})`)
  token = (await res.json()).access_token
}

async function watchOnce() {
  try {
    if (!token) await login()
    let res = await gatewayFetch('/api/v1/mesh/topology', { headers: { Authorization: `Bearer ${token}` } })
    if (res.status === 401) { token = ''; await login(); res = await gatewayFetch('/api/v1/mesh/topology', { headers: { Authorization: `Bearer ${token}` } }) }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const topo = await res.json()
    if (gatewayUp === false) broadcast(alertMessage('info', 'Gateway voltou a responder', 'mesh-watcher'))
    gatewayUp = true
    diffTopology(topo)
  } catch (err) {
    if (gatewayUp !== false) {
      log(`watcher: gateway inacessível (${err.message})`)
      if (gatewayUp === true) broadcast(alertMessage('critical', 'Gateway inacessível: sem dados da malha', 'mesh-watcher'))
    }
    gatewayUp = false
  }
}

const HEALTH_LEVEL = { HEALTHY: 'info', DEGRADED: 'warn', CRITICAL: 'critical' }

function diffTopology(topo) {
  const nodes = Object.fromEntries(topo.nodes.map((n) => [n.id, n.health]))
  if (lastNodes) {
    for (const [id, health] of Object.entries(nodes)) {
      if (lastNodes[id] && lastNodes[id] !== health) {
        const label = topo.nodes.find((n) => n.id === id)?.label || id
        broadcast({ type: 'alert', level: HEALTH_LEVEL[health] || 'info', source: 'mesh-watcher', node: id,
          text: `${label}: ${lastNodes[id]} → ${health}`, ts: Date.now() })
      }
    }
  }
  // OPEN e CLOSED chegam como eventos breaker.opened / breaker.closed pelo broker;
  // o watcher só avisa HALF-OPEN, que não tem evento no contrato.
  if (lastBreaker && lastBreaker !== topo.breaker_state && topo.breaker_state === 'HALF-OPEN') {
    const level = topo.breaker_state === 'OPEN' ? 'critical' : topo.breaker_state === 'HALF-OPEN' ? 'warn' : 'info'
    broadcast({ type: 'alert', level, source: 'mesh-watcher', node: 'resilience',
      text: `Circuit Breaker: ${lastBreaker} → ${topo.breaker_state}`, ts: Date.now() })
  }
  lastNodes = nodes
  lastBreaker = topo.breaker_state
}

let watching = false
const watcher = setInterval(async () => {
  if (watching) return
  watching = true
  try { await watchOnce() } finally { watching = false }
}, WATCH_INTERVAL_MS)

// ---------- Assinante RabbitMQ (realtime.q, binding #) ----------
// Cada evento publicado na exchange chaos.events vira uma mensagem WebSocket type "event".
const consumer = startConsumer({
  url: RABBITMQ_URL,
  log,
  onStatus: (up) => { brokerUp = up },
  onEvent: (msg) => {
    recentEvents.push(msg)
    if (recentEvents.length > HISTORY_SIZE) recentEvents.shift()
    return broadcast(msg)
  },
})

// ---------- Ciclo de vida ----------
server.listen(PORT, () => {
  log(`servidor no ar: http://localhost:${PORT}  |  WebSocket: ws://localhost:${PORT}/ws`)
  if (!BROADCAST_TOKEN) log('POST /broadcast desativado (defina BROADCAST_TOKEN)')
})

function shutdown() {
  log('encerrando...')
  clearInterval(heartbeat); clearInterval(watcher)
  consumer.stop()
  for (const c of clients.values()) c.ws.close(1001, 'servidor encerrando')
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

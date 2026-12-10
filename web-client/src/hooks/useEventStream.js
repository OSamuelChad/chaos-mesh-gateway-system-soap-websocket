import { useEffect, useRef, useState } from 'react'
import { realtimeUrl } from '../services/events.js'

/**
 * Conecta ao service-realtime e chama onEvent para cada evento do broker
 * (mensagens "event" e o "history" enviado ao conectar). Reconecta com backoff.
 */
export function useEventStream(onEvent) {
  const [connected, setConnected] = useState(false)
  const handler = useRef(onEvent)
  handler.current = onEvent

  useEffect(() => {
    let ws
    let timer
    let retry = 0
    let closedByUs = false

    const connect = () => {
      ws = new WebSocket(realtimeUrl())
      ws.onopen = () => { retry = 0; setConnected(true) }
      ws.onclose = () => {
        setConnected(false)
        if (closedByUs) return
        timer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 15000))
      }
      ws.onerror = () => {} // o onclose cuida da reconexão
      ws.onmessage = (ev) => {
        let msg
        try { msg = JSON.parse(ev.data) } catch { return }
        if (msg.type === 'event') handler.current(msg)
        else if (msg.type === 'history') (msg.events ?? []).forEach((m) => handler.current(m))
      }
    }
    connect()

    return () => {
      closedByUs = true
      clearTimeout(timer)
      ws?.close()
    }
  }, [])

  return { connected }
}

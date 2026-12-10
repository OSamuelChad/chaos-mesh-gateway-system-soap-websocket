# Contrato de mensageria (MOM, Publicar-Assinar)

Broker: RabbitMQ. Padrão: Publish/Subscribe com exchange do tipo topic.
Este documento é o contrato entre quem publica e quem assina: quem seguir
o que está aqui não precisa combinar mais nada.

## Broker

| Item | Valor |
|---|---|
| Serviço no compose | `rabbitmq` (imagem `rabbitmq:3-management`) |
| URL | `amqp://guest:guest@rabbitmq:5672/` (variável `RABBITMQ_URL`) |
| Painel | http://localhost:15672 (guest / guest) |
| Rede | `mesh-network` |

> Todo serviço que usar o broker precisa de `networks: [mesh-network]`,
> de `RABBITMQ_URL` e de `depends_on: rabbitmq: condition: service_healthy`.
> Sem a rede, o erro é `no such host`.

## Exchange

| Nome | Tipo | Durável |
|---|---|---|
| `chaos.events` | `topic` | sim |

Publicadores e assinantes declaram a exchange com **exatamente** esses
parâmetros. Declarar duas vezes é inofensivo, mas parâmetros diferentes
causam erro.

## Routing keys

| Routing key | Publicada por | Quando |
|---|---|---|
| `payment.approved` | api-gateway | pagamento concluído (resposta 2xx) |
| `payment.failed` | api-gateway | erro de comunicação ou resposta não-2xx (inclui breaker aberto) |
| `chaos.injected` | api-gateway | operador aplica latência ou taxa de erro |
| `breaker.opened` | service-resilience | circuit breaker abre |
| `breaker.closed` | service-resilience | circuit breaker fecha |

## Formato do evento

```json
{
  "eventId": "uuid-v4",
  "type": "payment.approved",
  "timestamp": "2026-12-09T23:02:22Z",
  "source": "api-gateway",
  "data": {}
}
```

- `type` é sempre igual à routing key.
- `timestamp` em UTC (RFC 3339).
- `eventId` é único e permite provar que todos os assinantes receberam o mesmo evento.
- Mensagens são persistentes (`delivery_mode: 2`) e em JSON.

### Campos de `data`

| Evento | Campos |
|---|---|
| `payment.approved` | `paymentId`, `amount`, `currency`, `customer`, `statusCode` |
| `payment.failed` | `paymentId`, `amount`, `currency`, `customer`, `reason` (e `statusCode`, `fallback` quando houve resposta) |
| `chaos.injected` | `mode` (`latency` ou `faults`), `target`, `value`, `unit` |

## Filas e bindings

Cada assinante declara a **sua própria fila** (durável) e o binding ao subir.
O publicador nunca declara filas.

| Fila | Binding | Assinante |
|---|---|---|
| `realtime.q` | `#` | service-realtime (WebSocket para o dashboard) |
| `audit.q` | `#` | service-audit (registro dos eventos) |
| `settlement.q` | `payment.approved` | soap-client (liquidação via SOAP) |
| `fraud.q` | `payment.*` | service-fraud (adicionado ao vivo na demo) |

Consumidores usam `ack` manual e `prefetch_count=1`.

## Logs de prova

| Prefixo | Quem emite |
|---|---|
| `[PUBLISH]` | api-gateway e service-resilience |
| `[SETTLEMENT]` | soap-client |
| `[AUDIT]` | service-audit |
| `[FRAUD]` | service-fraud |

O mesmo `eventId` aparece em todos os logs do mesmo evento.

## Como testar sem o outro lado

- Quem **publica**: crie uma fila temporária no painel com binding `#` em `chaos.events` e use *Get messages*.
- Quem **assina**: no painel, *Exchanges → chaos.events → Publish message*, colando o envelope acima.

## Rodando tudo junto

```
docker compose -f docker-compose.yml -f docker-compose.subscribers.yml up --build
```
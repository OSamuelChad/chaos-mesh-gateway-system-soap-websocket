"""Cliente SOAP em Python (zeep) para o servidor Java do service-soap.

Mostra interoperabilidade: o cliente só conhece o WSDL; as linguagens são diferentes.
Uso: python client.py [URL_DO_WSDL]
"""
import sys
import os
import pika
import json
import time
from decimal import Decimal

from lxml import etree
from zeep import Client
from zeep.exceptions import Fault
from zeep.plugins import HistoryPlugin

ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
WSDL = ARGS[0] if ARGS else os.getenv("SOAP_WSDL", "http://localhost:8083/acquirer?wsdl")
RABBITMQ_URL = os.getenv("RABBITMQ_URL", "amqp://guest:guest@localhost:5672/")

EXCHANGE = "chaos.events"
QUEUE = "settlement.q"
BINDING_KEY = "payment.approved"


def mostrar_xml(historico, titulo):
    """Imprime o Envelope enviado e o recebido na última chamada."""
    print(f"\n--- {titulo}: Envelope enviado ---")
    print(etree.tostring(historico.last_sent["envelope"], pretty_print=True).decode())
    print(f"--- {titulo}: Envelope recebido ---")
    print(etree.tostring(historico.last_received["envelope"], pretty_print=True).decode())


def chamar(titulo, historico, operacao, *args, **kwargs):
    print(f"\n=== {titulo} ===")
    try:
        resposta = operacao(*args, **kwargs)
        print("Resposta:", resposta)
    except Fault as f:
        detalhe = etree.tostring(f.detail).decode() if f.detail is not None else "-"
        print(f"SOAP Fault -> code={f.code} | message={f.message}\nDetail: {detalhe}")
    mostrar_xml(historico, titulo)


def demo():
    historico = HistoryPlugin()
    client = Client(WSDL, plugins=[historico])
    svc = client.service
    print("Operações no WSDL:", sorted(client.service._operations.keys()))

    # Chamadas válidas
    chamar("CalcularTaxa (válida)", historico, svc.CalcularTaxa, valor=Decimal("1000.00"), moeda="BRL", parcelas=3)
    chamar("ValidarCartao (válida)", historico, svc.ValidarCartao, numero="4539 1488 0343 6467")
    chamar("ConsultarTransacao (válida)", historico, svc.ConsultarTransacao, idTransacao="txn_0001")

    # Chamadas inválidas -> soap:Fault
    chamar("CalcularTaxa (parcelas=99, Fault do cliente)", historico, svc.CalcularTaxa, valor=Decimal("1000"), moeda="BRL", parcelas=99)
    chamar("ConsultarTransacao (inexistente, Fault do cliente)", historico, svc.ConsultarTransacao, idTransacao="txn_9999")
    chamar("ConsultarTransacao (txn_erro, Fault do servidor)", historico, svc.ConsultarTransacao, idTransacao="txn_erro")

_soap = None

def soap():
    """Cria o cliente SOAP sob demanda: o WSDL só é baixado quando o service-soap já está no ar."""
    global _soap
    if _soap is None:
        _soap = Client(WSDL)
    return _soap.service

def liquidar(amount, currency):
    """Liquidação: pede ao adquirente SOAP a taxa sobre o valor aprovado."""
    return soap().CalcularTaxa(valor=Decimal(str(amount)), moeda=currency, parcelas=1)

def on_message(ch, method, props, body):
    try:
        ev = json.loads(body)
        event_id = ev["eventId"]
        data = ev["data"]
        amount = data["amount"]
        currency = data.get("currency", "BRL")
        payment_id = data.get("paymentId")
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        print(f"[SETTLEMENT] mensagem inválida, descartada: {e}", flush=True)
        ch.basic_nack(method.delivery_tag, requeue=False)
        return

    try:
        resposta = liquidar(amount, currency)
        print(f"[SETTLEMENT] eventId={event_id} paymentId={payment_id} "
              f"valor={amount} {currency} taxa={resposta}", flush=True)
        ch.basic_ack(method.delivery_tag)
    except Fault as f:
        # o adquirente recusou a operação: repetir não adianta
        print(f"[SETTLEMENT] SOAP Fault eventId={event_id}: {f.message}", flush=True)
        ch.basic_nack(method.delivery_tag, requeue=False)
    except Exception as e:
        # SOAP indisponível: devolve a mensagem à fila para tentar de novo
        print(f"[SETTLEMENT] SOAP indisponível eventId={event_id}: {e} "
              f"(devolvendo à fila)", flush=True)
        time.sleep(3)
        ch.basic_nack(method.delivery_tag, requeue=True)


def consumir():
    while True:
        try:
            conn = pika.BlockingConnection(pika.URLParameters(RABBITMQ_URL))
            ch = conn.channel()
            ch.exchange_declare(EXCHANGE, "topic", durable=True)
            ch.queue_declare(QUEUE, durable=True)
            ch.queue_bind(QUEUE, EXCHANGE, routing_key=BINDING_KEY)
            ch.basic_qos(prefetch_count=1)
            ch.basic_consume(QUEUE, on_message)
            print(f"[SETTLEMENT] aguardando eventos em {QUEUE} ({BINDING_KEY})...", flush=True)
            ch.start_consuming()
        except pika.exceptions.AMQPConnectionError:
            print("[SETTLEMENT] broker indisponível, tentando em 3s", flush=True)
            time.sleep(3)


if __name__ == "__main__":
    if "--demo" in sys.argv:
        demo()
    else:
        consumir()
"""Cliente SOAP em Python (zeep) para o servidor Java do service-soap.

Mostra interoperabilidade: o cliente só conhece o WSDL; as linguagens são diferentes.
Uso: python client.py [URL_DO_WSDL]
"""
import sys
from decimal import Decimal

from lxml import etree
from zeep import Client
from zeep.exceptions import Fault
from zeep.plugins import HistoryPlugin

WSDL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8083/acquirer?wsdl"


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


def main():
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


if __name__ == "__main__":
    main()

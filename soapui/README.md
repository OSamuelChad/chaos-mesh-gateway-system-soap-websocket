# Testes no SoapUI

1. Suba o serviço: `docker-compose up --build service-soap` (ou `java` local; ver README principal).
2. SoapUI → **File → New SOAP Project** → *Initial WSDL*: `http://localhost:8083/acquirer?wsdl` → marque **Create sample requests**.
3. O SoapUI cria um request para cada operação. Para os casos abaixo, cole o corpo dos arquivos em `requests/` (mesmo `Envelope`, só muda o `Body`).
4. Em cada request, adicione assertions (**Assertions** na parte inferior):

| Arquivo | Resultado esperado | Assertion sugerida |
|---|---|---|
| `01-calcular-taxa-ok.xml` | taxa 41.00, total 1041.00 | *Contains* `<tns:total>1041.00</tns:total>`, *Not SOAP Fault* |
| `02-calcular-taxa-invalida.xml` | Fault `soap:Client` / `PARCELAS_INVALIDAS` | *SOAP Fault* |
| `03-validar-cartao-ok.xml` | `valido=true`, `VISA` | *Contains* `<tns:bandeira>VISA</tns:bandeira>` |
| `04-validar-cartao-invalido.xml` | Fault `FORMATO_INVALIDO` | *SOAP Fault* |
| `05-consultar-transacao-ok.xml` | `APROVADA`, 150.00 BRL | *XPath Match* em `//tns:status` = `APROVADA` |
| `06-consultar-transacao-inexistente.xml` | Fault `TRANSACAO_NAO_ENCONTRADA` | *SOAP Fault* |
| `07-consultar-transacao-falha-servidor.xml` | Fault `soap:Server` / `FALHA_SIMULADA` | *SOAP Fault* |

5. Agrupe tudo num **TestSuite** (botão direito no projeto → *New TestSuite*, depois *Add to TestCase* em cada request) e rode com o botão ▶.
6. **Documentação:** botão direito no projeto ou na interface `AcquirerBinding` e use a opção de exportar/gerar documentação do serviço (o nome do item varia conforme a versão do SoapUI; procure por *Export* / *Generate Documentation*). Faça também **File → Save Project** para guardar o `.xml` do projeto e anexar na entrega.

Os mesmos envelopes funcionam com `curl`:

```bash
curl -s -H 'Content-Type: text/xml; charset=utf-8' \
     -H 'SOAPAction: "http://chaosmesh.ifrn.edu.br/acquirer/CalcularTaxa"' \
     --data @requests/01-calcular-taxa-ok.xml http://localhost:8083/acquirer
```

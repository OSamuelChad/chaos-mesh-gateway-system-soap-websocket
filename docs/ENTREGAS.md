# Textos de apoio para as entregas

> Rascunhos baseados no que está implementado. Ajuste com as suas palavras e inclua os prints que cada atividade pede.

## Projeto SOAP

**Tema:** operadora de cartões legada (`service-soap`), com `CalcularTaxa`, `ValidarCartao` e `ConsultarTransacao`.
Servidor em Java (JDK puro, `com.sun.net.httpserver` + DOM, Envelope/Fault montados à mão); cliente em Python (`zeep`); testes no SoapUI.

**Justificativa técnica (≤ 10 linhas):**
SOAP foi adequado porque o cenário imita a integração com uma operadora legada, em que o contrato formal (WSDL + XSD)
é o ponto central: o cliente Python foi gerado dinamicamente só a partir do WSDL, sem compartilhar código com o servidor Java.
O contrato tipado (decimal, int, boolean) e os `soap:Fault` com `detail` estruturado (`ErroServico`) tornam o tratamento
de erro previsível, algo que no REST/JSON ficaria por convenção. Em contrapartida, o envelope XML é bem mais verboso que o JSON
usado no restante da malha (REST + HATEOAS), e o SOAP 1.1 exige HTTP 500 para Faults. Dificuldade técnica: montar o servidor
sem framework, cuidando de namespaces ao localizar o `Body` e da segurança do parser (bloqueio de DOCTYPE contra XXE).

## Projeto WebSocket

**Caso de estudo:** painel de alertas em tempo real da Chaos Mesh (`service-realtime`): o servidor observa a topologia do gateway e
transmite, por `ws://`, as mudanças de saúde dos nós e do Circuit Breaker; clientes também enviam chat/alertas.

**Decisões**
- Identificação: id aleatório gerado pelo servidor na conexão + apelido opcional (`hello`).
- Armazenamento: `Map<id, {ws, name, ip, connectedAt, isAlive}>` em memória.
- Desconectados: removidos no evento `close`; heartbeat ping/pong (15 s) encerra conexões mortas; o navegador reconecta com backoff.
- Formato: JSON com campo `type` (`welcome`, `chat`, `alert`, `system`, `error`).

**a) Como as conexões foram armazenadas?**
Num `Map` em memória, indexado pelo id gerado no servidor. O valor guarda o socket, o apelido, o IP e a hora de conexão.
O broadcast percorre o `Map` e envia só para sockets em estado `OPEN`; o `close` remove a entrada.

**b) Como o sistema identifica um cliente conectado?**
O servidor cria um id aleatório de 8 hex a cada conexão e o devolve na mensagem `welcome`. O usuário pode trocar o apelido
com `hello`. Não há login: a identidade vale apenas durante a conexão.

**c) O que aconteceria com polling?**
Cada navegador chamaria o gateway a cada poucos segundos (o React atual faz isso a cada 2 s), gerando requisições repetidas
mesmo sem mudança e latência de até um intervalo para ver um alerta. Com N clientes, a carga cresce com N × frequência.
Com WebSocket, só um observador consulta o gateway e o servidor empurra o evento no instante da mudança.

**d) Quando WebSocket é mais adequado que REST?**
Quando o servidor precisa iniciar a comunicação e a latência importa: alertas de monitoramento, chat, notificações de pedido,
painéis ao vivo, jogos. REST continua melhor para operações pontuais de CRUD, cache HTTP e integrações simples sem conexão persistente.

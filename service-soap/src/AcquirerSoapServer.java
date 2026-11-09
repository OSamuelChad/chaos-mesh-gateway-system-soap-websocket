import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.xml.sax.InputSource;

import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import java.io.IOException;
import java.io.StringReader;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.Executors;

/**
 * Servidor SOAP 1.1 escrito "à mão" sobre com.sun.net.httpserver (JDK puro, sem frameworks).
 * O Envelope é lido com DOM e as respostas/faults são montados como XML, de modo que cada
 * parte do protocolo (Envelope, Header, Body, namespaces, Fault) fica visível no código.
 */
public class AcquirerSoapServer {

    static final String NS_SOAP = "http://schemas.xmlsoap.org/soap/envelope/";
    static final String NS_SVC = "http://chaosmesh.ifrn.edu.br/acquirer";
    static final int MAX_BODY = 16 * 1024;

    /** Erro de negócio/entrada que vira um soap:Fault. */
    static class SoapFault extends Exception {
        final String code;      // soap:Client (culpa do chamador) ou soap:Server (culpa do servidor)
        final String errorCode; // código de aplicação, vai no <detail>
        SoapFault(String code, String errorCode, String message) {
            super(message);
            this.code = code;
            this.errorCode = errorCode;
        }
    }

    record Transacao(String id, String status, BigDecimal valor, String moeda) {}

    // Dados simulados em memória
    static final Map<String, Transacao> TRANSACOES = Map.of(
            "txn_0001", new Transacao("txn_0001", "APROVADA", new BigDecimal("150.00"), "BRL"),
            "txn_0002", new Transacao("txn_0002", "RECUSADA", new BigDecimal("2999.90"), "BRL"),
            "txn_0003", new Transacao("txn_0003", "PENDENTE", new BigDecimal("49.99"), "USD"));

    static String wsdlTemplate;

    public static void main(String[] args) throws Exception {
        int port = Integer.parseInt(System.getenv().getOrDefault("PORT", "8083"));
        Path wsdlPath = Path.of(System.getenv().getOrDefault("WSDL_PATH", "wsdl/acquirer.wsdl"));
        wsdlTemplate = Files.readString(wsdlPath, StandardCharsets.UTF_8);

        HttpServer server = HttpServer.create(new InetSocketAddress(port), 0);
        server.createContext("/acquirer", AcquirerSoapServer::handle);
        server.createContext("/health", ex -> send(ex, 200, "application/json", "{\"service\":\"soap\",\"status\":\"UP\"}"));
        server.setExecutor(Executors.newFixedThreadPool(8));
        server.start();
        log("SOAP no ar: http://localhost:" + port + "/acquirer  |  WSDL: http://localhost:" + port + "/acquirer?wsdl");
    }

    static void handle(HttpExchange ex) throws IOException {
        try {
            String method = ex.getRequestMethod();
            if (method.equals("GET")) {                                  // GET ?wsdl devolve o contrato
                if ("wsdl".equalsIgnoreCase(ex.getRequestURI().getQuery())) {
                    String host = ex.getRequestHeaders().getFirst("Host");
                    String endpoint = "http://" + (host != null ? host : "localhost") + "/acquirer";
                    send(ex, 200, "text/xml; charset=utf-8", wsdlTemplate.replace("@ENDPOINT@", endpoint));
                } else {
                    send(ex, 200, "text/plain; charset=utf-8", "Serviço SOAP ativo. Contrato em /acquirer?wsdl");
                }
                return;
            }
            if (!method.equals("POST")) {
                send(ex, 405, "text/plain", "Use POST (SOAP) ou GET ?wsdl");
                return;
            }
            byte[] raw = ex.getRequestBody().readNBytes(MAX_BODY + 1);
            if (raw.length > MAX_BODY) throw new SoapFault("soap:Client", "REQUISICAO_GRANDE", "envelope maior que 16 KB");

            String response = process(new String(raw, StandardCharsets.UTF_8), ex.getRequestHeaders().getFirst("SOAPAction"));
            send(ex, 200, "text/xml; charset=utf-8", response);
        } catch (SoapFault f) {
            log("FAULT " + f.code + " " + f.errorCode + ": " + f.getMessage());
            send(ex, 500, "text/xml; charset=utf-8", fault(f));          // SOAP 1.1: Fault viaja com HTTP 500
        } catch (Exception e) {
            log("ERRO INTERNO: " + e);
            send(ex, 500, "text/xml; charset=utf-8", fault(new SoapFault("soap:Server", "ERRO_INTERNO", "erro interno do servidor")));
        }
    }

    /** Lê o Envelope, despacha pela primeira filha do Body e devolve o Envelope de resposta. */
    static String process(String xml, String soapAction) throws SoapFault {
        Element envelope = parse(xml).getDocumentElement();
        if (!NS_SOAP.equals(envelope.getNamespaceURI()) || !"Envelope".equals(envelope.getLocalName())) {
            throw new SoapFault("soap:VersionMismatch", "ENVELOPE_INVALIDO", "o elemento raiz deve ser {" + NS_SOAP + "}Envelope");
        }
        Element body = null;
        for (Node n = envelope.getFirstChild(); n != null; n = n.getNextSibling()) {
            if (n instanceof Element e && NS_SOAP.equals(e.getNamespaceURI()) && "Body".equals(e.getLocalName())) body = e;
        }
        if (body == null) throw new SoapFault("soap:Client", "SEM_BODY", "Envelope sem soap:Body");

        Element op = null;
        for (Node n = body.getFirstChild(); n != null; n = n.getNextSibling()) {
            if (n instanceof Element e) { op = e; break; }
        }
        if (op == null) throw new SoapFault("soap:Client", "BODY_VAZIO", "soap:Body sem operação");
        if (!NS_SVC.equals(op.getNamespaceURI())) {
            throw new SoapFault("soap:Client", "NAMESPACE_INVALIDO", "namespace esperado: " + NS_SVC);
        }

        log("op=" + op.getLocalName() + " SOAPAction=" + soapAction);
        String payload = switch (op.getLocalName()) {
            case "CalcularTaxaRequest" -> calcularTaxa(op);
            case "ValidarCartaoRequest" -> validarCartao(op);
            case "ConsultarTransacaoRequest" -> consultarTransacao(op);
            default -> throw new SoapFault("soap:Client", "OPERACAO_DESCONHECIDA", "operação não existe: " + op.getLocalName());
        };
        return envelope(payload);
    }

    // ---------------- Operações ----------------

    static String calcularTaxa(Element op) throws SoapFault {
        BigDecimal valor = decimal(text(op, "valor"), "valor");
        String moeda = text(op, "moeda").trim().toUpperCase();
        int parcelas = integer(text(op, "parcelas"), "parcelas");

        if (valor.signum() <= 0 || valor.compareTo(new BigDecimal("1000000")) > 0)
            throw new SoapFault("soap:Client", "VALOR_INVALIDO", "valor deve ser maior que 0 e no máximo 1.000.000");
        if (!moeda.equals("BRL") && !moeda.equals("USD") && !moeda.equals("EUR"))
            throw new SoapFault("soap:Client", "MOEDA_INVALIDA", "moeda aceita: BRL, USD ou EUR");
        if (parcelas < 1 || parcelas > 12)
            throw new SoapFault("soap:Client", "PARCELAS_INVALIDAS", "parcelas deve estar entre 1 e 12");

        // 2,50% à vista + 0,80 ponto percentual por parcela adicional
        BigDecimal pct = new BigDecimal("2.50").add(new BigDecimal("0.80").multiply(BigDecimal.valueOf(parcelas - 1)));
        BigDecimal taxa = valor.multiply(pct).divide(BigDecimal.valueOf(100), 2, RoundingMode.HALF_UP);
        BigDecimal total = valor.add(taxa).setScale(2, RoundingMode.HALF_UP);
        BigDecimal parcela = total.divide(BigDecimal.valueOf(parcelas), 2, RoundingMode.HALF_UP);

        return "<tns:CalcularTaxaResponse>"
                + "<tns:taxaPercentual>" + pct + "</tns:taxaPercentual>"
                + "<tns:taxa>" + taxa + "</tns:taxa>"
                + "<tns:total>" + total + "</tns:total>"
                + "<tns:valorParcela>" + parcela + "</tns:valorParcela>"
                + "</tns:CalcularTaxaResponse>";
    }

    static String validarCartao(Element op) throws SoapFault {
        String digits = text(op, "numero").replaceAll("[\\s-]", "");
        if (!digits.matches("\\d{13,19}"))
            throw new SoapFault("soap:Client", "FORMATO_INVALIDO", "numero deve ter de 13 a 19 dígitos");

        boolean valido = luhn(digits);
        String bandeira = bandeira(digits);
        String mascara = "**** **** **** " + digits.substring(digits.length() - 4);

        return "<tns:ValidarCartaoResponse>"
                + "<tns:valido>" + valido + "</tns:valido>"
                + "<tns:bandeira>" + bandeira + "</tns:bandeira>"
                + "<tns:mascara>" + mascara + "</tns:mascara>"
                + "</tns:ValidarCartaoResponse>";
    }

    static String consultarTransacao(Element op) throws SoapFault {
        String id = text(op, "idTransacao").trim();
        if (id.equals("txn_erro"))   // exceção simulada: falha do lado do servidor
            throw new SoapFault("soap:Server", "FALHA_SIMULADA", "falha simulada no banco de transações");
        Transacao t = TRANSACOES.get(id);
        if (t == null)
            throw new SoapFault("soap:Client", "TRANSACAO_NAO_ENCONTRADA", "transação não encontrada: " + xml(id));

        return "<tns:ConsultarTransacaoResponse>"
                + "<tns:idTransacao>" + t.id() + "</tns:idTransacao>"
                + "<tns:status>" + t.status() + "</tns:status>"
                + "<tns:valor>" + t.valor() + "</tns:valor>"
                + "<tns:moeda>" + t.moeda() + "</tns:moeda>"
                + "</tns:ConsultarTransacaoResponse>";
    }

    // ---------------- Auxiliares ----------------

    static boolean luhn(String digits) {
        int sum = 0;
        boolean dobrar = false;
        for (int i = digits.length() - 1; i >= 0; i--) {
            int d = digits.charAt(i) - '0';
            if (dobrar) { d *= 2; if (d > 9) d -= 9; }
            sum += d;
            dobrar = !dobrar;
        }
        return sum % 10 == 0;
    }

    static String bandeira(String d) {
        if (d.startsWith("4")) return "VISA";
        if (d.matches("^(5[1-5]|222[1-9]|22[3-9]\\d|2[3-6]\\d\\d|27[01]\\d|2720).*")) return "MASTERCARD";
        if (d.startsWith("34") || d.startsWith("37")) return "AMEX";
        return "DESCONHECIDA";
    }

    /** Texto do filho {NS_SVC}name; ausente ou vazio vira Fault do cliente. */
    static String text(Element parent, String name) throws SoapFault {
        for (Node n = parent.getFirstChild(); n != null; n = n.getNextSibling()) {
            if (n instanceof Element e && NS_SVC.equals(e.getNamespaceURI()) && name.equals(e.getLocalName())) {
                String t = e.getTextContent();
                if (t != null && !t.isBlank()) return t;
            }
        }
        throw new SoapFault("soap:Client", "CAMPO_OBRIGATORIO", "campo obrigatório ausente: " + name);
    }

    static BigDecimal decimal(String s, String campo) throws SoapFault {
        try { return new BigDecimal(s.trim()); }
        catch (NumberFormatException e) { throw new SoapFault("soap:Client", "TIPO_INVALIDO", campo + " deve ser decimal"); }
    }

    static int integer(String s, String campo) throws SoapFault {
        try { return Integer.parseInt(s.trim()); }
        catch (NumberFormatException e) { throw new SoapFault("soap:Client", "TIPO_INVALIDO", campo + " deve ser inteiro"); }
    }

    static Document parse(String xml) throws SoapFault {
        try {
            DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
            f.setNamespaceAware(true);
            f.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
            f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true); // bloqueia XXE
            f.setXIncludeAware(false);
            f.setExpandEntityReferences(false);
            DocumentBuilder b = f.newDocumentBuilder();
            b.setErrorHandler(null); // evita ruído no stderr; o erro vira soap:Fault
            return b.parse(new InputSource(new StringReader(xml)));
        } catch (Exception e) {
            throw new SoapFault("soap:Client", "XML_MALFORMADO", "XML inválido ou DOCTYPE não permitido");
        }
    }

    static String envelope(String bodyContent) {
        return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
                + "<soap:Envelope xmlns:soap=\"" + NS_SOAP + "\" xmlns:tns=\"" + NS_SVC + "\">"
                + "<soap:Body>" + bodyContent + "</soap:Body></soap:Envelope>";
    }

    static String fault(SoapFault f) {
        return envelope("<soap:Fault>"
                + "<faultcode>" + f.code + "</faultcode>"
                + "<faultstring>" + xml(f.getMessage()) + "</faultstring>"
                + "<detail><tns:ErroServico>"
                + "<tns:codigo>" + f.errorCode + "</tns:codigo>"
                + "<tns:mensagem>" + xml(f.getMessage()) + "</tns:mensagem>"
                + "</tns:ErroServico></detail></soap:Fault>");
    }

    static String xml(String s) {
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    static void send(HttpExchange ex, int status, String contentType, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", contentType);
        ex.sendResponseHeaders(status, bytes.length);
        try (var os = ex.getResponseBody()) { os.write(bytes); }
    }

    static void log(String msg) {
        System.out.println(java.time.LocalTime.now().withNano(0) + " [soap] " + msg);
    }
}

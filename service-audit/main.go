// service-audit: assinante de auditoria (MOM, Publicar-Assinar).
// Fila própria e durável (audit.q) ligada a chaos.events com o binding "#":
// registra TODOS os eventos em arquivo (uma linha JSON por evento) e loga [AUDIT].
// Ack manual: a mensagem só sai da fila depois de gravada em disco (fsync).
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

const (
	exchange   = "chaos.events"
	queue      = "audit.q"
	bindingKey = "#"
)

type event struct {
	EventID   string         `json:"eventId"`
	Type      string         `json:"type"`
	Timestamp string         `json:"timestamp"`
	Source    string         `json:"source"`
	Data      map[string]any `json:"data"`
}

// record é a linha gravada no arquivo de auditoria.
type record struct {
	event
	ReceivedAt  string `json:"receivedAt"`
	Redelivered bool   `json:"redelivered"`
}

func parseEvent(body []byte) (event, error) {
	var ev event
	if err := json.Unmarshal(body, &ev); err != nil {
		return ev, err
	}
	if ev.EventID == "" || ev.Type == "" || ev.Timestamp == "" || ev.Source == "" {
		return ev, errors.New("envelope incompleto (eventId, type, timestamp e source são obrigatórios)")
	}
	return ev, nil
}

// writeRecord anexa uma linha ao arquivo e força a gravação em disco.
func writeRecord(f *os.File, ev event, redelivered bool) error {
	line, err := json.Marshal(record{event: ev, ReceivedAt: time.Now().UTC().Format(time.RFC3339), Redelivered: redelivered})
	if err != nil {
		return err
	}
	if _, err := f.Write(append(line, '\n')); err != nil {
		return err
	}
	return f.Sync()
}

func main() {
	url := getenv("RABBITMQ_URL", "amqp://guest:guest@localhost:5672/")
	path := getenv("AUDIT_FILE", "/data/audit.log")

	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		log.Fatalf("[AUDIT] não foi possível abrir %s: %v", path, err)
	}
	defer f.Close()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	for ctx.Err() == nil {
		if err := consume(ctx, url, f, path); err != nil {
			log.Printf("[AUDIT] %v (nova tentativa em 3s)", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(3 * time.Second):
		}
	}
	log.Println("[AUDIT] encerrando")
}

// consume conecta, declara a topologia e processa mensagens até a conexão cair.
func consume(ctx context.Context, url string, f *os.File, path string) error {
	conn, err := amqp.Dial(url)
	if err != nil {
		return fmt.Errorf("broker indisponível: %w", err)
	}
	defer conn.Close()
	ch, err := conn.Channel()
	if err != nil {
		return err
	}
	if err := ch.ExchangeDeclare(exchange, "topic", true, false, false, false, nil); err != nil {
		return err
	}
	if _, err := ch.QueueDeclare(queue, true, false, false, false, nil); err != nil {
		return err
	}
	if err := ch.QueueBind(queue, bindingKey, exchange, false, nil); err != nil {
		return err
	}
	if err := ch.Qos(1, 0, false); err != nil {
		return err
	}
	msgs, err := ch.Consume(queue, "", false, false, false, false, nil) // autoAck=false: ack manual
	if err != nil {
		return err
	}
	log.Printf("[AUDIT] aguardando eventos em %s (%s); gravando em %s", queue, bindingKey, path)

	closed := conn.NotifyClose(make(chan *amqp.Error, 1))
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-closed:
			return errors.New("conexão com o broker perdida")
		case d, ok := <-msgs:
			if !ok {
				return errors.New("canal de consumo fechado")
			}
			handle(d, f)
		}
	}
}

func handle(d amqp.Delivery, f *os.File) {
	ev, err := parseEvent(d.Body)
	if err != nil {
		log.Printf("[AUDIT] mensagem inválida, descartada: %v", err)
		_ = d.Nack(false, false)
		return
	}
	if err := writeRecord(f, ev, d.Redelivered); err != nil {
		// sem gravar não há auditoria: devolve à fila para tentar de novo
		log.Printf("[AUDIT] falha ao gravar eventId=%s: %v (devolvendo à fila)", ev.EventID, err)
		time.Sleep(time.Second)
		_ = d.Nack(false, true)
		return
	}
	log.Printf("[AUDIT] eventId=%s type=%s source=%s redelivered=%t", ev.EventID, ev.Type, ev.Source, d.Redelivered)
	_ = d.Ack(false)
}

func getenv(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

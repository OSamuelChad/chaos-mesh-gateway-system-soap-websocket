// service-fraud: assinante antifraude (MOM, Publicar-Assinar).
// Fila própria e durável (fraud.q) ligada a chaos.events com o binding "payment.*":
// avalia cada pagamento (aprovado ou negado) e loga [FRAUD]. É adicionado ao vivo
// na demonstração (profile "demo"): o publicador não muda e não sabe que ele existe.
// Ack manual: a mensagem só sai da fila depois de avaliada.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

const (
	exchange   = "chaos.events"
	queue      = "fraud.q"
	bindingKey = "payment.*"
)

type event struct {
	EventID   string         `json:"eventId"`
	Type      string         `json:"type"`
	Timestamp string         `json:"timestamp"`
	Source    string         `json:"source"`
	Data      map[string]any `json:"data"`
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

// analyzer aplica regras simples; o foco do trabalho é a mensageria, não a regra de negócio.
type analyzer struct {
	amountLimit float64
	velocityMax int
	window      time.Duration
	seen        map[string][]time.Time // cliente -> horários dos pagamentos recentes
}

func newAnalyzer(amountLimit float64, velocityMax int, window time.Duration) *analyzer {
	return &analyzer{amountLimit: amountLimit, velocityMax: velocityMax, window: window, seen: map[string][]time.Time{}}
}

// evaluate devolve o veredito ("OK" ou "SUSPEITO") e os motivos.
func (a *analyzer) evaluate(ev event, now time.Time) (string, []string) {
	var reasons []string
	if amount, ok := ev.Data["amount"].(float64); ok && amount >= a.amountLimit {
		reasons = append(reasons, fmt.Sprintf("valor alto (%.2f >= %.2f)", amount, a.amountLimit))
	}
	if ev.Type == "payment.failed" {
		reasons = append(reasons, "pagamento negado")
	}
	if customer, ok := ev.Data["customer"].(string); ok && customer != "" {
		recent := a.seen[customer][:0:0]
		for _, t := range a.seen[customer] {
			if now.Sub(t) <= a.window {
				recent = append(recent, t)
			}
		}
		recent = append(recent, now)
		a.seen[customer] = recent
		if len(recent) > a.velocityMax {
			reasons = append(reasons, fmt.Sprintf("%d pagamentos em %s", len(recent), a.window))
		}
	}
	if len(reasons) == 0 {
		return "OK", nil
	}
	return "SUSPEITO", reasons
}

func main() {
	url := getenv("RABBITMQ_URL", "amqp://guest:guest@localhost:5672/")
	limit, _ := strconv.ParseFloat(getenv("FRAUD_AMOUNT_LIMIT", "5000"), 64)
	velocity, _ := strconv.Atoi(getenv("FRAUD_VELOCITY_MAX", "5"))
	an := newAnalyzer(limit, velocity, time.Minute)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	for ctx.Err() == nil {
		if err := consume(ctx, url, an); err != nil {
			log.Printf("[FRAUD] %v (nova tentativa em 3s)", err)
		}
		select {
		case <-ctx.Done():
		case <-time.After(3 * time.Second):
		}
	}
	log.Println("[FRAUD] encerrando")
}

func consume(ctx context.Context, url string, an *analyzer) error {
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
	log.Printf("[FRAUD] aguardando eventos em %s (%s)...", queue, bindingKey)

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
			handle(d, an)
		}
	}
}

func handle(d amqp.Delivery, an *analyzer) {
	ev, err := parseEvent(d.Body)
	if err != nil {
		log.Printf("[FRAUD] mensagem inválida, descartada: %v", err)
		_ = d.Nack(false, false)
		return
	}
	verdict, reasons := an.evaluate(ev, time.Now())
	line := fmt.Sprintf("[FRAUD] eventId=%s type=%s paymentId=%v customer=%v amount=%v verdict=%s",
		ev.EventID, ev.Type, ev.Data["paymentId"], ev.Data["customer"], ev.Data["amount"], verdict)
	if len(reasons) > 0 {
		line += " motivos=" + strings.Join(reasons, "; ")
	}
	log.Print(line)
	_ = d.Ack(false)
}

func getenv(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

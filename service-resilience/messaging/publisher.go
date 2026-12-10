// Package messaging publica eventos do service-resilience na exchange
// chaos.events do RabbitMQ (MOM, Publicar-Assinar).
//
// Esta é uma cópia própria do código de publicação do api-gateway: cada
// serviço é um módulo Go independente, então não há pacote compartilhado.
// O contrato (exchange, routing keys e envelope) está em MESSAGING.md.
package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"sync"
	"time"

	"github.com/google/uuid"
	amqp "github.com/rabbitmq/amqp091-go"
)

const (
	Exchange = "chaos.events"
	source   = "service-resilience"
)

// Event é o envelope comum a todos os eventos.
type Event struct {
	EventID   string         `json:"eventId"`
	Type      string         `json:"type"`
	Timestamp string         `json:"timestamp"`
	Source    string         `json:"source"`
	Data      map[string]any `json:"data"`
}

type job struct {
	key  string
	data map[string]any
}

var (
	mu    sync.RWMutex
	ch    *amqp.Channel
	queue = make(chan job, 128)
)

// Init inicia a conexão (com reconexão automática) e o worker de publicação
// em segundo plano. Chame uma vez no main.go.
func Init() {
	url := os.Getenv("RABBITMQ_URL")
	if url == "" {
		url = "amqp://guest:guest@localhost:5672/"
	}
	go connectLoop(url)
	go worker()
}

func connectLoop(url string) {
	for {
		conn, err := amqp.Dial(url)
		if err != nil {
			log.Printf("[MQ] broker indisponível: %v (nova tentativa em 3s)", err)
			time.Sleep(3 * time.Second)
			continue
		}
		c, err := conn.Channel()
		if err == nil {
			err = c.ExchangeDeclare(Exchange, "topic", true, false, false, false, nil)
		}
		if err != nil {
			conn.Close()
			log.Printf("[MQ] falha ao preparar o canal: %v (nova tentativa em 3s)", err)
			time.Sleep(3 * time.Second)
			continue
		}
		mu.Lock()
		ch = c
		mu.Unlock()
		log.Println("[MQ] conectado ao RabbitMQ")

		<-conn.NotifyClose(make(chan *amqp.Error, 1)) // bloqueia até a conexão cair

		mu.Lock()
		ch = nil
		mu.Unlock()
		log.Println("[MQ] conexão perdida, reconectando...")
	}
}

// PublishAsync enfileira o evento e retorna na hora. Uma única goroutine
// publica na ordem de chegada, então breaker.opened nunca ultrapassa o
// breaker.closed anterior. Seguro para chamar de dentro dos callbacks do
// gobreaker, que seguram o mutex do breaker.
func PublishAsync(key string, data map[string]any) {
	select {
	case queue <- job{key: key, data: data}:
	default:
		log.Printf("[PUBLISH] DESCARTADO key=%s (fila interna cheia)", key)
	}
}

func worker() {
	for j := range queue {
		_ = Publish(j.key, j.data)
	}
}

// Publish monta o envelope e publica na exchange. Nunca derruba o serviço:
// com o broker fora do ar, apenas registra a falha.
func Publish(key string, data map[string]any) error {
	mu.RLock()
	c := ch
	mu.RUnlock()
	if c == nil {
		log.Printf("[PUBLISH] FALHOU key=%s (broker offline)", key)
		return errors.New("broker offline")
	}

	ev := Event{
		EventID:   uuid.NewString(),
		Type:      key, // type sempre igual à routing key
		Timestamp: time.Now().UTC().Format(time.RFC3339),
		Source:    source,
		Data:      data,
	}
	body, err := json.Marshal(ev)
	if err != nil {
		log.Printf("[PUBLISH] ERRO key=%s err=%v", key, err)
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	err = c.PublishWithContext(ctx, Exchange, key, false, false, amqp.Publishing{
		ContentType:  "application/json",
		DeliveryMode: amqp.Persistent,
		Body:         body,
	})
	if err != nil {
		log.Printf("[PUBLISH] ERRO key=%s err=%v", key, err)
		return err
	}
	log.Printf("[PUBLISH] key=%s eventId=%s", key, ev.EventID)
	return nil
}

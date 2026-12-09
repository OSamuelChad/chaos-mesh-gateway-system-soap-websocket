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

const Exchange = "chaos.events"

type Event struct {
	EventID   string         `json:"eventId"`
	Type      string         `json:"type"`
	Timestamp string         `json:"timestamp"`
	Source    string         `json:"source"`
	Data      map[string]any `json:"data"`
}

var (
	mu sync.RWMutex
	ch *amqp.Channel
)

// Init inicia a conexão em segundo plano. Chame uma vez no main.go.
func Init() {
	url := os.Getenv("RABBITMQ_URL")
	if url == "" {
		url = "amqp://guest:guest@localhost:5672/"
	}
	go connectLoop(url)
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

// Publish monta o envelope e publica na exchange. Nunca derruba o gateway.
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
		Source:    "api-gateway",
		Data:      data,
	}
	body, _ := json.Marshal(ev)

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	err := c.PublishWithContext(ctx, Exchange, key, false, false, amqp.Publishing{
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
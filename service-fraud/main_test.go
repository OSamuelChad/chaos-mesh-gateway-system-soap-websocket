package main

import (
	"testing"
	"time"
)

func ev(typ string, data map[string]any) event {
	return event{EventID: "e", Type: typ, Timestamp: "t", Source: "s", Data: data}
}

func TestEvaluate(t *testing.T) {
	now := time.Now()
	a := newAnalyzer(5000, 2, time.Minute)

	if v, _ := a.evaluate(ev("payment.approved", map[string]any{"amount": 100.0, "customer": "ana"}), now); v != "OK" {
		t.Fatalf("pagamento comum deveria ser OK, veio %s", v)
	}
	if v, r := a.evaluate(ev("payment.approved", map[string]any{"amount": 9000.0}), now); v != "SUSPEITO" || len(r) != 1 {
		t.Fatalf("valor alto deveria ser suspeito: %s %v", v, r)
	}
	if v, _ := a.evaluate(ev("payment.failed", map[string]any{"amount": 10.0}), now); v != "SUSPEITO" {
		t.Fatalf("pagamento negado deveria ser suspeito, veio %s", v)
	}
}

func TestVelocityRule(t *testing.T) {
	now := time.Now()
	a := newAnalyzer(5000, 2, time.Minute)
	d := map[string]any{"amount": 10.0, "customer": "bia"}
	var verdict string
	for i := 0; i < 3; i++ {
		verdict, _ = a.evaluate(ev("payment.approved", d), now.Add(time.Duration(i)*time.Second))
	}
	if verdict != "SUSPEITO" {
		t.Fatalf("3 pagamentos em 1 min deveria ser suspeito, veio %s", verdict)
	}
	// fora da janela, o contador recomeça
	if v, _ := a.evaluate(ev("payment.approved", d), now.Add(5*time.Minute)); v != "OK" {
		t.Fatalf("fora da janela deveria ser OK, veio %s", v)
	}
}

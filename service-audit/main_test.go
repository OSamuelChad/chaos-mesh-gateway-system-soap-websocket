package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseEvent(t *testing.T) {
	ok := `{"eventId":"e1","type":"payment.approved","timestamp":"2026-12-10T12:00:00Z","source":"api-gateway","data":{"amount":10}}`
	if ev, err := parseEvent([]byte(ok)); err != nil || ev.EventID != "e1" {
		t.Fatalf("envelope válido rejeitado: %v", err)
	}
	for _, bad := range []string{`not json`, `{"type":"x"}`, `{"eventId":"e1","type":"x","timestamp":"t"}`} {
		if _, err := parseEvent([]byte(bad)); err == nil {
			t.Errorf("deveria rejeitar %q", bad)
		}
	}
}

func TestWriteRecordAppendsJSONLines(t *testing.T) {
	path := filepath.Join(t.TempDir(), "audit.log")
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	for _, id := range []string{"a", "b"} {
		if err := writeRecord(f, event{EventID: id, Type: "breaker.opened", Timestamp: "t", Source: "s"}, id == "b"); err != nil {
			t.Fatal(err)
		}
	}
	raw, _ := os.ReadFile(path)
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 2 || !strings.Contains(lines[0], `"eventId":"a"`) || !strings.Contains(lines[1], `"redelivered":true`) {
		t.Fatalf("conteúdo inesperado: %q", raw)
	}
}

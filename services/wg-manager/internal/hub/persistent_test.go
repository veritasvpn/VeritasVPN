package hub

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestEncodeSSEAlwaysCarriesPersistentFlag(t *testing.T) {
	for _, persistent := range []bool{true, false} {
		line, err := EncodeSSE(PeerUpdate{Action: "ADD", PeerID: "p", PublicKey: "k", Persistent: persistent})
		if err != nil {
			t.Fatal(err)
		}
		payload := strings.TrimSuffix(strings.TrimPrefix(string(line), "data: "), "\n\n")
		var decoded map[string]interface{}
		if err := json.Unmarshal([]byte(payload), &decoded); err != nil {
			t.Fatal(err)
		}
		got, ok := decoded["persistent"]
		if !ok {
			t.Fatalf("persistent=%v: field missing from SSE payload %s", persistent, payload)
		}
		if got != persistent {
			t.Fatalf("persistent = %v, want %v", got, persistent)
		}
	}
}

package main

import (
	"encoding/json"
	"testing"
)

func TestSafeFloat64Decoding(t *testing.T) {
	for _, test := range []struct {
		name  string
		input string
		want  SafeFloat64
	}{
		{"number", `10.5`, SafeFloat64{Value: 10.5, Valid: true}},
		{"quoted number", `"-2.5e2"`, SafeFloat64{Value: -250, Valid: true}},
		{"zero", `0`, SafeFloat64{Valid: true}},
		{"null", `null`, SafeFloat64{}},
		{"invalid string", `"unknown"`, SafeFloat64{}},
		{"wrong type", `{"size": 10}`, SafeFloat64{}},
		{"out of range", `"1e400"`, SafeFloat64{}},
	} {
		t.Run(test.name, func(t *testing.T) {
			got := SafeFloat64{Value: 42, Valid: true}
			if err := json.Unmarshal([]byte(test.input), &got); err != nil || got != test.want {
				t.Fatalf("decode %s = %+v, %v, want %+v", test.input, got, err, test.want)
			}
		})
	}
}

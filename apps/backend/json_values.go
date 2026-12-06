package main

import "encoding/json"

// SafeFloat64 decodes JSON numbers and quoted numbers. Its zero value is invalid.
// Null and malformed values leave Valid false without rejecting the payload.
type SafeFloat64 struct {
	Value float64
	Valid bool
}

func (f *SafeFloat64) UnmarshalJSON(data []byte) error {
	*f = SafeFloat64{}
	var number json.Number
	if err := json.Unmarshal(data, &number); err != nil {
		return nil
	}
	value, err := number.Float64()
	if err == nil {
		*f = SafeFloat64{Value: value, Valid: true}
	}
	return nil
}

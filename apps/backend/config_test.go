package main

import "testing"

func TestParseAddonConfig(t *testing.T) {
	for _, test := range []struct {
		segment string
		want    addonConfig
		ok      bool
	}{
		{"", addonConfig{maxResolution: 2160}, true},
		{"c=au", addonConfig{catalog: true, maxResolution: 2160}, true},
		{"q=fhd", addonConfig{maxResolution: 1080}, true},
		{"q=4k", addonConfig{maxResolution: 2160}, true},
		{"q=fhd&c=au", addonConfig{catalog: true, maxResolution: 1080}, true},
		{"catalog=au", addonConfig{}, false},
		{"c=us", addonConfig{}, false},
		{"q=1080p", addonConfig{}, false},
		{"q=fhd&q=4k", addonConfig{}, false},
		{"c=au&x=1", addonConfig{}, false},
		{"c=au;q=fhd", addonConfig{}, false},
		{"&", addonConfig{}, false},
	} {
		got, ok := parseAddonConfig(test.segment)
		if ok != test.ok || (ok && got != test.want) {
			t.Errorf("parseAddonConfig(%q) = %+v, %v; want %+v, %v", test.segment, got, ok, test.want, test.ok)
		}
	}
}

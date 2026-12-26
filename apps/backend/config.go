package main

import (
	"net/http"
	"net/url"
)

// addonConfig holds the options of the optional install URL segment, like
// /{key}/c=au&q=fhd/manifest.json.
type addonConfig struct {
	// catalog turns on the TMDB catalogs, search and title details.
	catalog bool
	// maxResolution is the tallest video height a stream may have.
	maxResolution int
}

var defaultAddonConfig = addonConfig{maxResolution: 2160}

var qualityOptions = map[string]int{"fhd": 1080, "4k": 2160}

// parseAddonConfig reads the config segment. Each key may appear once:
// c=au for catalogs and q=fhd or q=4k for the resolution cap.
func parseAddonConfig(segment string) (addonConfig, bool) {
	config := defaultAddonConfig
	if segment == "" {
		return config, true
	}
	values, err := url.ParseQuery(segment)
	if err != nil || len(values) == 0 {
		return config, false
	}
	for key, value := range values {
		if len(value) != 1 {
			return config, false
		}
		switch key {
		case "c":
			if value[0] != "au" {
				return config, false
			}
			config.catalog = true
		case "q":
			height, ok := qualityOptions[value[0]]
			if !ok {
				return config, false
			}
			config.maxResolution = height
		default:
			return config, false
		}
	}
	return config, true
}

// addonHandler serves an addon resource with the parsed install options.
type addonHandler func(http.ResponseWriter, *http.Request, addonConfig) error

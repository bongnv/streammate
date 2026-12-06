package main

import (
	"bytes"
	"context"
	"encoding/base32"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

type torznab struct {
	endpoint string
	fetch    fetcher
	apiKey   string
}

func (t torznab) byIMDb(ctx context.Context, target media, scope searchScope) ([]torrent, error) {
	params := url.Values{"t": {movie}, "imdbid": {target.ImdbCode[2:]}}
	if target.Kind == series {
		params.Set("t", "tvsearch")
		if (scope == seasonPack || scope == episodeSearch) && target.Season > 0 {
			params.Set("season", strconv.Itoa(target.Season))
		}
		if scope == episodeSearch && target.Episode > 0 {
			params.Set("ep", strconv.Itoa(target.Episode))
		}
	}
	return t.query(ctx, params)
}

func (t torznab) byKeyword(ctx context.Context, keyword string, _ media) ([]torrent, error) {
	return t.query(ctx, url.Values{"t": {"search"}, "q": {keyword}})
}

func (t torznab) query(ctx context.Context, params url.Values) ([]torrent, error) {
	params.Set("extended", "1")
	params.Set("o", "xml")
	if t.apiKey != "" {
		params.Set("apikey", t.apiKey)
	}
	body, err := t.fetch(ctx, t.endpoint, params)
	if err != nil {
		return nil, err
	}
	return parseTorznab(body)
}

func parseTorznab(body []byte) ([]torrent, error) {
	decoder := xml.NewDecoder(bytes.NewReader(body))
	// Some indexers emit literal ampersands in magnet URLs inside RSS attributes.
	decoder.Strict = false
	var out []torrent
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
		element, ok := token.(xml.StartElement)
		if !ok {
			continue
		}
		switch strings.ToLower(element.Name.Local) {
		case "error":
			if code := xmlAttribute(element, "code"); digits.MatchString(code) {
				return nil, fmt.Errorf("Torznab error %s", code)
			}
			return nil, errors.New("Torznab search failed")
		case "item":
			item, err := readTorznabItem(decoder)
			if err != nil {
				return nil, err
			}
			if item.Hash != "" && item.Name != "" {
				out = append(out, item)
			}
		}
	}
}

func readTorznabItem(decoder *xml.Decoder) (torrent, error) {
	text, attrs := make(map[string]string), make(map[string]string)
	var enclosureURL, enclosureSize string
	for {
		token, err := decoder.Token()
		if err != nil {
			return torrent{}, err
		}
		switch element := token.(type) {
		case xml.EndElement:
			name := text["title"]
			var hash string
			for _, value := range []string{
				attrs["infohash"], attrs["info_hash"], attrs["magneturl"], attrs["magneturi"], attrs["magnet"],
				text["guid"], text["link"], enclosureURL,
			} {
				hash = extractHash(value)
				if hash != "" {
					break
				}
			}
			var seeds int64
			for _, key := range []string{"seeders", "seeds", "seed"} {
				if n := parseInteger(attrs[key]); n > 0 {
					seeds = n
					break
				}
			}
			size := attrs["size"]
			if size == "" {
				size = enclosureSize
			}
			if size == "" {
				size = text["size"]
			}
			return torrent{hash, name, float64(parseInteger(size)), seeds}, nil
		case xml.StartElement:
			name := strings.ToLower(element.Name.Local)
			switch name {
			case "title", "guid", "link", "size":
				value, err := xmlText(decoder)
				if err != nil {
					return torrent{}, err
				}
				if _, exists := text[name]; !exists {
					text[name] = strings.TrimSpace(value)
				}
			default:
				if name == "attr" {
					key, value := xmlAttribute(element, "name"), xmlAttribute(element, "value")
					if key != "" && value != "" {
						attrs[strings.ToLower(key)] = value
					}
				}
				if name == "enclosure" && enclosureURL == "" {
					enclosureURL, enclosureSize = xmlAttribute(element, "url"), xmlAttribute(element, "length")
				}
				if err := decoder.Skip(); err != nil {
					return torrent{}, err
				}
			}
		}
	}
}

func xmlAttribute(element xml.StartElement, key string) string {
	for _, attr := range element.Attr {
		if strings.EqualFold(attr.Name.Local, key) {
			return attr.Value
		}
	}
	return ""
}

func xmlText(decoder *xml.Decoder) (string, error) {
	var text strings.Builder
	for depth := 1; depth > 0; {
		token, err := decoder.Token()
		if err != nil {
			return "", err
		}
		switch token := token.(type) {
		case xml.StartElement:
			depth++
		case xml.EndElement:
			depth--
		case xml.CharData:
			text.Write(token)
		}
	}
	return text.String(), nil
}

var (
	btihPattern  = regexp.MustCompile(`(?i)btih:([a-f0-9]{40}|[a-z2-7]{32})(?:\b|_)`)
	embeddedHash = regexp.MustCompile(`(?i)\b[a-f0-9]{40}\b`)
	base32Hash   = regexp.MustCompile(`(?i)^[a-z2-7]{32}$`)
)

func normalizeHash(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if hashPattern.MatchString(value) {
		return value
	}
	if base32Hash.MatchString(value) {
		bytes, err := base32.StdEncoding.DecodeString(strings.ToUpper(value))
		if err == nil {
			return hex.EncodeToString(bytes)
		}
	}
	return ""
}

func extractHash(value string) string {
	if decoded, err := url.PathUnescape(value); err == nil {
		value = decoded
	}
	if match := btihPattern.FindStringSubmatch(value); match != nil {
		return normalizeHash(match[1])
	}
	if match := embeddedHash.FindString(value); match != "" {
		return strings.ToLower(match)
	}
	return normalizeHash(value)
}

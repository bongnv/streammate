package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type upstream struct{ http *http.Client }

const userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

func (u *upstream) getJSON(ctx context.Context, endpoint string, params url.Values, destination any) error {
	return u.request(ctx, 8*time.Second, http.MethodGet, endpoint, params, nil, "", "", destination)
}

func (u *upstream) request(ctx context.Context, timeout time.Duration, method, endpoint string, params url.Values, body io.Reader, contentType, token string, destination any) error {
	target, err := url.Parse(endpoint)
	if err != nil {
		return errors.New("invalid upstream URL")
	}
	query := target.Query()
	for k, values := range params {
		for _, value := range values {
			query.Add(k, value)
		}
	}
	target.RawQuery = query.Encode()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, target.String(), body)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", userAgent)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := u.http.Do(req)
	if err != nil {
		var requestError *url.Error
		if errors.As(err, &requestError) {
			err = requestError.Err
		}
		return fmt.Errorf("%s request: %w", target.Host, err)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("%s returned HTTP %d", target.Host, res.StatusCode)
	}
	const maxResponse = 32 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err != nil {
		return fmt.Errorf("%s response: %w", target.Host, err)
	}
	if len(data) > maxResponse {
		return fmt.Errorf("%s response exceeded %d bytes", target.Host, maxResponse)
	}
	switch out := destination.(type) {
	case *[]byte:
		*out = data
	default:
		if err := json.Unmarshal(data, destination); err != nil {
			return fmt.Errorf("%s returned invalid JSON: %w", target.Host, err)
		}
	}
	return nil
}

type scraper struct {
	*upstream
	key  string
	gate chan struct{}
}

func (s *scraper) get(ctx context.Context, target string, destination any) error {
	if s.key == "" {
		return errors.New("SCRAPINGANT_API_KEY is required to use ScrapingAnt-backed providers")
	}
	select {
	case s.gate <- struct{}{}:
		defer func() { <-s.gate }()
	case <-ctx.Done():
		return ctx.Err()
	}
	return s.request(ctx, 10*time.Second, http.MethodGet, "https://api.scrapingant.com/v2/general",
		url.Values{"url": {target}, "x-api-key": {s.key}, "browser": {"false"}, "timeout": {"9"}},
		nil, "", "", destination)
}

func endpointWithQuery(endpoint string, params url.Values) string {
	if len(params) == 0 {
		return endpoint
	}
	var separator = "?"
	if strings.Contains(endpoint, "?") {
		separator = "&"
	}
	return endpoint + separator + params.Encode()
}

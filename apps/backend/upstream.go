package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type upstream struct{ http *http.Client }

type upstreamHTTPError struct {
	host       string
	status     int
	retryAfter time.Time
}

func (e *upstreamHTTPError) Error() string {
	return fmt.Sprintf("%s returned HTTP %d", e.host, e.status)
}

type fetcher func(context.Context, string, url.Values) ([]byte, error)

const userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

func (u *upstream) fetch(ctx context.Context, endpoint string, params url.Values) ([]byte, error) {
	var body []byte
	err := u.request(ctx, 8*time.Second, http.MethodGet, endpoint, params, nil, "", "", &body)
	return body, err
}

func fetchJSON(ctx context.Context, fetch fetcher, endpoint string, params url.Values, destination any) error {
	body, err := fetch(ctx, endpoint, params)
	if err != nil {
		return err
	}
	return json.Unmarshal(body, destination)
}

func upstreamURL(endpoint string, params url.Values) (*url.URL, error) {
	target, err := url.Parse(endpoint)
	if err != nil {
		return nil, errors.New("invalid upstream URL")
	}
	query := target.Query()
	for k, values := range params {
		query[k] = values
	}
	target.RawQuery = query.Encode()
	return target, nil
}

func (u *upstream) request(ctx context.Context, timeout time.Duration, method, endpoint string, params url.Values, body io.Reader, contentType, token string, destination any) error {
	target, err := upstreamURL(endpoint, params)
	if err != nil {
		return err
	}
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
		failure := &upstreamHTTPError{host: target.Host, status: res.StatusCode}
		if res.StatusCode == http.StatusTooManyRequests {
			failure.retryAfter = parseRetryAfter(res.Header.Get("Retry-After"), time.Now())
		}
		return failure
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

func newScrapingAntFetcher(client *upstream, key string) fetcher {
	key = strings.TrimSpace(key)
	gate := make(chan struct{}, 1)
	return func(ctx context.Context, endpoint string, params url.Values) ([]byte, error) {
		if key == "" {
			return nil, errors.New("SCRAPINGANT_API_KEY is required to use ScrapingAnt-backed providers")
		}
		target, err := upstreamURL(endpoint, params)
		if err != nil {
			return nil, err
		}
		select {
		case gate <- struct{}{}:
			defer func() { <-gate }()
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		var body []byte
		err = client.request(ctx, 10*time.Second, http.MethodGet, "https://api.scrapingant.com/v2/general",
			url.Values{"url": {target.String()}, "x-api-key": {key}, "browser": {"false"}, "timeout": {"9"}},
			nil, "", "", &body)
		return body, err
	}
}

func parseRetryAfter(value string, now time.Time) time.Time {
	if seconds, err := strconv.ParseUint(value, 10, 32); err == nil {
		return now.Add(time.Duration(seconds) * time.Second)
	}
	if date, err := http.ParseTime(value); err == nil {
		return date
	}
	return now.Add(time.Minute)
}

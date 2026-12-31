package main

import (
	"context"
	"sync"
	"time"
)

// The background client shares the interactive budget, including 429 cooldowns.
type tmdbPacer struct {
	mu                   sync.Mutex
	next, nextBackground time.Time
	interactive          int
}

func (p *tmdbPacer) pause(until time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if until.After(p.next) {
		p.next = until
	}
}

func (p *tmdbPacer) wait(ctx context.Context, background bool) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !background {
		p.interactive++
		defer func() { p.interactive-- }()
	}
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		now := time.Now()
		delay := p.next.Sub(now)
		if background {
			delay = max(delay, p.nextBackground.Sub(now))
			if p.interactive > 0 {
				delay = max(delay, time.Second/20)
			}
		}
		if delay <= 0 {
			p.next = now.Add(time.Second / 20)
			if background {
				p.nextBackground = now.Add(time.Second / 2)
			}
			return nil
		}
		p.mu.Unlock()
		select {
		case <-ctx.Done():
		case <-time.After(delay):
		}
		p.mu.Lock()
	}
}

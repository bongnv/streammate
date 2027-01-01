package main

import (
	"context"
	"fmt"
	"log"
	"slices"
	"sync"
	"time"
)

type searchScope int

const (
	wholeTitle searchScope = iota
	seasonPack
	episodeSearch
	movieSearch
)

type provider struct {
	name  string
	fetch func(context.Context, media, searchScope) ([]torrent, error)
}

type indexer struct {
	store     *storage
	providers imdbProviders
	ctx       context.Context
	cancel    context.CancelFunc
	stopped   chan struct{}

	mu      sync.Mutex
	wake    chan struct{}
	pending []*indexJob
	jobs    map[string]*indexJob
}

type indexJob struct {
	key     string
	target  media
	scope   searchScope
	done    chan struct{}
	running bool
	err     error
}

func newIndexer(ctx context.Context, store *storage, providers imdbProviders) *indexer {
	ctx, cancel := context.WithCancel(ctx)
	index := &indexer{
		store: store, providers: providers, ctx: ctx, cancel: cancel,
		stopped: make(chan struct{}), wake: make(chan struct{}, 1), jobs: make(map[string]*indexJob),
	}
	go index.run()
	return index
}

func (ix *indexer) close() {
	ix.cancel()
	<-ix.stopped
}

// ensureIndexed waits for the first write in each scope and queues stale scopes for refresh.
func (ix *indexer) ensureIndexed(ctx context.Context, target media) (bool, error) {
	scopes := []searchScope{wholeTitle, seasonPack, episodeSearch}
	if target.Kind == movie {
		scopes = []searchScope{movieSearch}
	}
	keys := make([]string, len(scopes))
	for i, scope := range scopes {
		keys[i] = indexKey(target, scope)
	}
	lastIndexed, err := ix.store.indexTimestamps(ctx, keys...)
	if err != nil {
		return false, err
	}

	var waiting []*indexJob
	var stale []int
	for i, key := range keys {
		stamp := lastIndexed[key]
		switch {
		case stamp.IsZero():
			waiting = append(waiting, ix.enqueue(key, target, scopes[i]))
		case !isFresh(stamp, target):
			stale = append(stale, i)
		}
	}
	// Queue this request's blocking jobs before its background refreshes.
	for _, i := range stale {
		ix.enqueue(keys[i], target, scopes[i])
	}
	var firstErr error
	for _, job := range waiting {
		select {
		case <-job.done:
			if firstErr == nil {
				firstErr = job.err
			}
		case <-ctx.Done():
			return false, ctx.Err()
		case <-ix.ctx.Done():
			return false, ix.ctx.Err()
		}
	}
	return len(waiting) == 0 && len(stale) == 0, firstErr
}

func indexKey(target media, scope searchScope) string {
	switch scope {
	case seasonPack:
		return fmt.Sprintf("%d:%d", target.ImdbID, target.Season)
	case episodeSearch:
		return fmt.Sprintf("%d:%d:%d", target.ImdbID, target.Season, target.Episode)
	default:
		return fmt.Sprint(target.ImdbID)
	}
}

func isFresh(stamp time.Time, target media) bool {
	lifetime := 24 * time.Hour
	if target.Episode > 0 {
		lifetime = 4 * time.Hour
	}
	return time.Since(stamp) < lifetime
}

func (ix *indexer) enqueue(key string, target media, scope searchScope) *indexJob {
	ix.mu.Lock()
	defer ix.mu.Unlock()
	if job, found := ix.jobs[key]; found {
		if !job.running {
			job.target, job.scope = target, scope
		}
		return job
	}
	job := &indexJob{key: key, target: target, scope: scope, done: make(chan struct{})}
	ix.jobs[key] = job
	ix.pending = append(ix.pending, job)
	select {
	case ix.wake <- struct{}{}:
	default:
	}
	return job
}

func (ix *indexer) run() {
	defer close(ix.stopped)
	for ix.ctx.Err() == nil {
		ix.mu.Lock()
		if len(ix.pending) == 0 {
			ix.mu.Unlock()
			select {
			case <-ix.wake:
			case <-ix.ctx.Done():
			}
			continue
		}
		job := ix.pending[0]
		ix.pending[0] = nil
		ix.pending = ix.pending[1:]
		job.running = true
		ix.mu.Unlock()

		job.err = ix.refresh(job)
		if job.err != nil && ix.ctx.Err() == nil {
			log.Printf("refresh index %s: %v", job.key, job.err)
		}
		ix.mu.Lock()
		delete(ix.jobs, job.key)
		close(job.done)
		ix.mu.Unlock()
	}
}

func (ix *indexer) refresh(job *indexJob) error {
	ctx, target := ix.ctx, job.target
	lastIndexed, err := ix.store.indexTimestamps(ctx, job.key)
	if err != nil || isFresh(lastIndexed[job.key], target) {
		return err
	}
	providers := ix.providers[job.scope]
	tasks := make([]searchTask, 0, len(providers))
	for _, p := range providers {
		tasks = append(tasks, searchTask{p.name, func() ([]torrent, error) {
			return p.fetch(ctx, target, job.scope)
		}})
	}
	results := mergeDiscoveredTorrents(parallelSearch(target.ImdbCode, tasks))
	if err := ix.store.index(ctx, job.key, target.ImdbID, results, time.Now()); err != nil {
		return fmt.Errorf("persist index: %w", err)
	}
	return nil
}

func mergeDiscoveredTorrents(results []torrent) []torrent {
	positions := make(map[string]int, len(results))
	out := make([]torrent, 0, len(results))
	for _, item := range results {
		item.Hash = normalizeHash(item.Hash)
		if item.Hash == "" || item.Name == "" {
			continue
		}
		if index, found := positions[item.Hash]; found {
			old := &out[index]
			old.Seeds = min(max(old.Seeds, item.Seeds), 999)
			old.Size = max(old.Size, item.Size)
			if len(item.Name) >= len(old.Name) {
				old.Name = item.Name
			}
			continue
		}
		positions[item.Hash] = len(out)
		out = append(out, item)
	}
	return slices.DeleteFunc(out, func(t torrent) bool { return t.Size < minFileSize })
}

type searchTask struct {
	name  string
	fetch func() ([]torrent, error)
}

func parallelSearch(imdb string, tasks []searchTask) []torrent {
	var wg sync.WaitGroup
	results := make([][]torrent, len(tasks))
	for i, task := range tasks {
		wg.Go(func() {
			torrents, err := task.fetch()
			if err != nil {
				log.Printf("%s search for %s: %v", task.name, imdb, err)
			}
			results[i] = torrents
		})
	}
	wg.Wait()
	var out []torrent
	for _, result := range results {
		out = append(out, result...)
	}
	return out
}

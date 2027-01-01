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
	result  []candidate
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

func (ix *indexer) candidates(ctx context.Context, target media) ([]candidate, bool, error) {
	if target.Kind == movie {
		return ix.search(ctx, target, movieSearch)
	}
	var wg sync.WaitGroup
	var results [3]struct {
		items []candidate
		fresh bool
		err   error
	}
	for scope := wholeTitle; scope <= episodeSearch; scope++ {
		wg.Go(func() {
			r := &results[scope]
			r.items, r.fresh, r.err = ix.search(ctx, target, scope)
		})
	}
	wg.Wait()
	var all []candidate
	fresh := true
	for _, result := range results {
		if result.err != nil {
			return nil, false, result.err
		}
		all = append(all, result.items...)
		fresh = fresh && result.fresh
	}
	return all, fresh, nil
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

func (ix *indexer) search(ctx context.Context, target media, scope searchScope) ([]candidate, bool, error) {
	key := indexKey(target, scope)
	lastIndexed, err := ix.store.lastIndexed(ctx, key)
	if err != nil {
		return nil, false, err
	}
	rows, err := ix.store.listTorrents(ctx, target.ImdbID, false)
	if err != nil {
		return nil, false, err
	}
	existing := enrichIndexed(rows, target)
	if isFresh(lastIndexed, target) {
		return existing, true, nil
	}
	job := ix.enqueue(key, target, scope)
	if !lastIndexed.IsZero() {
		return existing, false, nil
	}
	select {
	case <-job.done:
		// Each waiter owns its result slice. The completed job is read-only.
		return append(append([]candidate(nil), job.result...), existing...), false, job.err
	case <-ctx.Done():
		return nil, false, ctx.Err()
	case <-ix.ctx.Done():
		return nil, false, ix.ctx.Err()
	}
}

func enrichIndexed(rows []indexedTorrent, target media) []candidate {
	out := make([]candidate, 0, len(rows))
	for _, t := range rows {
		m := parseTorrentName(t.Name).metadata
		// Once inspected, saved assignments supersede episode hints in the torrent name.
		if t.HasFiles && !metadataMatches(m, target) {
			m.SeasonFrom, m.SeasonTo, m.EpisodeFrom, m.EpisodeTo = 0, 0, 0, 0
		}
		out = append(out, candidate{t.torrent, m, t.LastCachedAt.Int64})
	}
	return out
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

		job.result, job.err = ix.refresh(job)
		if job.err != nil && ix.ctx.Err() == nil {
			log.Printf("refresh index %s: %v", job.key, job.err)
		}
		ix.mu.Lock()
		delete(ix.jobs, job.key)
		close(job.done)
		ix.mu.Unlock()
	}
}

func (ix *indexer) refresh(job *indexJob) ([]candidate, error) {
	ctx, target := ix.ctx, job.target
	last, err := ix.store.lastIndexed(ctx, job.key)
	if err != nil {
		return nil, err
	}
	if isFresh(last, target) {
		rows, err := ix.store.listTorrents(ctx, target.ImdbID, false)
		return enrichIndexed(rows, target), err
	}
	providers := ix.providers[job.scope]
	tasks := make([]searchTask, 0, len(providers))
	for _, p := range providers {
		tasks = append(tasks, searchTask{p.name, func() ([]torrent, error) {
			return p.fetch(ctx, target, job.scope)
		}})
	}
	results := parallelSearch(target.ImdbCode, tasks)
	items := make([]candidate, 0, len(results))
	for _, result := range results {
		result.Hash = normalizeHash(result.Hash)
		if result.Hash != "" && result.Name != "" {
			items = append(items, candidate{torrent: result, metadata: parseTorrentName(result.Name).metadata})
		}
	}
	items = mergeCandidates(items)
	torrents := make([]torrent, 0, len(items))
	for _, item := range items {
		torrents = append(torrents, item.torrent)
	}
	if err := ix.store.index(ctx, job.key, target.ImdbID, torrents, time.Now()); err != nil {
		log.Printf("persist index %s: %v", job.key, err)
	}
	hashes := make([]string, len(items))
	for i, item := range items {
		hashes[i] = item.Hash
	}
	priorities, err := ix.store.probePriorities(ctx, target, hashes, time.Now())
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(items, func(item candidate) bool { return priorities[item.Hash] == probeSkip }), nil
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

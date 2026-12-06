package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const torBoxURL = "https://api.torbox.app/v1/api/torrents/"

var errDownloading = errors.New("torrent is still downloading")

type torBox struct {
	*upstream
	store     *storage
	token     string
	lifecycle context.Context

	accountMu      sync.Mutex
	account        []accountTorrent
	accountTime    time.Time
	accountLoading *accountLoad

	addMu  sync.Mutex
	adding map[string]chan struct{}
}

type accountLoad struct {
	done     chan struct{}
	torrents []accountTorrent
	err      error
}

type cachedFile struct {
	ID   int64   `json:"id"`
	Name string  `json:"name"`
	Size float64 `json:"size"`
}

type accountTorrent struct {
	ID       int64        `json:"id"`
	Hash     string       `json:"hash"`
	Name     string       `json:"name"`
	Size     float64      `json:"size"`
	State    string       `json:"download_state"`
	Finished bool         `json:"download_finished"`
	Present  bool         `json:"download_present"`
	Files    []cachedFile `json:"files"`
}

func torBoxRequest[T any](ctx context.Context, box *torBox, method, endpoint string, query url.Values, body io.Reader, contentType string) (T, error) {
	var response struct {
		Success bool `json:"success"`
		Data    *T   `json:"data"`
	}
	var empty T
	if box.token == "" {
		return empty, errors.New("TORBOX_API_TOKEN is required to use TorBox")
	}
	if err := box.request(ctx, 10*time.Second, method, torBoxURL+endpoint, query, body, contentType, box.token, &response); err != nil {
		return empty, err
	}
	if !response.Success {
		return empty, fmt.Errorf("TorBox %s failed", endpoint)
	}
	if response.Data == nil {
		if endpoint == "controltorrent" {
			return empty, nil
		}
		return empty, fmt.Errorf("TorBox %s returned no data", endpoint)
	}
	return *response.Data, nil
}

func (b *torBox) myTorrents(ctx context.Context) ([]accountTorrent, error) {
	b.accountMu.Lock()
	if time.Since(b.accountTime) < 24*time.Hour {
		torrents := b.account
		b.accountMu.Unlock()
		return torrents, nil
	}
	load := b.accountLoading
	if load == nil {
		load = &accountLoad{done: make(chan struct{})}
		b.accountLoading = load
		lifecycle := b.lifecycle
		if lifecycle == nil {
			lifecycle = context.WithoutCancel(ctx)
		}
		go b.refreshAccount(lifecycle, load)
	}
	b.accountMu.Unlock()

	select {
	case <-load.done:
		return load.torrents, load.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (b *torBox) cachedTorrents(ctx context.Context) ([]torrent, error) {
	account, err := b.myTorrents(ctx)
	out := make([]torrent, 0, len(account))
	for _, row := range account {
		out = append(out, torrent{row.Hash, row.Name, row.Size, 1})
	}
	return out, err
}

func (b *torBox) refreshAccount(ctx context.Context, load *accountLoad) {
	torrents, expired, err := b.fetchAccount(ctx)
	b.accountMu.Lock()
	load.torrents, load.err = torrents, err
	if b.accountLoading == load {
		b.accountLoading = nil
		if err == nil {
			b.account, b.accountTime = torrents, time.Now()
		}
	}
	close(load.done)
	b.accountMu.Unlock()

	if len(expired) > 0 {
		cleanup, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		for _, id := range expired {
			if cleanup.Err() != nil {
				break
			}
			b.deleteTorrent(cleanup, id)
		}
	}
}

func (b *torBox) fetchAccount(ctx context.Context) ([]accountTorrent, []int64, error) {
	var torrents []accountTorrent
	var expired []int64
	const pageSize = 200
	for offset := 0; ; offset += pageSize {
		items, err := torBoxRequest[[]accountTorrent](ctx, b, http.MethodGet, "mylist",
			url.Values{"limit": {strconv.Itoa(pageSize)}, "offset": {strconv.Itoa(offset)}, "bypass_cache": {"true"}}, nil, "")
		if err != nil {
			return nil, expired, err
		}
		for _, item := range items {
			item.Hash = strings.ToLower(item.Hash)
			if item.Finished && !item.Present {
				expired = append(expired, item.ID)
			} else {
				torrents = append(torrents, item)
			}
		}
		if len(items) < pageSize {
			return torrents, expired, nil
		}
	}
}

func (b *torBox) invalidateAccount() {
	b.accountMu.Lock()
	b.accountTime = time.Time{}
	b.accountLoading = nil
	b.accountMu.Unlock()
}

func (b *torBox) deleteTorrent(ctx context.Context, id int64) {
	body := strings.NewReader(fmt.Sprintf(`{"torrent_id":%d,"operation":"delete"}`, id))
	if _, err := torBoxRequest[any](ctx, b, http.MethodPost, "controltorrent", nil, body, "application/json"); err != nil {
		log.Printf("delete expired TorBox torrent %d: %v", id, err)
	}
}

func (b *torBox) torrentInfo(ctx context.Context, id int64) (accountTorrent, error) {
	item, err := torBoxRequest[accountTorrent](ctx, b, http.MethodGet, "mylist",
		url.Values{"id": {strconv.FormatInt(id, 10)}, "bypass_cache": {"true"}}, nil, "")
	if err == nil && (item.ID == 0 || item.Hash == "") {
		err = errors.New("TorBox returned incomplete torrent info")
	}
	return item, err
}

// Only one request can look up and add a particular hash at a time.
func (b *torBox) lockTorrent(ctx context.Context, hash string) (func(), error) {
	for ctx.Err() == nil {
		b.addMu.Lock()
		active, busy := b.adding[hash]
		if !busy {
			active = make(chan struct{})
			if b.adding == nil {
				b.adding = make(map[string]chan struct{})
			}
			b.adding[hash] = active
			b.addMu.Unlock()
			return func() {
				b.addMu.Lock()
				delete(b.adding, hash)
				close(active)
				b.addMu.Unlock()
			}, nil
		}
		b.addMu.Unlock()
		select {
		case <-active:
		case <-ctx.Done():
		}
	}
	return nil, ctx.Err()
}

func (b *torBox) ensureTorrent(ctx context.Context, hash string) (accountTorrent, bool, error) {
	release, err := b.lockTorrent(ctx, hash)
	if err != nil {
		return accountTorrent{}, false, err
	}
	defer release()
	torrents, err := b.myTorrents(ctx)
	if err != nil {
		return accountTorrent{}, false, err
	}
	for _, item := range torrents {
		if item.Hash != hash {
			continue
		}
		if !item.Finished {
			item, err = b.torrentInfo(ctx, item.ID)
			if err == nil && item.Finished {
				b.invalidateAccount()
			}
		}
		return item, true, err
	}
	var form = url.Values{"magnet": {"magnet:?xt=urn:btih:" + hash}, "allow_zip": {"false"}, "seed": {"3"}}
	type createdTorrent struct {
		ID int64 `json:"torrent_id"`
	}
	result, err := torBoxRequest[createdTorrent](ctx, b, http.MethodPost, "createtorrent", nil, strings.NewReader(form.Encode()), "application/x-www-form-urlencoded")
	b.invalidateAccount()
	if err != nil {
		return accountTorrent{}, false, err
	}
	if result.ID == 0 {
		return accountTorrent{}, false, errors.New("TorBox returned no torrent ID")
	}
	item, err := b.torrentInfo(ctx, result.ID)
	return item, false, err
}

func (b *torBox) download(ctx context.Context, hash string, season, episode int) (string, error) {
	item, _, err := b.ensureTorrent(ctx, hash)
	if err != nil {
		return "", err
	}
	if !item.Finished {
		return "", errDownloading
	}
	if !item.Present {
		b.deleteTorrent(ctx, item.ID)
		b.invalidateAccount()
		return "", errors.New("torrent isn't ready for downloading")
	}
	file := selectFile(item.Files, season, episode)
	if file == nil {
		return "", errors.New("torrent has no file for streaming")
	}
	link, err := torBoxRequest[string](ctx, b, http.MethodGet, "requestdl", url.Values{
		"zip_link": {"false"}, "torrent_file": {"false"}, "token": {b.token},
		"torrent_id": {strconv.FormatInt(item.ID, 10)}, "file_id": {strconv.FormatInt(file.ID, 10)},
	}, nil, "")
	if err != nil {
		return "", err
	}
	target, err := url.Parse(link)
	if err != nil || target.Host == "" || (target.Scheme != "http" && target.Scheme != "https") {
		return "", errors.New("TorBox returned an invalid download link")
	}
	return link, nil
}

func (b *torBox) cachedFiles(ctx context.Context, hashes []string) (map[string][]cachedFile, error) {
	type cachedItem struct {
		Hash  string       `json:"hash"`
		Files []cachedFile `json:"files"`
	}
	items, err := torBoxRequest[[]cachedItem](ctx, b, http.MethodGet, "checkcached",
		url.Values{"hash": hashes, "format": {"list"}, "list_files": {"true"}}, nil, "")
	cache := make(map[string][]cachedFile, len(items))
	var cachedHashes []string
	for _, item := range items {
		if len(item.Files) > 0 {
			hash := strings.ToLower(item.Hash)
			cache[hash] = item.Files
			cachedHashes = append(cachedHashes, hash)
		}
	}
	if err == nil && b.store != nil {
		if err := b.store.markCached(ctx, cachedHashes); err != nil {
			log.Printf("record TorBox cache hits: %v", err)
		}
	}
	return cache, err
}

var (
	fullEpisodeTags = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(?:\b|_)S(\d{1,2})E(\d{1,3})(?:\b|_)`),
		regexp.MustCompile(`(?i)\b(\d{1,2})[-x](\d{1,3})\b`),
		regexp.MustCompile(`(?i)\bSeason\s+(\d{1,2})\s+Episode\s+(\d{1,3})\b`),
	}
	episodeTag     = regexp.MustCompile(`(?i)(?:\b|_)E(\d{1,3})(?:\b|_)`)
	seasonTag      = regexp.MustCompile(`(?i)(?:\b|_)S(\d{1,2})(?:\b|_)`)
	videoExtension = regexp.MustCompile(`(?i)(?:mkv|mk3d|mp4|m4v|mov|avi)$`)
)

func episodeNumbers(name string) (season, episode int, found bool) {
	for _, pattern := range fullEpisodeTags {
		if match := pattern.FindStringSubmatch(name); match != nil {
			return integer(match[1]), integer(match[2]), true
		}
	}
	if match := episodeTag.FindStringSubmatch(name); match != nil {
		season := 1
		if s := seasonTag.FindStringSubmatch(name); s != nil {
			season = integer(s[1])
		}
		return season, integer(match[1]), true
	}
	return 0, 0, false
}

func selectFile(files []cachedFile, season, episode int) *cachedFile {
	largest := func(match func(string) bool) *cachedFile {
		var best *cachedFile
		for i := range files {
			file := &files[i]
			if videoExtension.MatchString(file.Name) && match(file.Name) && (best == nil || best.Size < file.Size) {
				best = file
			}
		}
		return best
	}
	if season == 0 && episode == 0 {
		return largest(func(string) bool { return true })
	}
	tagSeen := false
	exact := largest(func(name string) bool {
		s, e, found := episodeNumbers(name)
		tagSeen = tagSeen || found
		return found && season == s && episode == e
	})
	if exact != nil || tagSeen {
		return exact
	}
	for _, pattern := range []string{
		fmt.Sprintf(`\b(?:%d|%02d)%02d\b`, season, season, episode),
		fmt.Sprintf(`\b(?:%d|%02d)\b.*\b(?:%d|%02d)\b`, season, season, episode, episode),
		fmt.Sprintf(`\b(?:%d|%02d)\b`, episode, episode),
	} {
		if best := largest(regexp.MustCompile(pattern).MatchString); best != nil {
			return best
		}
	}
	return nil
}

type streamCandidate struct {
	candidate
	file       cachedFile
	downloaded bool
}

type streamItem struct {
	URL   string      `json:"url"`
	Name  string      `json:"name"`
	Title string      `json:"title"`
	Hints streamHints `json:"behaviorHints"`
}

type streamHints struct {
	Filename   string  `json:"filename"`
	BingeGroup string  `json:"bingeGroup"`
	VideoSize  float64 `json:"videoSize"`
}

func qualityBucket(m metadata) int {
	if m.Resolution < 2160 {
		return 2
	}
	if m.Color > 0 {
		return 0
	}
	return 1
}

func (b *torBox) streams(ctx context.Context, baseURL string, target media, items []candidate) ([]streamItem, error) {
	var remaining [3][]candidate
	for _, item := range items {
		bucket := qualityBucket(item.metadata)
		remaining[bucket] = append(remaining[bucket], item)
	}
	for _, bucket := range remaining {
		slices.SortStableFunc(bucket, func(a, b candidate) int { return compareCandidate(a, b, target.Kind) })
	}

	const batchSize = 40
	var counts [3]int
	var streams []streamCandidate
	var downloaded map[string]bool
	for range 3 {
		hdrCount := min(counts[0], 10)
		fourKCount := hdrCount + min(counts[1], 15-hdrCount)
		totalCount := fourKCount + min(counts[2], 20-fourKCount)
		missingHDR, missing4K, missingTotal := 10-hdrCount, 15-fourKCount, 20-totalCount
		if missingTotal == 0 && (missingHDR == 0 || len(remaining[0]) == 0) &&
			(missing4K == 0 || len(remaining[0])+len(remaining[1]) == 0) {
			break
		}
		limits := [3]int{missingHDR, max(missingHDR, missing4K), max(missingHDR, missing4K, missingTotal)}
		batch := make([]candidate, 0, batchSize)
		hashes := make([]string, 0, batchSize)
		for bucket, slots := range limits {
			count := min(len(remaining[bucket]), max(0, slots*2-len(batch)))
			for _, item := range remaining[bucket][:count] {
				batch = append(batch, item)
				hashes = append(hashes, item.Hash)
			}
			remaining[bucket] = remaining[bucket][count:]
		}
		if len(batch) == 0 {
			break
		}
		cached, err := b.cachedFiles(ctx, hashes)
		if err != nil {
			log.Printf("check TorBox cache: %v", err)
			continue
		}
		for _, item := range batch {
			file := selectFile(cached[item.Hash], target.Season, target.Episode)
			if file == nil || file.Size < minFileSize || file.Size > maxFileSize {
				continue
			}
			if downloaded == nil {
				torrents, err := b.myTorrents(ctx)
				if err != nil {
					return nil, err
				}
				downloaded = make(map[string]bool, len(torrents))
				for _, t := range torrents {
					downloaded[t.Hash] = true
				}
			}
			meta := parseMetadata(file.Name)
			item.Color = max(item.Color, meta.Color)
			item.Source = max(item.Source, meta.Source)
			item.Codec = max(item.Codec, meta.Codec)
			item.Resolution = max(item.Resolution, meta.Resolution)
			counts[qualityBucket(item.metadata)]++
			streams = append(streams, streamCandidate{item, *file, downloaded[item.Hash]})
		}
	}
	// Preserve quality-bucket order for equivalent streams.
	slices.SortStableFunc(streams, func(a, b streamCandidate) int {
		return cmp.Compare(qualityBucket(a.metadata), qualityBucket(b.metadata))
	})
	slices.SortStableFunc(streams, func(a, b streamCandidate) int {
		if a.downloaded != b.downloaded {
			if a.downloaded {
				return -1
			}
			return 1
		}
		if quality := compareQuality(a.metadata, b.metadata, target.Kind); quality != 0 {
			return quality
		}
		return cmp.Compare(b.file.Size, a.file.Size)
	})
	out := make([]streamItem, 0, len(streams))
	for _, item := range streams {
		if metadataMatches(item.metadata, target) {
			out = append(out, toStreamItem(baseURL, target, item))
		}
	}
	return out, nil
}

func toStreamItem(baseURL string, target media, item streamCandidate) streamItem {
	name := "[⚡]"
	if item.downloaded {
		name = "[⭐]"
	}
	switch item.Resolution {
	case 2160:
		name += " 4K"
	case 0:
	default:
		name += fmt.Sprintf(" %dp", item.Resolution)
	}
	switch item.Color {
	case 1:
		name += " HDR"
	case 2:
		name += " DV"
	}
	bingeGroup := "silverscreen"
	if target.Kind == series {
		bingeGroup += "|" + item.Hash
	}
	title := item.file.Name
	if raw := []rune(title); len(raw) > 150 {
		title = string(raw[:50]) + "..." + string(raw[len(raw)-97:])
	}
	title += "\n" + formatSize(item.file.Size)
	if source := map[int]string{sourceHDTV: "HDTV", sourceDVD: "DVD", sourceWeb: "Web", sourceBluray: "Blu-ray"}[item.Source]; source != "" {
		title += " | " + source
	}
	if item.Codec == 2 {
		title += " | x264"
	} else if item.Codec == 3 {
		title += " | x265"
	}
	return streamItem{
		URL:  fmt.Sprintf("%s/download/%s/%d:%d", baseURL, item.Hash, target.Season, target.Episode),
		Name: name, Title: title,
		Hints: streamHints{path.Base(item.file.Name), bingeGroup, item.file.Size},
	}
}

func formatSize(size float64) string {
	switch {
	case size < 1<<20:
		return fmt.Sprintf("%.2fKB", size/(1<<10))
	case size < 1<<30:
		return fmt.Sprintf("%.2fMB", size/(1<<20))
	default:
		return fmt.Sprintf("%.2fGB", size/(1<<30))
	}
}

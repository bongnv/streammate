package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"path"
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
	matcher   *movieMatcher
	token     string
	lifecycle context.Context

	accountMu      sync.Mutex
	account        *accountLoad
	accountTime    time.Time
	accountLoading *accountLoad

	addMu  sync.Mutex
	adding map[string]chan struct{}
}

type accountLoad struct {
	done     chan struct{}
	torrents []accountTorrent
	err      error
	expired  []int64
	cleanup  sync.Once
}

type cachedFile struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	Size int64  `json:"size"`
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
	load, err := b.accountSnapshot(ctx)
	if load != nil && len(load.expired) != 0 {
		load.cleanup.Do(func() { go b.cleanupExpired(b.accountContext(ctx), load.expired) })
	}
	if err != nil {
		return nil, err
	}
	return load.torrents, nil
}

func (b *torBox) accountContext(ctx context.Context) context.Context {
	if b.lifecycle != nil {
		return b.lifecycle
	}
	return context.WithoutCancel(ctx)
}

// Reading a snapshot does not run the playback and download cleanup.
func (b *torBox) accountSnapshot(ctx context.Context) (*accountLoad, error) {
	b.accountMu.Lock()
	if time.Since(b.accountTime) < 24*time.Hour {
		load := b.account
		b.accountMu.Unlock()
		return load, nil
	}
	load := b.accountLoading
	if load == nil {
		load = &accountLoad{done: make(chan struct{})}
		b.accountLoading = load
		go b.refreshAccount(b.accountContext(ctx), load)
	}
	b.accountMu.Unlock()

	select {
	case <-load.done:
		return load, load.err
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
	load.torrents, load.expired, load.err = torrents, expired, err
	if b.accountLoading == load {
		b.accountLoading = nil
		if err == nil {
			b.account, b.accountTime = load, time.Now()
		}
	}
	close(load.done)
	b.accountMu.Unlock()
}

func (b *torBox) cleanupExpired(ctx context.Context, expired []int64) {
	cleanup, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for _, id := range expired {
		if cleanup.Err() != nil {
			return
		}
		b.deleteExpiredTorrent(cleanup, id)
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

func (b *torBox) deleteTorrent(ctx context.Context, id int64) error {
	if id <= 0 {
		return errors.New("TorBox returned an invalid torrent ID")
	}
	body := strings.NewReader(fmt.Sprintf(`{"torrent_id":%d,"operation":"delete"}`, id))
	_, err := torBoxRequest[any](ctx, b, http.MethodPost, "controltorrent", nil, body, "application/json")
	return err
}

func (b *torBox) deleteExpiredTorrent(ctx context.Context, id int64) {
	if err := b.deleteTorrent(ctx, id); err != nil {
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

// Serialize account changes for a particular hash.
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

func (b *torBox) removeTorrent(ctx context.Context, hash string) error {
	release, err := b.lockTorrent(ctx, hash)
	if err != nil {
		return err
	}
	defer release()
	// Use a fresh account list before a destructive action. Expired and missing entries count as absent.
	defer b.invalidateAccount()
	torrents, _, err := b.fetchAccount(ctx)
	if err != nil {
		return err
	}
	for _, item := range torrents {
		if item.Hash == hash {
			return b.deleteTorrent(ctx, item.ID)
		}
	}
	return nil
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

func (b *torBox) download(ctx context.Context, hash string, id int64, target media) (string, error) {
	selected, err := b.store.playbackFile(ctx, hash, id, target)
	if err != nil {
		return "", err
	}
	target.ImdbID = selected.ImdbID
	item, _, err := b.ensureTorrent(ctx, hash)
	if err != nil {
		return "", err
	}
	if !item.Finished {
		return "", errDownloading
	}
	if !item.Present {
		b.deleteExpiredTorrent(ctx, item.ID)
		b.invalidateAccount()
		return "", errors.New("torrent isn't ready for downloading")
	}
	if item.ID <= 0 || !strings.EqualFold(item.Hash, hash) {
		return "", errNoAssignment
	}
	file, ok := identifyFiles(item.Files, true)[selected.key()]
	if !ok {
		return "", errNoAssignment
	}
	link, err := torBoxRequest[string](ctx, b, http.MethodGet, "requestdl", url.Values{
		"zip_link": {"false"}, "torrent_file": {"false"}, "token": {b.token},
		"torrent_id": {strconv.FormatInt(item.ID, 10)}, "file_id": {strconv.FormatInt(file.ID, 10)},
	}, nil, "")
	if err != nil {
		return "", err
	}
	destination, err := url.Parse(link)
	if err != nil || destination.Host == "" || (destination.Scheme != "http" && destination.Scheme != "https") {
		return "", errors.New("TorBox returned an invalid download link")
	}
	// A portal edit or archive can land while TorBox is generating the link.
	valid, err := b.store.stillAssigned(ctx, hash, selected.ID, target)
	if err != nil {
		return "", err
	}
	if !valid {
		return "", errNoAssignment
	}
	return link, nil
}

// A bad optional total must not discard the file list or other cache hits.
type torrentBytes int64

func (n *torrentBytes) UnmarshalJSON(raw []byte) error {
	size, err := strconv.ParseInt(string(raw), 10, 64)
	if err == nil && size > 0 {
		*n = torrentBytes(size)
	}
	return nil
}

func (f *cachedFile) UnmarshalJSON(raw []byte) error {
	var dto struct {
		ID   *int64 `json:"id"`
		Name string `json:"name"`
		Size int64  `json:"size"`
	}
	if err := json.Unmarshal(raw, &dto); err != nil {
		return err
	}
	*f = cachedFile{ID: -1, Name: dto.Name, Size: dto.Size}
	if dto.ID != nil {
		f.ID = *dto.ID
	}
	return nil
}

func (b *torBox) cachedFiles(ctx context.Context, hashes []string) (map[string][]cachedFile, error) {
	type cachedItem struct {
		Size  torrentBytes `json:"size"`
		Hash  string       `json:"hash"`
		Files []cachedFile `json:"files"`
	}
	items, err := torBoxRequest[[]cachedItem](ctx, b, http.MethodGet, "checkcached",
		url.Values{"hash": hashes, "format": {"list"}, "list_files": {"true"}}, nil, "")
	cache := make(map[string][]cachedFile, len(items))
	totals := map[string]int64{}
	var cachedHashes []string
	for _, item := range items {
		// Some cache hits provide a total before the file list is available.
		if len(item.Files) > 0 || item.Size > 0 {
			hash := strings.ToLower(item.Hash)
			if !slices.Contains(hashes, hash) {
				continue
			}
			totals[hash] = int64(item.Size)
			cache[hash] = item.Files
			cachedHashes = append(cachedHashes, hash)
		}
	}
	if err == nil && b.store != nil {
		if err := b.store.markChecked(ctx, hashes, cachedHashes, totals); err != nil {
			log.Printf("record TorBox cache check: %v", err)
		}
	}
	return cache, err
}

type streamCandidate struct {
	candidate
	file       cachedFile
	fileID     int64
	downloaded bool
}

type streamItem struct {
	URL   string      `json:"url"`
	Name  string      `json:"name"`
	Title string      `json:"title"`
	Hints streamHints `json:"behaviorHints"`
}

type streamHints struct {
	Filename   string `json:"filename"`
	BingeGroup string `json:"bingeGroup"`
	VideoSize  int64  `json:"videoSize"`
}

const (
	// streamTarget is how many cached streams end the cache checks early.
	streamTarget     = 10
	cacheBatchSize   = 40
	cacheBatchRounds = 3
)

// Fill the next batch in rank order, using current assignments and cooldowns.
func (s *storage) nextProbeBatch(ctx context.Context, target media, remaining []candidate) ([]candidate, []candidate, error) {
	now := time.Now()
	batch := make([]candidate, 0, cacheBatchSize)
	for len(remaining) > 0 && len(batch) < cacheBatchSize {
		chunk := remaining[:min(len(remaining), cacheBatchSize)]
		hashes := make([]string, len(chunk))
		for i, c := range chunk {
			hashes[i] = c.Hash
		}
		skip, err := s.skippedProbes(ctx, target, hashes, now)
		if err != nil {
			return nil, nil, err
		}
		for _, c := range chunk {
			remaining = remaining[1:]
			if !skip[c.Hash] {
				batch = append(batch, c)
				if len(batch) == cacheBatchSize {
					break
				}
			}
		}
	}
	return batch, remaining, nil
}

func resolutionTier(resolution int) int {
	switch {
	case resolution > 1440:
		return 3
	case resolution > 1080:
		return 2
	case resolution > 720:
		return 1
	default:
		return 0
	}
}

// streams checks the best candidates at or below maxResolution against the
// TorBox cache and returns every cached hit from the checked batches.
func (b *torBox) streams(ctx context.Context, baseURL string, target media, maxResolution int, items []candidate) ([]streamItem, bool, error) {
	pending, err := b.store.pendingForTitle(ctx, target.ImdbID)
	if err != nil {
		return nil, false, err
	}
	remaining := slices.DeleteFunc(slices.Clone(items), func(c candidate) bool { return c.Resolution > maxResolution })
	slices.SortStableFunc(remaining, func(a, b candidate) int { return compareCandidate(a, b, target.Kind) })

	var streams []streamCandidate
	var downloaded map[string]bool
	for round := 0; round < cacheBatchRounds && len(streams) < streamTarget && len(remaining) > 0; round++ {
		var batch []candidate
		batch, remaining, err = b.store.nextProbeBatch(ctx, target, remaining)
		if err != nil {
			return nil, false, err
		}
		if len(batch) == 0 {
			break
		}
		hashes := make([]string, len(batch))
		for i, c := range batch {
			hashes[i] = c.Hash
		}
		cached, err := b.cachedFiles(ctx, hashes)
		if err != nil {
			log.Printf("check TorBox cache: %v", err)
			continue
		}
		for _, original := range batch {
			cachedFiles := cached[original.Hash]
			current := identifyFiles(cachedFiles, false)
			if len(current) == 0 {
				continue
			}
			files, err := b.store.inventory(ctx, original.Hash, target, cachedFiles)
			if err != nil {
				return nil, false, err
			}
			for _, saved := range files {
				if saved.pending() {
					pending = true
					b.matcher.wake()
				}
				file, ok := current[saved.key()]
				if !ok || !saved.matches(target) {
					continue
				}
				item := forPlayback(original, file)
				// The file name can reveal a resolution the torrent name did not.
				if item.Resolution > maxResolution {
					continue
				}
				if downloaded == nil {
					torrents, err := b.myTorrents(ctx)
					if err != nil {
						return nil, false, err
					}
					downloaded = make(map[string]bool, len(torrents))
					for _, t := range torrents {
						downloaded[t.Hash] = true
					}
				}
				streams = append(streams, streamCandidate{item, file, saved.ID, downloaded[item.Hash]})
			}
		}
	}
	slices.SortStableFunc(streams, func(a, b streamCandidate) int {
		if tier := cmp.Compare(resolutionTier(b.Resolution), resolutionTier(a.Resolution)); tier != 0 {
			return tier
		}
		if a.downloaded != b.downloaded {
			if a.downloaded {
				return -1
			}
			return 1
		}
		if format := compareHDRAndCodec(a.metadata, b.metadata); format != 0 {
			return format
		}
		// A known release group outranks a series pack that covers more
		// episodes.
		if namedA, namedB := a.Group != "", b.Group != ""; namedA != namedB {
			if namedA {
				return -1
			}
			return 1
		}
		return cmp.Or(
			comparePack(a.metadata, b.metadata, target.Kind),
			cmp.Compare(b.Seeds, a.Seeds),
			cmp.Compare(b.file.Size, a.file.Size),
		)
	})
	out := make([]streamItem, 0, len(streams))
	for _, item := range streams {
		valid, err := b.store.stillAssigned(ctx, item.Hash, item.fileID, target)
		if err != nil {
			return nil, false, err
		}
		if valid && metadataMatches(item.metadata, target) {
			out = append(out, toStreamItem(baseURL, target, item))
		}
	}
	return out, pending, nil
}

// Keep each edition independent. File metadata wins over the torrent name.
func forPlayback(item candidate, file cachedFile) candidate {
	meta := parseTorrentFilePath(file.Name).metadata
	item.Is3D = item.Is3D || meta.Is3D
	item.Color = cmp.Or(meta.Color, item.Color)
	item.Source = cmp.Or(meta.Source, item.Source)
	item.Codec = cmp.Or(meta.Codec, item.Codec)
	item.Resolution = cmp.Or(meta.Resolution, item.Resolution)
	// Audio and group are not ranked, so the played file's values win
	// and the torrent name's are the fallback. Atmos from either name
	// counts unless the file names a different codec.
	if meta.Audio != audioUnknown && meta.Audio != item.Audio {
		item.Audio, item.Atmos = meta.Audio, meta.Atmos
	} else {
		item.Atmos = item.Atmos || meta.Atmos
	}
	item.Group = cmp.Or(meta.Group, item.Group)
	return item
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
	if details := streamDetails(item.metadata); details != "" {
		title += "\n" + details
	}
	code := fmt.Sprintf("tt%07d", target.ImdbID)
	if target.Kind == series {
		code += fmt.Sprintf(":%d:%d", target.Season, target.Episode)
	}
	return streamItem{
		URL:  fmt.Sprintf("%s/download/%s/%s/%s/%d", baseURL, item.Hash, target.Kind, code, item.fileID),
		Name: name, Title: title,
		Hints: streamHints{path.Base(item.file.Name), bingeGroup, item.file.Size},
	}
}

// streamDetails lists a stream's source, codec, audio and release group.
func streamDetails(m metadata) string {
	var details []string
	if source := map[int]string{sourceHDTV: "HDTV", sourceDVD: "DVD", sourceWeb: "Web", sourceBluray: "Blu-ray"}[m.Source]; source != "" {
		details = append(details, source)
	}
	if codec := map[int]string{2: "x264", 3: "x265"}[m.Codec]; codec != "" {
		details = append(details, codec)
	}
	if audio := audioLabel(m.Audio, m.Atmos); audio != "" {
		details = append(details, audio)
	}
	if m.Group != "" {
		details = append(details, shortGroup(m.Group))
	}
	return strings.Join(details, " | ")
}

// shortGroup keeps the first 10 characters of a long group name and adds
// "...". Names of up to 13 characters stay whole, since cutting them would
// not make them shorter.
func shortGroup(group string) string {
	if raw := []rune(group); len(raw) > 13 {
		return string(raw[:10]) + "..."
	}
	return group
}

func audioLabel(audio int, atmos bool) string {
	label := map[int]string{
		audioAAC: "AAC", audioOpus: "Opus", audioDD: "DD", audioDDPlus: "DD+", audioDTS: "DTS",
		audioFLAC: "FLAC", audioDTSHD: "DTS-HD", audioTrueHD: "TrueHD", audioDTSX: "DTS-X",
	}[audio]
	if atmos {
		label = strings.TrimSpace(label + " Atmos")
	}
	return label
}

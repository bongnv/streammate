package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
)

type httpError struct {
	status  int
	message string
}

func (e *httpError) Error() string { return e.message }

func problem(status int, message string) error { return &httpError{status, message} }

type handler func(http.ResponseWriter, *http.Request) error

type server struct {
	store         *storage
	index         *indexer
	torbox        *torBox
	tmdb          *tmdbClient
	baseURL       string
	keys, origins map[string]bool
	development   bool
}

func (s *server) routes() http.Handler {
	router := chi.NewRouter()
	router.Use(routeAdminPrefix, middleware.GetHead)
	missing := func(w http.ResponseWriter, _ *http.Request) { notFound(w) }
	router.NotFound(missing)
	router.MethodNotAllowed(missing)
	router.Get("/health", send(func(w http.ResponseWriter, _ *http.Request) error {
		writeJSON(w, 200, map[string]string{"status": "ok"})
		return nil
	}))
	router.Route("/api", func(api chi.Router) {
		api.Use(s.adminMiddleware)
		api.Get("/imdb/{code}", send(s.lookupImdb))
		api.Get("/torrents", send(s.list))
		api.Post("/torrents", send(s.create))
		api.Get("/torrents/{hash}/files", send(s.adminHash(s.files)))
		api.Put("/torrents/{hash}/files", send(s.adminHash(s.editFiles)))
		api.Post("/torrents/{hash}/files/reprocess", send(s.adminHash(s.reprocessFiles)))
		api.Get("/torrents/{hash}", send(s.adminHash(s.get)))
		api.Put("/torrents/{hash}", send(s.adminHash(s.update)))
		api.Post("/torrents/{hash}/archive", send(s.adminHash(s.archive)))
		api.Post("/torrents/{hash}/restore", send(s.adminHash(s.restore)))
		api.Post("/torrents/{hash}/reset-cooldown", send(s.adminHash(s.resetCooldown)))
		api.Post("/torrents/{hash}/cache", send(s.adminHash(s.cache)))
	})
	router.Route("/{key}", func(addon chi.Router) {
		addon.Use(addonCORS)
		addon.Get("/manifest.json", send(s.addon(false, s.manifest)))
		addon.Get("/stream/{kind}/{file}", send(s.addon(false, s.stream)))
		addon.Get("/download/{hash}/{kind:movie|series}/{media}/{id}", send(s.addon(false, s.download)))
		addon.Get("/download/{hash}/{episode}", send(s.addon(false, s.download)))
		// The optional config segment, like /{key}/c=au&q=fhd/manifest.json, sets the install options.
		addon.Route("/{config}", func(config chi.Router) {
			config.Get("/manifest.json", send(s.addon(false, s.manifest)))
			config.Get("/stream/{kind}/{file}", send(s.addon(false, s.stream)))
			config.Get("/catalog/{kind}/{file}", send(s.catalogRoute(s.catalog)))
			config.Get("/catalog/{kind}/{catalog}/{extra}", send(s.catalogRoute(s.catalog)))
			config.Get("/meta/{kind}/{file}", send(s.metaRoute(s.meta)))
		})
	})
	return router
}

func send(run handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := run(w, r); err != nil {
			writeError(w, err)
		}
	}
}

func routeAdminPrefix(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Keep the reserved API segment in its router even if a client encodes it.
		if raw := r.URL.RawPath; raw != "" {
			segment, tail, hasTail := strings.Cut(strings.TrimPrefix(raw, "/"), "/")
			if decoded, err := url.PathUnescape(segment); err == nil && decoded == "api" {
				path := "/api"
				if hasTail {
					path += "/" + tail
				}
				chi.RouteContext(r.Context()).RoutePath = path
			}
		}
		next.ServeHTTP(w, r)
	})
}

func routeParam(r *http.Request, name string) string {
	value := chi.URLParam(r, name)
	if r.URL.RawPath != "" {
		if decoded, err := url.PathUnescape(value); err == nil {
			return decoded
		}
	}
	return value
}

func (s *server) adminMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Vary", "Origin")
		if origin := r.Header.Get("Origin"); s.origins[origin] {
			w.Header().Set("Access-Control-Allow-Origin", origin)
		}
		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Allow-Methods", "GET,POST,PUT,OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization,Content-Type")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if err := s.authenticate(r); err != nil {
			writeError(w, err)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func addonCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Allow-Methods", "GET,HEAD,OPTIONS")
			if headers := r.Header.Get("Access-Control-Request-Headers"); headers != "" {
				w.Header().Set("Access-Control-Allow-Headers", headers)
				w.Header().Add("Vary", "Access-Control-Request-Headers")
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func notFound(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/plain; charset=UTF-8")
	w.WriteHeader(404)
	fmt.Fprint(w, "404 Not Found")
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(data); err != nil {
		log.Printf("write response: %v", err)
	}
}

func writeError(w http.ResponseWriter, err error) {
	var failure *httpError
	if !errors.As(err, &failure) {
		log.Printf("request failed: %v", err)
		failure = &httpError{500, "Internal Server Error"}
	}
	writeJSON(w, failure.status, map[string]string{"message": failure.message})
}

func (s *server) authenticate(r *http.Request) error {
	header := r.Header.Get("Authorization")
	if header == "" {
		return problem(401, "Missing bearer token")
	}
	key, ok := strings.CutPrefix(header, "Bearer ")
	if !ok {
		return problem(401, "Malformed bearer token")
	}
	if !s.keys[strings.TrimSpace(key)] {
		return problem(403, "Invalid bearer token")
	}
	return nil
}

// addon checks an addon request and passes its install options to run.
// Catalog and meta resources set needsCatalog, so they need c=au.
func (s *server) addon(needsCatalog bool, run addonHandler) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		// Reject unregistered resources before authenticating the path.
		config, ok := parseAddonConfig(routeParam(r, "config"))
		if !ok || (needsCatalog && !config.catalog) {
			notFound(w)
			return nil
		}
		if file := routeParam(r, "file"); file != "" &&
			((routeParam(r, "kind") != movie && routeParam(r, "kind") != series) ||
				strings.Contains(file, "/") || len(file) <= len(".json") || !strings.HasSuffix(file, ".json")) {
			notFound(w)
			return nil
		}
		if episode := routeParam(r, "episode"); episode != "" {
			season, number, ok := strings.Cut(episode, ":")
			if !ok || !digits.MatchString(season) || !digits.MatchString(number) || !hashPattern.MatchString(routeParam(r, "hash")) {
				notFound(w)
				return nil
			}
		}
		if !s.development && !s.keys[routeParam(r, "key")] {
			return problem(403, "Invalid secret key")
		}
		return run(w, r, config)
	}
}

func (s *server) manifest(w http.ResponseWriter, _ *http.Request, config addonConfig) error {
	kinds := []string{movie, series}
	prefixes := []string{"tt"}
	catalogs := []map[string]any{}
	resources := []map[string]any{{"name": "stream", "types": kinds, "idPrefixes": prefixes}}
	if config.catalog {
		catalogs = manifestCatalogs()
		resources = append(resources,
			map[string]any{"name": "catalog", "types": kinds},
			map[string]any{"name": "meta", "types": kinds, "idPrefixes": prefixes})
	}
	writeJSON(w, 200, map[string]any{
		"id": "stremio.addon.streammate", "name": "Stream Mate",
		"description": "An addon for streaming movies and shows in Stremio", "version": addonVersion,
		"idPrefixes": prefixes, "types": kinds, "catalogs": catalogs,
		"behaviorHints": map[string]bool{"configurable": false, "configurationRequired": false},
		"resources":     resources,
	})
	return nil
}

func (s *server) stream(w http.ResponseWriter, r *http.Request, config addonConfig) error {
	ctx := r.Context()
	target, err := parseMedia(routeParam(r, "kind"), strings.TrimSuffix(routeParam(r, "file"), ".json"))
	if err != nil {
		return err
	}
	fresh, err := s.index.ensureIndexed(ctx, target)
	if err != nil {
		return err
	}
	rows, err := s.store.listTorrents(ctx, target.ImdbID, false)
	if err != nil {
		return err
	}
	candidates := candidatesFromIndex(rows, target)
	baseURL := s.baseURL + "/" + url.PathEscape(routeParam(r, "key"))
	streams, pending, err := s.torbox.streams(ctx, baseURL, target, config.maxResolution, candidates)
	if err != nil {
		return err
	}
	if pending {
		w.Header().Set("Cache-Control", "no-store")
	}
	shouldCache := !pending && fresh && len(streams) > 0
	if shouldCache {
		w.Header().Set("Cache-Control", "public, max-age=14400, stale-if-error=604800")
	}
	writeJSON(w, 200, struct {
		Streams     []streamItem `json:"streams"`
		ShouldCache bool         `json:"shouldCache"`
	}{streams, shouldCache})
	return nil
}

func (s *server) download(w http.ResponseWriter, r *http.Request, _ addonConfig) error {
	if r.Method == http.MethodHead {
		return problem(405, "Not Allowed")
	}
	w.Header().Set("Cache-Control", "no-store")
	hash, err := adminHash(routeParam(r, "hash"))
	if err != nil {
		return err
	}
	var target media
	var id int64
	if kind := routeParam(r, "kind"); kind != "" {
		id, err = strconv.ParseInt(routeParam(r, "id"), 10, 64)
		if err != nil || id <= 0 {
			return problem(400, "Invalid file ID")
		}
		target, err = parseMedia(kind, routeParam(r, "media"))
	} else {
		target, err = parseMedia(series, "tt0:"+routeParam(r, "episode"))
		if target.Season == 0 && target.Episode == 0 {
			target.Kind = movie
		}
	}
	if err != nil {
		return err
	}
	link, err := s.torbox.download(r.Context(), hash, id, target)
	if errors.Is(err, errDownloading) {
		link = "https://torrentio.strem.fun/videos/downloading_v2.mp4"
	} else if err != nil {
		log.Printf("generate link for %s: %v", routeParam(r, "hash"), err)
		link = "https://torrentio.strem.fun/videos/failed_unexpected_v2.mp4"
	}
	w.Header().Set("Location", link)
	w.WriteHeader(http.StatusFound)
	return nil
}

type torrentDTO struct {
	FallbackCount int      `json:"fallbackCount,omitempty"`
	Related       []string `json:"relatedImdbCodes,omitempty"`
	Hash          string   `json:"hash"`
	Name          string   `json:"name"`
	Size          float64  `json:"size"`
	Seeders       int64    `json:"seeders"`
	ImdbCode      string   `json:"imdbCode"`
	Archived      bool     `json:"archived"`
	UpdatedAt     string   `json:"updatedAt"`
	LastCachedAt  string   `json:"lastCachedAt,omitempty"`
}

const isoMillis = "2006-01-02T15:04:05.000Z"

func adminImdbCode(id int64) string {
	if id == 0 {
		return "0"
	}
	return fmt.Sprintf("tt%07d", id)
}

func toDTO(t indexedTorrent) torrentDTO {
	dto := torrentDTO{
		FallbackCount: t.FallbackCount,
		Hash:          t.Hash, Name: t.Name, Size: t.Size, Seeders: t.Seeds,
		ImdbCode: adminImdbCode(t.ImdbID), Archived: t.Archived,
		UpdatedAt: time.UnixMilli(t.UpdatedAt).UTC().Format(isoMillis),
	}
	if t.LastCachedAt.Valid {
		dto.LastCachedAt = time.UnixMilli(t.LastCachedAt.Int64).UTC().Format(isoMillis)
	}
	return dto
}

func adminImdb(value any) (int64, error) {
	text, _ := value.(string)
	code := strings.TrimSpace(text)
	if code == "0" {
		return 0, nil
	}
	if imdbPattern.MatchString(code) {
		if id, err := strconv.ParseInt(code[2:], 10, 64); err == nil {
			return id, nil
		}
	}
	return 0, problem(400, "Invalid IMDb code")
}

func adminHash(value any) (string, error) {
	text, _ := value.(string)
	hash := strings.ToLower(strings.TrimSpace(text))
	if !hashPattern.MatchString(hash) {
		return "", problem(400, "Invalid torrent hash")
	}
	return hash, nil
}

func (s *server) adminHash(run func(http.ResponseWriter, *http.Request, string) error) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		hash, err := adminHash(routeParam(r, "hash"))
		if err != nil {
			return err
		}
		return run(w, r, hash)
	}
}

func (s *server) list(w http.ResponseWriter, r *http.Request) error {
	query := r.URL.Query()
	var rows []indexedTorrent
	var err error
	if query.Has("needsReview") {
		if query.Get("needsReview") != "true" || query.Has("imdbCode") {
			return problem(400, "Use needsReview=true without an IMDb code")
		}
		rows, err = s.store.reviewTorrents(r.Context())
	} else {
		if query.Get("imdbCode") == "" {
			return problem(400, "Missing IMDb code")
		}
		id, parseErr := adminImdb(query.Get("imdbCode"))
		if parseErr != nil {
			return parseErr
		}
		rows, err = s.store.listTorrents(r.Context(), id, true)
	}
	if err != nil {
		return err
	}
	writeJSON(w, 200, torrentsDTO(rows))
	return nil
}

func (s *server) get(w http.ResponseWriter, r *http.Request, hash string) error {
	t, err := s.store.findTorrent(r.Context(), hash)
	if err != nil {
		return err
	}
	return s.writeTorrent(w, r, 200, t)
}

func readPayload(w http.ResponseWriter, r *http.Request) (any, error) {
	var payload any
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.UseNumber()
	if decoder.Decode(&payload) != nil {
		return nil, problem(400, "Invalid JSON body")
	}
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return nil, problem(400, "Invalid JSON body")
	}
	return payload, nil
}

func parseTorrentInput(payload any, hash string) (indexedTorrent, error) {
	t := indexedTorrent{}
	input, ok := payload.(map[string]any)
	if !ok {
		return t, problem(400, "Invalid torrent payload")
	}
	if value, found := input["hash"]; found || hash == "" {
		bodyHash, err := adminHash(value)
		if err != nil {
			return t, err
		}
		if hash != "" && hash != bodyHash {
			return t, problem(400, "Hash in body does not match route hash")
		}
		hash = bodyHash
	}
	t.Hash = hash
	name, _ := input["name"].(string)
	t.Name = strings.TrimSpace(name)
	if t.Name == "" {
		return t, problem(400, "Invalid torrent name")
	}
	size, _ := input["size"].(json.Number)
	bytes, err := size.Float64()
	if err != nil || bytes < 0 || math.IsNaN(bytes) || math.IsInf(bytes, 0) {
		return t, problem(400, "Invalid torrent size")
	}
	t.Size = bytes
	seeders, _ := input["seeders"].(json.Number)
	seeds, err := seeders.Float64()
	if err != nil || seeds < 0 || seeds >= math.Exp2(63) || math.Trunc(seeds) != seeds {
		return t, problem(400, "Invalid torrent seeders")
	}
	t.Seeds = int64(seeds)
	t.ImdbID, err = adminImdb(input["imdbCode"])
	t.UpdatedAt = time.Now().UnixMilli()
	return t, err
}

func (s *server) create(w http.ResponseWriter, r *http.Request) error {
	payload, err := readPayload(w, r)
	if err != nil {
		return err
	}
	t, err := parseTorrentInput(payload, "")
	if err != nil {
		return err
	}
	saved, err := s.store.createTorrent(r.Context(), t)
	if err != nil {
		return err
	}
	return s.writeTorrent(w, r, 201, saved)
}

func (s *server) update(w http.ResponseWriter, r *http.Request, hash string) error {
	payload, err := readPayload(w, r)
	if err != nil {
		return err
	}
	if _, err := s.store.findTorrent(r.Context(), hash); err != nil {
		return err
	}
	t, err := parseTorrentInput(payload, hash)
	if err != nil {
		return err
	}
	saved, err := s.store.updateTorrent(r.Context(), t)
	if err != nil {
		return err
	}
	return s.writeTorrent(w, r, 200, saved)
}

func (s *server) archive(w http.ResponseWriter, r *http.Request, hash string) error {
	t, err := s.store.archiveTorrent(r.Context(), hash)
	if err != nil {
		return err
	}
	return s.writeTorrent(w, r, 200, t)
}

func (s *server) restore(w http.ResponseWriter, r *http.Request, hash string) error {
	var id int64
	if r.ContentLength != 0 {
		payload, err := readPayload(w, r)
		if err != nil {
			return err
		}
		input, ok := payload.(map[string]any)
		if !ok || len(input) != 1 {
			return problem(400, "Expected an IMDb code")
		}
		id, err = adminImdb(input["imdbCode"])
		if err != nil || id == 0 {
			return problem(400, "Invalid IMDb code")
		}
	}
	t, err := s.store.restoreTorrent(r.Context(), hash, id)
	if err != nil {
		return err
	}
	if s.torbox != nil {
		s.torbox.matcher.wake()
	}
	return s.writeTorrent(w, r, 200, t)
}

func (s *server) resetCooldown(w http.ResponseWriter, r *http.Request, hash string) error {
	if err := s.store.resetCooldown(r.Context(), hash); err != nil {
		return err
	}
	return s.get(w, r, hash)
}

func (s *server) cache(w http.ResponseWriter, r *http.Request, hash string) error {
	t, exists, err := s.torbox.ensureTorrent(r.Context(), hash)
	if err != nil {
		return err
	}
	if err := s.store.resetCooldown(r.Context(), hash); err != nil {
		return err
	}
	writeJSON(w, 200, struct {
		Hash         string  `json:"hash"`
		ID           int64   `json:"torrentId"`
		Name         string  `json:"name"`
		Size         float64 `json:"size"`
		State        string  `json:"downloadState"`
		Finished     bool    `json:"downloadFinished"`
		Present      bool    `json:"downloadPresent"`
		AlreadyAdded bool    `json:"alreadyAdded"`
	}{strings.ToLower(t.Hash), t.ID, t.Name, t.Size, t.State, t.Finished, t.Present, exists})
	return nil
}

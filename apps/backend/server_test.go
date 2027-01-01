package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	testHash   = "0123456789abcdef0123456789abcdef01234567"
	testOrigin = "https://admin.example"
)

func TestAdminReadsAndUpdatesTorrents(t *testing.T) {
	store := testStore(t, ":memory:")
	_, err := store.db.Exec(`
		INSERT INTO indexed_torrent (hash, imdb_id, name, size, seeders, updated_at, last_cached_at)
		VALUES (?, 1234, 'Original release', 123.5, 5, 1700000000000, 1700000001000);
		INSERT INTO indexed_imdb VALUES ('1234', 1700000000000);
	`, testHash)
	if err != nil {
		t.Fatal(err)
	}
	stamps, err := store.indexTimestamps(t.Context(), "1234")
	if err != nil || stamps["1234"].UnixMilli() != 1700000000000 {
		t.Fatalf("original index marker = %v, %v", stamps, err)
	}
	app := &server{store: store, keys: configSet("secret, second", false), origins: configSet(testOrigin+"/", true)}
	handler := app.routes()
	base := "/api/torrents"
	hashPath := base + "/" + strings.ToUpper(testHash)
	if res := request(t, handler, "OPTIONS", base, "", "", 204); res.Header().Get("Access-Control-Allow-Origin") != testOrigin {
		t.Fatalf("preflight headers = %v", res.Header())
	}
	for _, test := range []struct {
		token   string
		status  int
		message string
	}{
		{"", 401, "Missing bearer token"},
		{"Basic secret", 401, "Malformed bearer token"},
		{"Bearer other", 403, "Invalid bearer token"},
	} {
		res := request(t, handler, "GET", base, test.token, "", test.status)
		if message := decode[map[string]string](t, res)["message"]; message != test.message {
			t.Errorf("authorization message = %q, want %q", message, test.message)
		}
	}
	const auth = "Bearer second"
	encoded := request(t, handler, "GET", "/%61pi/torrents?imdbCode=tt1234", "", "", 401)
	if encoded.Header().Get("Access-Control-Allow-Origin") != testOrigin {
		t.Fatalf("encoded API path used incorrect CORS: %v", encoded.Header())
	}
	original := decode[torrentDTO](t, request(t, handler, "GET", hashPath, auth, "", 200))
	if original.Hash != testHash || original.ImdbCode != "tt0001234" || original.Size != 123.5 ||
		original.UpdatedAt != "2023-11-14T22:13:20.000Z" || original.LastCachedAt != "2023-11-14T22:13:21.000Z" {
		t.Fatalf("original row = %+v", original)
	}
	input := `{"name":" New release ","size":234.5,"seeders":9,"imdbCode":"tt1234"}`
	request(t, handler, "POST", base, auth, "null", 400)
	request(t, handler, "PUT", hashPath, auth, `{"hash":null}`, 400)
	updated := decode[torrentDTO](t, request(t, handler, "PUT", hashPath, auth, input, 200))
	if updated.Name != "New release" || updated.Seeders != 9 || updated.LastCachedAt != original.LastCachedAt {
		t.Fatalf("updated row = %+v", updated)
	}
	second := strings.Repeat("b", 40)
	created := decode[torrentDTO](t, request(t, handler, "POST", base, auth,
		fmt.Sprintf(`{"hash":%q,"name":"Release","size":321,"seeders":17,"imdbCode":"tt1234"}`, second), 201))
	list := decode[[]torrentDTO](t, request(t, handler, "GET", base+"?imdbCode=tt1234", auth, "", 200))
	if len(list) != 2 || list[0].Hash != created.Hash || list[1].Hash != testHash {
		t.Fatalf("sorted list = %+v", list)
	}
	archived := decode[torrentDTO](t, request(t, handler, "POST", hashPath+"/archive", auth, "", 200))
	if !archived.Archived || archived.ImdbCode != original.ImdbCode || archived.LastCachedAt != original.LastCachedAt {
		t.Fatalf("archived row = %+v", archived)
	}
	list = decode[[]torrentDTO](t, request(t, handler, "GET", base+"?imdbCode=tt1234", auth, "", 200))
	if len(list) != 2 || !list[1].Archived {
		t.Fatalf("archived torrent missing from portal: %+v", list)
	}
	edited := decode[torrentDTO](t, request(t, handler, "PUT", hashPath, auth, input, 200))
	if !edited.Archived {
		t.Fatal("editing restored an archive")
	}
	request(t, handler, "POST", hashPath+"/restore", "", "", 401)
	request(t, handler, "POST", hashPath+"/restore", auth, `{"imdbCode":"tt1111"}`, 400)
	restored := decode[torrentDTO](t, request(t, handler, "POST", hashPath+"/restore", auth, "", 200))
	if restored.Archived || restored.ImdbCode != original.ImdbCode || restored.LastCachedAt != original.LastCachedAt {
		t.Fatalf("restored row = %+v", restored)
	}
	empty := request(t, handler, "GET", base+"?imdbCode=tt98765", auth, "", 200)
	if strings.TrimSpace(empty.Body.String()) != "[]" {
		t.Fatalf("empty list = %s", empty.Body)
	}
}

func TestAddonStreamAndDownloadContracts(t *testing.T) {
	store := testStore(t, ":memory:")
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/mylist":
			return 200, fmt.Sprintf(`{"success":true,"data":[{"id":34,"hash":%q,"name":"Example","size":700000000,"download_state":"cached","download_finished":true,"download_present":true,"files":[{"id":1,"name":"Example S01/E20.mkv","size":700000000},{"id":2,"name":"Example S01/E02 2160p DV HEVC.mkv","size":500000000}]}]}`, testHash)
		case "/v1/api/torrents/checkcached":
			if got := r.URL.Query()["hash"]; len(got) != 1 || got[0] != testHash {
				t.Errorf("cache query = %v", r.URL.Query())
			}
			return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"files":[{"id":1,"name":"Example S01/E20.mkv","size":700000000},{"id":2,"name":"Example S01/E02 2160p DV HEVC.mkv","size":500000000}]}]}`, testHash)
		case "/v1/api/torrents/requestdl":
			query := r.URL.Query()
			if query.Get("file_id") != "2" || query.Get("torrent_id") != "34" || query.Get("token") != "box-token" {
				t.Errorf("download query = %v", query)
			}
			return 200, `{"success":true,"data":"https://media.example/file"}`
		default:
			t.Errorf("unexpected upstream request %s", r.URL.Redacted())
			return 500, "{}"
		}
	})
	now := time.Now()
	for _, key := range []string{"1234", "1234:1", "1234:1:2"} {
		rows := []torrent{{testHash, "Example 2024 S01 1080p WEB-DL", 1000000000, 3}}
		if err := store.index(t.Context(), key, 1234, rows, now); err != nil {
			t.Fatal(err)
		}
	}
	index := newIndexer(t.Context(), store, nil)
	t.Cleanup(index.close)
	app := &server{
		store: store, index: index,
		torbox: &torBox{upstream: client, store: store, token: "box-token"},
		keys:   configSet("secret", false), baseURL: "https://addon.example",
	}
	handler := app.routes()
	request(t, handler, "GET", "/health", "", "", 200)
	request(t, handler, "GET", "/wrong/manifest.json", "", "", 403)
	manifest := request(t, handler, "GET", "/secret/manifest.json", "", "", 200)
	if got := manifest.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("addon CORS = %q", got)
	}
	request(t, handler, "GET", "/secret/stream/series/tt0001234.json", "", "", 400)
	request(t, handler, "GET", "/secret/stream/series/tmdb:tv:42:1:2.json", "", "", 400)
	request(t, handler, "GET", "/secret/stream/unsupported/tt0001234.json", "", "", 404)
	streams := request(t, handler, "GET", "/secret/stream/series/tt0001234:1:2.json", "", "", 200)
	if got := streams.Header().Get("Cache-Control"); got != "public, max-age=14400, stale-if-error=604800" {
		t.Errorf("stream cache control = %q", got)
	}
	result := decode[struct {
		Streams     []streamItem
		ShouldCache bool
	}](t, streams)
	wantPath := "/secret/download/" + testHash + "/series/tt0001234:1:2/2"
	if !result.ShouldCache || len(result.Streams) != 1 {
		t.Fatalf("streams = %+v", result)
	}
	item := result.Streams[0]
	if item.URL != "https://addon.example"+wantPath || item.Name != "[⭐] 4K DV" ||
		item.Hints.BingeGroup != "silverscreen|"+testHash || item.Hints.Filename != "E02 2160p DV HEVC.mkv" {
		t.Errorf("stream = %+v", item)
	}
	// The cached file is 2160p, so the fhd cap leaves no streams.
	capped := decode[struct{ Streams []streamItem }](t, request(t, handler, "GET", "/secret/q=fhd/stream/series/tt0001234:1:2.json", "", "", 200))
	if len(capped.Streams) != 0 {
		t.Errorf("fhd streams = %+v", capped.Streams)
	}
	request(t, handler, "HEAD", wantPath, "", "", 405)
	redirect := request(t, handler, "GET", wantPath, "", "", 302)
	if redirect.Header().Get("Location") != "https://media.example/file" ||
		redirect.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("download headers = %v", redirect.Header())
	}
	missing := request(t, handler, "GET", "/secret/download/"+testHash+"/1:3", "", "", 302)
	if !strings.HasSuffix(missing.Header().Get("Location"), "/failed_unexpected_v2.mp4") {
		t.Errorf("missing episode redirect = %v", missing.Header())
	}
	cached := decode[map[string]any](t, request(t, handler, "POST", "/api/torrents/"+testHash+"/cache", "Bearer secret", "", 200))
	if cached["alreadyAdded"] != true || cached["downloadPresent"] != true {
		t.Errorf("cache action = %v", cached)
	}
	record, err := store.findTorrent(t.Context(), testHash)
	if err != nil || !record.LastCachedAt.Valid {
		t.Errorf("cache marker = %+v, %v", record.LastCachedAt, err)
	}
}

func testStore(t *testing.T, file string) *storage {
	t.Helper()
	s, err := openStorage("sqlite:" + file)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.db.Close() })
	return s
}

func request(t *testing.T, h http.Handler, method, path, token, body string, want int) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Origin", testOrigin)
	if token != "" {
		req.Header.Set("Authorization", token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if got := rec.Code; got != want {
		t.Fatalf("%s %s = %d, want %d: %s", method, path, got, want, rec.Body)
	}
	return rec
}

func decode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var result T
	if err := json.NewDecoder(rec.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	return result
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func testUpstream(f func(*http.Request) (int, string)) *upstream {
	return &upstream{http: &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		status, body := f(req)
		return httptestResult(status, body), nil
	})}}
}

func httptestResult(status int, body string) *http.Response {
	w := httptest.NewRecorder()
	w.WriteHeader(status)
	fmt.Fprint(w, body)
	return w.Result()
}

func TestDevelopmentModeStillRequiresAdminBearer(t *testing.T) {
	app := &server{keys: configSet("secret", false), development: true}
	handler := app.routes()
	request(t, handler, "GET", "/dev-key/manifest.json", "", "", 200)
	preflight := request(t, handler, "OPTIONS", "/dev-key/manifest.json", "", "", 204)
	if preflight.Header().Get("Access-Control-Allow-Methods") != "GET,HEAD,OPTIONS" {
		t.Fatalf("addon preflight headers = %v", preflight.Header())
	}
	request(t, handler, "GET", "/api/torrents?imdbCode=tt0001234", "", "", 401)
}

func TestRestoreLegacyArchive(t *testing.T) {
	file := filepath.Join(t.TempDir(), "archive.db")
	store := testStore(t, file)
	_, err := store.db.Exec(`INSERT INTO indexed_torrent (hash, imdb_id, name, size, seeders, updated_at, last_cached_at, archived)
		VALUES (?, 0, 'Legacy', 300, 8, 0, 1234, 1)`, testHash)
	if err != nil {
		t.Fatal(err)
	}
	h := (&server{store: store, keys: configSet("secret", false), origins: configSet(testOrigin, true)}).routes()
	const token = "Bearer secret"
	const path = "/api/torrents/" + testHash
	list := decode[[]torrentDTO](t, request(t, h, "GET", "/api/torrents?imdbCode=0", token, "", 200))
	if len(list) != 1 || !list[0].Archived || list[0].ImdbCode != "0" {
		t.Fatalf("legacy list: %+v", list)
	}
	for _, body := range []string{"", `{}`, `{"imdbCode":"0"}`, `{"imdbCode":"tt0"}`, `{"imdbCode":"bad"}`, `null`} {
		request(t, h, "POST", path+"/restore", token, body, 400)
	}
	restored := decode[torrentDTO](t, request(t, h, "POST", path+"/restore", token, `{"imdbCode":"tt9876543"}`, 200))
	if restored.Archived || restored.ImdbCode != "tt9876543" || restored.LastCachedAt != list[0].LastCachedAt {
		t.Fatalf("restored = %+v", restored)
	}
	reopened := testStore(t, file)
	got, err := reopened.findTorrent(t.Context(), testHash)
	if err != nil || got.ImdbID != 9876543 || toDTO(got).Archived {
		t.Fatalf("reopened: %+v, %v", got, err)
	}
}

func TestStreamUsesStoredTorrentOnFirstAndFreshRequests(t *testing.T) {
	ctx := t.Context()
	store := testStore(t, ":memory:")
	if _, err := store.createTorrent(ctx, indexedTorrent{
		torrent: torrent{testHash, "Example 1080p", 700000000, 0}, ImdbID: 1234, UpdatedAt: time.Now().UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	index := newIndexer(ctx, store, imdbProviders{movieSearch: {{"fixture", func(context.Context, media, searchScope) ([]torrent, error) {
		return []torrent{{testHash, "Example 2160p", 700000000, 5}}, nil
	}}}})
	t.Cleanup(index.close)
	upstream := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/checkcached":
			return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"files":[{"id":1,"name":"Example.mkv","size":700000000}]}]}`, testHash)
		case "/v1/api/torrents/mylist":
			return 200, `{"success":true,"data":[]}`
		default:
			t.Errorf("unexpected TorBox request: %s", r.URL.Path)
			return 500, "{}"
		}
	})
	app := &server{
		store: store, index: index, torbox: &torBox{upstream: upstream, store: store, token: "box"},
		keys: configSet("secret", false), baseURL: "https://addon.example",
	}
	handler := app.routes()
	for _, wantCache := range []bool{false, true} {
		result := decode[struct {
			Streams     []streamItem
			ShouldCache bool
		}](t, request(t, handler, "GET", "/secret/q=fhd/stream/movie/tt0001234.json", "", "", 200))
		if result.ShouldCache != wantCache || len(result.Streams) != 1 || result.Streams[0].Name != "[⚡] 1080p" {
			t.Fatalf("streams (want cache %t) = %+v", wantCache, result)
		}
	}
}

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
)

func TestAdminRemovesTorBoxCopyWithoutChangingSavedTorrent(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	if _, err := store.db.Exec(`UPDATE indexed_torrent SET last_checked_at=2000,last_cached_at=1000 WHERE hash=?`, testHash); err != nil {
		t.Fatal(err)
	}
	if _, err := store.inventory(ctx, testHash, media{Kind: movie, ImdbID: 1234}, []cachedFile{{1, "Video.mkv", minFileSize}}); err != nil {
		t.Fatal(err)
	}
	original, err := store.findTorrent(ctx, testHash)
	if err != nil {
		t.Fatal(err)
	}
	files, err := readFiles(ctx, store.db, testHash)
	if err != nil || len(files) != 1 || files[0].ImdbID != 1234 {
		t.Fatalf("original assignments: %v, %v", files, err)
	}
	var reads, deletes atomic.Int32
	var failDelete, removed atomic.Bool
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/api/torrents/mylist":
			reads.Add(1)
			expired := fmt.Sprintf(`{"id":91,"hash":%q,"download_finished":true}`, strings.Repeat("f", 40))
			if removed.Load() {
				return 200, fmt.Sprintf(`{"success":true,"data":[%s]}`, expired)
			}
			return 200, fmt.Sprintf(`{"success":true,"data":[{"id":12,"hash":%q,"download_state":"downloading"},%s]}`, strings.ToUpper(testHash), expired)
		case "POST /v1/api/torrents/controltorrent":
			deletes.Add(1)
			var input struct {
				ID        int64  `json:"torrent_id"`
				Operation string `json:"operation"`
			}
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.ID != 12 || input.Operation != "delete" {
				t.Errorf("unexpected TorBox delete request: %+v, %v", input, err)
				return 400, `{}`
			}
			if failDelete.Load() {
				return 200, `{"success":false}`
			}
			removed.Store(true)
			return 200, `{"success":true,"data":null}`
		default:
			t.Errorf("unexpected TorBox call %s %s", r.Method, r.URL.Path)
			return 500, `{}`
		}
	})
	h := (&server{store: store, keys: configSet("secret", false), origins: configSet(testOrigin, true), torbox: &torBox{upstream: client, token: "token", lifecycle: ctx}}).routes()
	const auth = "Bearer secret"
	url := "/api/torrents/" + strings.ToUpper(testHash)
	if preflight := request(t, h, "OPTIONS", url+"/cache", "", "", 204); !strings.Contains(preflight.Header().Get("Access-Control-Allow-Methods"), "DELETE") {
		t.Fatalf("delete not allowed by CORS: %v", preflight.Header())
	}
	request(t, h, "DELETE", url+"/cache", "", "", 401)
	request(t, h, "DELETE", "/api/torrents/invalid/cache", auth, "", 400)
	request(t, h, "GET", "/api/torrents?imdbCode=tt1234", auth, "", 200)
	request(t, h, "GET", "/api/torrents/"+strings.Repeat("a", 40), auth, "", 404)
	request(t, h, "GET", url+"/files", auth, "", 200)
	if reads.Load() != 0 || deletes.Load() != 0 {
		t.Fatalf("unrelated calls contacted TorBox: %d reads, %d deletes", reads.Load(), deletes.Load())
	}
	checkStatus := func(want bool) {
		t.Helper()
		detail := decode[struct {
			torrentDTO
			InTorBox *bool `json:"inTorBox"`
		}](t, request(t, h, "GET", url, auth, "", 200))
		if detail.Hash != testHash || detail.InTorBox == nil || *detail.InTorBox != want {
			t.Fatalf("expected inTorBox=%t, got %+v", want, detail)
		}
	}
	checkStatus(true)
	checkStatus(true)
	if reads.Load() != 1 || deletes.Load() != 0 {
		t.Fatalf("details should share a read-only account list: %d reads, %d deletes", reads.Load(), deletes.Load())
	}
	failDelete.Store(true)
	request(t, h, "DELETE", url+"/cache", auth, "", 502)
	checkStatus(true)
	failDelete.Store(false)
	response := decode[map[string]bool](t, request(t, h, "DELETE", url+"/cache", auth, "", 200))
	if present, ok := response["inTorBox"]; !ok || present {
		t.Fatalf("removal status: %+v", response)
	}
	checkStatus(false)
	request(t, h, "DELETE", url+"/cache", auth, "", 200)
	if deletes.Load() != 2 {
		t.Fatalf("expected one failed and one successful call to delete: %d", deletes.Load())
	}
	after, err := store.findTorrent(ctx, testHash)
	if err != nil || !reflect.DeepEqual(after, original) {
		t.Fatalf("torrent changed after removal: %+v, %v", after, err)
	}
	afterFiles, err := readFiles(ctx, store.db, testHash)
	if err != nil || !reflect.DeepEqual(afterFiles, files) {
		t.Fatalf("assignments changed after removal: %+v, %v", afterFiles, err)
	}
}

func TestAdminDetailsRemainAvailableWhenTorBoxStatusUnknown(t *testing.T) {
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	var reads atomic.Int32
	client := testUpstream(func(r *http.Request) (int, string) {
		reads.Add(1)
		if r.Method != "GET" || r.URL.Path != "/v1/api/torrents/mylist" {
			t.Errorf("unexpected TorBox call %s %s", r.Method, r.URL.Path)
		}
		return 502, `{}`
	})
	h := (&server{store: store, keys: configSet("secret", false), torbox: &torBox{upstream: client, token: "token", lifecycle: t.Context()}}).routes()
	url := "/api/torrents/" + testHash
	request(t, h, "POST", url+"/reset-cooldown", "Bearer secret", "", 200)
	if reads.Load() != 0 {
		t.Fatal("resetting cooldown must not contact TorBox")
	}
	detail := decode[map[string]any](t, request(t, h, "GET", url, "Bearer secret", "", 200))
	if _, ok := detail["inTorBox"]; ok || detail["hash"] != testHash {
		t.Fatalf("unknown status should be absent: %+v", detail)
	}
}

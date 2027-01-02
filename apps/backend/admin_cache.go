package main

import (
	"context"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"
)

func (s *server) accountStatus(ctx context.Context, hash string) *bool {
	if s.torbox == nil || s.torbox.token == "" {
		return nil
	}
	// Keep the details usable even if TorBox is slow or unavailable.
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	load, err := s.torbox.accountSnapshot(ctx)
	if err != nil {
		log.Printf("read TorBox account for torrent details: %v", err)
		return nil
	}
	present := slices.ContainsFunc(load.torrents, func(item accountTorrent) bool { return item.Hash == hash })
	return &present
}

func (s *server) removeCache(w http.ResponseWriter, r *http.Request, hash string) error {
	if s.torbox == nil || s.torbox.token == "" {
		return problem(503, "TorBox is not configured")
	}
	if err := s.torbox.removeTorrent(r.Context(), hash); err != nil {
		log.Printf("remove TorBox torrent %s: %v", hash, err)
		return problem(502, "Could not remove torrent from TorBox")
	}
	writeJSON(w, 200, struct {
		InTorBox bool `json:"inTorBox"`
	}{false})
	return nil
}

func (s *server) resetCooldown(w http.ResponseWriter, r *http.Request, hash string) error {
	if err := s.store.resetCooldown(r.Context(), hash); err != nil {
		return err
	}
	t, err := s.store.findTorrent(r.Context(), hash)
	if err != nil {
		return err
	}
	return s.writeTorrent(w, r, 200, t)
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

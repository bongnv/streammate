package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/joho/godotenv"
)

func main() {
	envFile := flag.String("env-file", "", "read defaults from a dotenv file")
	flag.Parse()
	if *envFile != "" {
		if err := godotenv.Load(*envFile); err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Fatal(err)
		}
	}
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	port := os.Getenv("PORT")
	if port == "" {
		port = "3000"
	}
	if value, err := strconv.Atoi(port); err != nil || value < 1 || value > 65535 {
		return errors.New("PORT must be between 1 and 65535")
	}
	baseURL := "http://localhost:" + port
	if hostname := os.Getenv("WEBSITE_HOSTNAME"); hostname != "" {
		baseURL = "https://" + hostname
	}
	tmdbKey := strings.TrimSpace(os.Getenv("TMDB_API_KEY"))
	if tmdbKey == "" {
		return errors.New("TMDB_API_KEY is required")
	}
	store, err := openStorage(os.Getenv("DB_CONN_STRING"))
	if err != nil {
		return err
	}
	defer store.db.Close()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := store.clearUnconfirmedMovieAssignments(ctx); err != nil {
		return fmt.Errorf("clear unconfirmed movie assignments: %w", err)
	}
	if err := store.detectNumberedEpisodes(ctx); err != nil {
		return fmt.Errorf("detect numbered episodes: %w", err)
	}
	if err := store.retryMoviePacks(ctx); err != nil {
		return fmt.Errorf("queue movie pack retries: %w", err)
	}
	if err := store.assignReviewedSeriesEpisodes(ctx); err != nil {
		return fmt.Errorf("assign reviewed series episodes: %w", err)
	}
	if err := store.assignWordedEpisodes(ctx); err != nil {
		return fmt.Errorf("assign worded episodes: %w", err)
	}
	if err := store.retryReviewedMovies(ctx); err != nil {
		return fmt.Errorf("queue reviewed movie retries: %w", err)
	}
	client := &upstream{http: &http.Client{}}
	torbox := &torBox{upstream: client, store: store, token: os.Getenv("TORBOX_API_TOKEN"), lifecycle: ctx}
	tmdb := newTMDBClient(client, store, tmdbKey)
	matcher, stopMatcher := startMatcher(ctx, tmdb)
	defer stopMatcher()
	torbox.matcher = matcher
	providers := newProviders(client, torbox, tmdb, providerKeys{
		scrapingAnt: os.Getenv("SCRAPINGANT_API_KEY"),
		magnetz:     os.Getenv("MAGNETZ_API_KEY"),
		rarbg:       os.Getenv("RARBG_API_KEY"),
	})
	index := newIndexer(ctx, store, providers)
	defer index.close()
	app := &server{
		store: store, index: index, torbox: torbox, tmdb: tmdb,
		baseURL:     baseURL,
		keys:        configSet(os.Getenv("SECRET_KEYS"), false),
		origins:     configSet(os.Getenv("ADMIN_FRONTEND_ORIGINS"), true),
		development: os.Getenv("NODE_ENV") == "development",
	}
	if frontendPort := strings.TrimSpace(os.Getenv("VITE_DEV_SERVER_PORT")); digits.MatchString(frontendPort) {
		app.origins["http://localhost:"+frontendPort] = true
		app.origins["http://127.0.0.1:"+frontendPort] = true
	}
	httpServer := &http.Server{Addr: ":" + port, Handler: app.routes(), ReadHeaderTimeout: 10 * time.Second}
	done := make(chan error, 1)
	go func() { done <- httpServer.ListenAndServe() }()
	log.Printf("Streammate listening on port %s", port)
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdown); err != nil {
			httpServer.Close()
			return fmt.Errorf("shut down server: %w", err)
		}
		return nil
	}
}

func configSet(value string, trimSlash bool) map[string]bool {
	result := make(map[string]bool)
	for _, entry := range strings.Split(value, ",") {
		entry = strings.TrimSpace(entry)
		if trimSlash {
			entry = strings.TrimRight(entry, "/")
		}
		if entry != "" {
			result[entry] = true
		}
	}
	return result
}

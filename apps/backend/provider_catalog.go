package main

import "strings"

type imdbProviders map[searchScope][]provider

func (p imdbProviders) add(source provider, scopes ...searchScope) {
	for _, scope := range scopes {
		p[scope] = append(p[scope], source)
	}
}

type providerKeys struct {
	scrapingAnt string
	magnetz     string
	rarbg       string
}

func newProviders(client *upstream, box *torBox, keys providerKeys) imdbProviders {
	direct := client.fetch
	scraped := newScrapingAntFetcher(client, keys.scrapingAnt)
	stremThru := torznab{endpoint: "https://stremthru.13377001.xyz/v0/torznab/api", fetch: direct}
	bitmagnet := torznab{endpoint: "https://bitmagnetfortheweebs.midnightignite.me/torznab/api", fetch: direct}
	zilean := zileanAdapter{endpoint: "https://zileanfortheweebs.midnightignite.me/dmm/filtered", fetch: direct}
	yts := ytsAdapter{endpoint: "https://yts.lt/api/v2/movie_details.json", fetch: direct}
	torrentio := torrentioAdapter{endpoint: "https://torrentio.strem.fun/qualityfilter=threed,scr,cam/stream", fetch: scraped}
	eztv := eztvAdapter{endpoint: "https://eztv.yt/api/get-torrents", fetch: scraped}
	tpb := tpbAdapter{endpoint: "https://apibay.org/q.php", fetch: scraped}
	torlock := torznab{endpoint: "https://www.torlock.com/torznab/api", fetch: scraped}
	rarbg := torznab{endpoint: "https://therarbg.to/api/torznab", fetch: scraped, apiKey: strings.TrimSpace(keys.rarbg)}

	sources := make(imdbProviders)
	allScopes := []searchScope{movieSearch, wholeTitle, seasonPack, episodeSearch}
	sources.add(provider{"StremThru Torznab", stremThru.byIMDb}, allScopes...)
	sources.add(provider{"Bitmagnet Torznab", bitmagnet.byIMDb}, allScopes...)
	if key := strings.TrimSpace(keys.magnetz); key != "" {
		magnetz := torznab{endpoint: "https://magnetz.eu/api/torznab", fetch: direct, apiKey: key}
		sources.add(provider{"Magnetz Torznab", magnetz.byIMDb}, allScopes...)
	}
	sources.add(provider{"The RarBg Torznab", rarbg.byIMDb}, movieSearch, wholeTitle)
	sources.add(provider{"Zilean", zilean.byIMDb}, movieSearch, wholeTitle)
	sources.add(provider{"Torrentio", torrentio.byIMDb}, movieSearch, episodeSearch)
	sources.add(provider{"YTS", yts.byIMDb}, movieSearch)
	sources.add(provider{"EZTV", eztv.byIMDb}, wholeTitle)
	sources.add(provider{"TPB", tpb.byIMDb}, movieSearch, wholeTitle)

	meta := &metaSearch{
		endpoint: "https://v3-cinemeta.strem.io/meta",
		fetch:    direct,
		keywords: []keywordProvider{
			{"TPB keyword", tpb.byKeyword},
			{"Bitmagnet keyword", bitmagnet.byKeyword},
			{"Torlock keyword", torlock.byKeyword},
			{"The RarBg keyword", rarbg.byKeyword},
		},
		cache: []cacheProvider{{"TorBox account", box.cachedTorrents}},
	}
	sources.add(provider{"MetaSearch", meta.search}, allScopes...)
	return sources
}

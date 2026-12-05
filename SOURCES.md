# Torrent Sources

List of sites and APIs the backend searches for torrents.

| Name | URL | Content | Method |
|------|-----|---------|--------|
| EZTV | https://eztv.yt | TV series | IMDB ID lookup |
| LimeTorrents | https://www.limetorrents.lol | Movies, TV | Keyword search |
| MagnetDB | https://magnetdb.com | Movies, TV | Keyword search |
| Magnetz | https://magnetz.eu | Movies, TV | IMDb ID search with an API key, or public keyword search |
| The Pirate Bay | https://apibay.org | Movies, TV series | IMDB ID lookup |
| TorBox | https://search-api.torbox.app | Movies, TV series | IMDB ID lookup |
| Torrentio | https://torrentio.strem.fun | Movies, TV episodes | IMDB ID lookup |
| TorrentZ9 | https://torrentz9.org | Movies, TV | Keyword search |
| Torznab | Configurable | Movies, TV | IMDB ID / keyword search |
| YTS | https://yts.lt | Movies | IMDB ID lookup |
| Zilean | https://zileanfortheweebs.midnightignite.me | Movies, TV series | IMDB ID lookup |

## Notes

- **Torznab** is a generic provider. It can connect to any Torznab-compatible indexer (e.g. Prowlarr, Jackett) via a configurable API URL.
- **EZTV**, **MagnetDB**, **TPB**, and **Torrentio** are accessed via [ScrapingAnt](https://scrapingant.com) to bypass bot protection.
- **TorBox** requires an API token.
- **Zilean** seeds count is always reported as 1 since the API does not return seeder data.

# Torrent Sources

List of sites and APIs the backend searches for torrents.

| Name | URL | Content | Method |
|------|-----|---------|--------|
| EZTV | https://eztv.yt | TV series | IMDB ID lookup |
| Magnetz | https://magnetz.eu | Movies, TV | IMDb ID search with an API key, or public keyword search |
| The Pirate Bay | https://apibay.org | Movies, TV series | IMDB ID lookup |
| TorBox | https://api.torbox.app | Movies, TV series | Account cache matched by title |
| Torrentio | https://torrentio.strem.fun | Movies, TV episodes | IMDB ID lookup |
| Torznab | Configurable | Movies, TV | IMDB ID / keyword search |
| YTS | https://yts.lt | Movies | IMDB ID lookup |
| Zilean | https://zileanfortheweebs.midnightignite.me | Movies, TV series | IMDB ID lookup |

## Notes

- **Torznab** queries StremThru and Bitmagnet by IMDb ID. Bitmagnet also supports keyword search. A Magnetz API key adds Magnetz as an IMDb source.
- **EZTV**, **TPB**, and **Torrentio** are accessed via [ScrapingAnt](https://scrapingant.com) to bypass bot protection.
- **TorBox** requires an API token.
- **Zilean** seeds count is always reported as 1 since the API does not return seeder data.

# Torrent Sources

List of sites and APIs the backend searches for torrents.

Edit [the Go provider catalog](apps/backend/provider_catalog.go) to change an endpoint or register another instance of an existing adapter. Rebuild and restart the backend to apply catalog changes.

| Name | URL | Content | Method |
|------|-----|---------|--------|
| Bitmagnet | https://bitmagnetfortheweebs.midnightignite.me | Movies, TV | IMDb ID and keyword search via Torznab |
| EZTV | https://eztv.yt | TV series | IMDb ID lookup |
| Magnetz | https://magnetz.eu | Movies, TV | IMDb ID search via Torznab with a membership key |
| StremThru | https://stremthru.13377001.xyz | Movies, TV | IMDb ID search via Torznab |
| The Pirate Bay | https://apibay.org | Movies, TV series | IMDb ID and keyword search |
| The RarBg | https://therarbg.to | Movies, TV series | IMDb ID and keyword search via Torznab |
| TorBox | https://api.torbox.app | Movies, TV series | Account cache matched by title |
| Torlock | https://www.torlock.com | Movies, TV series | Keyword search via Torznab |
| Torrentio | https://torrentio.strem.fun | Movies, TV episodes | IMDb ID lookup |
| YTS | https://yts.lt | Movies | IMDb ID lookup |
| Zilean | https://zileanfortheweebs.midnightignite.me | Movies, TV series | IMDb ID lookup |

## Notes

- **EZTV**, **TPB**, **The RarBg**, **Torlock**, and **Torrentio** use [ScrapingAnt](https://scrapingant.com).
- **TorBox** requires an API token.
- **Zilean** seeds count is always reported as 1 since the API does not return seeder data.

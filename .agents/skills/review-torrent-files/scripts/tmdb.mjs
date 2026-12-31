const baseUrl = "https://api.themoviedb.org/3";
const yearParams = { movie: "primary_release_year", tv: "first_air_date_year" };
const candidateLimit = 5;

export async function searchTmdb({ kind, title, year, key }, getJson) {
  const headers = { Accept: "application/json" };
  if (key.includes(".")) headers.Authorization = `Bearer ${key}`;
  function read(path, query = {}) {
    const url = new URL(`${baseUrl}${path}`);
    url.search = new URLSearchParams(query);
    if (!headers.Authorization) url.searchParams.set("api_key", key);
    return getJson(url, headers, "TMDB");
  }

  const query = { query: title, include_adult: "false" };
  if (year !== undefined) query[yearParams[kind]] = String(year);
  const data = await read(`/search/${kind}`, query);
  if (!Array.isArray(data?.results)) {
    throw new Error("TMDB returned an unexpected search response.");
  }
  const candidates = data.results
    .map((item) => parseCandidate(item, kind))
    .filter(Boolean)
    .slice(0, candidateLimit);

  return Promise.all(
    candidates.map(async (candidate) => {
      const ids = await read(`/${kind}/${candidate.tmdbId}/external_ids`);
      const code = ids?.imdb_id;
      return {
        ...candidate,
        imdbCode:
          typeof code === "string" && /^tt\d*[1-9]\d*$/.test(code)
            ? code
            : undefined,
      };
    }),
  );
}

function parseCandidate(item, kind) {
  const tmdbId = item?.id;
  const title = kind === "movie" ? item?.title : item?.name;
  if (
    !Number.isSafeInteger(tmdbId) ||
    tmdbId <= 0 ||
    typeof title !== "string" ||
    !title.trim()
  ) {
    return undefined;
  }
  const date = kind === "movie" ? item.release_date : item.first_air_date;
  const year =
    typeof date === "string"
      ? /^(\d{4})-\d{2}-\d{2}$/.exec(date)?.[1]
      : undefined;
  return {
    kind,
    title: title.trim(),
    year: year ? Number(year) : undefined,
    tmdbId,
  };
}

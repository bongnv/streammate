import { getJson, loadConfig, streammateRequest } from "./review-api.mjs";
import { searchTmdb } from "./tmdb.mjs";

function stop(message) {
  console.error(message);
  process.exit(1);
}

const [command, value, ...extra] = process.argv.slice(2);
let path;
let search;
if (command === "queue" && value === undefined) {
  path = "/api/torrents?needsReview=true";
} else if (
  command === "files" &&
  /^[a-f0-9]{40}$/i.test(value ?? "") &&
  !extra.length
) {
  path = `/api/torrents/${value.toLowerCase()}/files`;
} else if (
  command === "imdb" &&
  /^tt\d*[1-9]\d*$/i.test(value ?? "") &&
  !extra.length
) {
  path = `/api/imdb/${value.toLowerCase()}`;
} else if (command === "search" && (value === "movie" || value === "tv")) {
  const [title, year, ...rest] = extra;
  if (
    !title?.trim() ||
    (year !== undefined && !/^[1-9]\d{3}$/.test(year)) ||
    rest.length
  ) {
    stop('Usage: read.mjs search <movie|tv> "<title>" [year]');
  }
  search = {
    kind: value,
    title: title.trim(),
    year: year === undefined ? undefined : Number(year),
  };
} else {
  stop(
    'Usage: read.mjs queue | files <hash> | imdb <tt-code> | search <movie|tv> "<title>" [year]',
  );
}

try {
  const config = await loadConfig(
    search ? "TMDB_API_KEY" : "STREAMMATE_PROD_URL and STREAMMATE_PROD_API_KEY",
  );
  if (search) {
    const key = config.TMDB_API_KEY;
    if (!key || !/^[a-zA-Z0-9._-]+$/.test(key)) {
      stop(
        "Set TMDB_API_KEY in .env.review to a TMDB API key or read access token.",
      );
    }
    console.log(
      JSON.stringify(await searchTmdb({ ...search, key }, getJson), null, 2),
    );
  } else {
    const data = await streammateRequest(config)(path);
    const valid = {
      queue: Array.isArray(data),
      files: Boolean(data?.torrent) && Array.isArray(data?.files),
      imdb: typeof data?.imdbCode === "string" && Array.isArray(data?.torrents),
    }[command];
    if (!valid) stop("Streammate API returned an unexpected response.");
    console.log(JSON.stringify(data, null, 2));
  }
} catch (error) {
  stop(error.message);
}

import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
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

let config;
try {
  config = parseEnv(
    await readFile(new URL("../../../../.env.review", import.meta.url), "utf8"),
  );
} catch {
  stop(
    `Could not read .env.review. Set ${search ? "TMDB_API_KEY" : "STREAMMATE_PROD_URL and STREAMMATE_PROD_API_KEY"} there.`,
  );
}

if (search) {
  const key = config.TMDB_API_KEY;
  if (!key || !/^[a-zA-Z0-9._-]+$/.test(key)) {
    stop(
      "Set TMDB_API_KEY in .env.review to a TMDB API key or read access token.",
    );
  }
  try {
    console.log(
      JSON.stringify(await searchTmdb({ ...search, key }, getJson), null, 2),
    );
  } catch (error) {
    stop(error.message);
  }
} else {
  await readStreammate();
}

async function getJson(url, headers, service) {
  let response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error(
      `Could not reach ${service}. Check the URL, TLS, and connectivity.`,
    );
  }
  if (!response.ok)
    throw new Error(`${service} returned HTTP ${response.status}.`);
  try {
    return await response.json();
  } catch {
    throw new Error(`${service} did not return valid JSON.`);
  }
}

async function readStreammate() {
  let origin;
  try {
    const url = new URL(config.STREAMMATE_PROD_URL);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.href === `${url.origin}/`
    ) {
      origin = url.origin;
    }
  } catch {
    // Report configuration errors without printing the input.
  }
  if (!origin)
    stop("Set STREAMMATE_PROD_URL to the HTTPS backend origin without a path.");
  const key = config.STREAMMATE_PROD_API_KEY;
  if (!key || /[^\x21-\x7e]|,/.test(key)) {
    stop("Set STREAMMATE_PROD_API_KEY to one Streammate admin key.");
  }

  let data;
  try {
    data = await getJson(
      new URL(path, origin),
      {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
      "Streammate API",
    );
  } catch (error) {
    stop(error.message);
  }
  const valid = {
    queue: Array.isArray(data),
    files: Boolean(data?.torrent) && Array.isArray(data?.files),
    imdb: typeof data?.imdbCode === "string" && Array.isArray(data?.torrents),
  }[command];
  if (!valid) {
    stop("Streammate API returned an unexpected response.");
  }
  console.log(JSON.stringify(data, null, 2));
}

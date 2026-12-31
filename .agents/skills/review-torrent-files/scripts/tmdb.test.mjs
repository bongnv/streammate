import assert from "node:assert/strict";
import { test } from "node:test";
import { searchTmdb } from "./tmdb.mjs";

test("searches movies by title and year and resolves IMDb codes for up to five candidates", async () => {
  const paths = [];
  const results = await searchTmdb(
    { kind: "movie", title: "A & B", year: 2020, key: "fake-v3-key" },
    async (url, headers) => {
      paths.push(url.pathname);
      assert.equal(url.origin, "https://api.themoviedb.org");
      assert.equal(url.searchParams.get("api_key"), "fake-v3-key");
      assert.equal(headers.Authorization, undefined);
      if (url.pathname === "/3/search/movie") {
        assert.equal(url.searchParams.get("query"), "A & B");
        assert.equal(url.searchParams.get("primary_release_year"), "2020");
        return {
          results: [
            { id: "invalid", title: "Bad result" },
            ...Array.from({ length: 6 }, (_, index) => ({
              id: index + 1,
              title: "A & B",
              release_date: "2020-06-01",
            })),
          ],
        };
      }
      return {
        imdb_id: url.pathname.endsWith("/1/external_ids") ? "tt1234567" : null,
      };
    },
  );
  assert.equal(results.length, 5);
  assert.deepEqual(results[0], {
    kind: "movie",
    title: "A & B",
    year: 2020,
    tmdbId: 1,
    imdbCode: "tt1234567",
  });
  assert.equal(results[1].imdbCode, undefined);
  assert.equal(paths.length, 6);
  assert.equal(paths.includes("/3/movie/6/external_ids"), false);
});

test("searches for series and uses a read access token as a bearer token", async () => {
  const results = await searchTmdb(
    { kind: "tv", title: "Example", year: 1999, key: "fake.read.token" },
    async (url, headers) => {
      assert.equal(headers.Authorization, "Bearer fake.read.token");
      assert.equal(url.searchParams.has("api_key"), false);
      if (url.pathname === "/3/search/tv") {
        assert.equal(url.searchParams.get("first_air_date_year"), "1999");
        return {
          results: [{ id: 20, name: "Example", first_air_date: "1999-10-18" }],
        };
      }
      assert.equal(url.pathname, "/3/tv/20/external_ids");
      return { imdb_id: "tt0000020" };
    },
  );
  assert.deepEqual(results, [
    {
      kind: "tv",
      title: "Example",
      year: 1999,
      tmdbId: 20,
      imdbCode: "tt0000020",
    },
  ]);
});

test("accepts no matches and rejects malformed search results", async () => {
  const query = { kind: "movie", title: "Unknown", key: "fake-key" };
  assert.deepEqual(await searchTmdb(query, async () => ({ results: [] })), []);
  await assert.rejects(
    searchTmdb(query, async () => ({})),
    /unexpected search response/,
  );
});

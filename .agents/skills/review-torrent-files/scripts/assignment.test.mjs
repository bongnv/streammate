import assert from "node:assert/strict";
import { test } from "node:test";
import { applyAssignment, parseAssignment } from "./assignment.mjs";
import { streammateRequest } from "./review-api.mjs";

const hash = "a".repeat(40);
const fileID = 12;
const path = `/api/torrents/${hash}/files`;
const expected = {
  path: "Show.S02E01.mkv",
  imdbCode: null,
  season: null,
  episode: null,
};
const assignment = { imdbCode: "tt1234567", season: 2, episode: 1 };
const change = parseAssignment(hash, String(fileID), { expected, assignment });

function inventory({ file = {}, torrent = {} } = {}) {
  return {
    torrent: { hash, archived: false, ...torrent },
    files: [
      {
        id: fileID,
        ...expected,
        unsupported: false,
        lookupPending: false,
        ...file,
      },
    ],
  };
}

test("reads then updates only one file and verifies the returned assignment", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.href, `https://streammate.example${path}`);
    assert.equal(options.headers.Authorization, "Bearer fake-test-key");
    assert.equal(options.redirect, "error");
    if (options.method === "GET") {
      assert.equal(options.body, undefined);
      return Response.json(inventory());
    }
    assert.equal(options.method, "PUT");
    assert.equal(options.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(options.body), {
      ids: [fileID],
      ...assignment,
    });
    return Response.json(inventory({ file: assignment }));
  });
  const request = streammateRequest({
    STREAMMATE_PROD_URL: "https://streammate.example",
    STREAMMATE_PROD_API_KEY: "fake-test-key",
  });
  assert.deepEqual(await applyAssignment(change, request), {
    status: "applied",
    hash,
    fileID,
    ...assignment,
  });
  assert.deepEqual(
    fetch.mock.calls.map((call) => call.arguments[1].method),
    ["GET", "PUT"],
  );
});

test("accepts one movie assignment and rejects clears, bulk requests and incomplete episode pairs", () => {
  const movie = { imdbCode: "tt1234567", season: null, episode: null };
  assert.deepEqual(
    parseAssignment(hash, "12", { expected, assignment: movie }).assignment,
    movie,
  );
  assert.throws(
    () => parseAssignment(hash, "12,13", { expected, assignment }),
    /one positive file ID/,
  );
  for (const invalid of [
    { ...movie, imdbCode: null },
    { ...movie, episode: 1 },
    { ...movie, ids: [12, 13] },
    [{ ...movie }],
  ]) {
    assert.throws(
      () => parseAssignment(hash, "12", { expected, assignment: invalid }),
      /one proposed IMDb assignment/,
    );
  }
});

test("does not write when the saved path, assignment or eligibility changed", async () => {
  for (const response of [
    inventory({ file: { path: "Different.mkv" } }),
    inventory({ file: assignment }),
    inventory({ file: { unsupported: true } }),
    inventory({ file: { lookupPending: true } }),
    inventory({ torrent: { archived: true } }),
    { ...inventory(), files: [] },
  ]) {
    const calls = [];
    await assert.rejects(
      applyAssignment(change, async (...args) => {
        calls.push(args);
        return response;
      }),
      /No update was sent/,
    );
    assert.deepEqual(calls, [[path]]);
  }
});

test("does not write when the reviewed assignment is already correct", async () => {
  const calls = [];
  const result = await applyAssignment(
    { ...change, expected: { path: expected.path, ...assignment } },
    async (...args) => {
      calls.push(args);
      return inventory({ file: assignment });
    },
  );
  assert.equal(result.status, "unchanged");
  assert.deepEqual(calls, [[path]]);
});

test("does not retry or report success for a failed or unverified write", async () => {
  for (const fail of [false, true]) {
    const calls = [];
    await assert.rejects(
      applyAssignment(change, async (...args) => {
        calls.push(args);
        if (fail && args.length === 2) throw new Error("Request timed out");
        return inventory();
      }),
      /Could not verify the update/,
    );
    assert.deepEqual(calls, [[path], [path, { ids: [fileID], ...assignment }]]);
  }
});

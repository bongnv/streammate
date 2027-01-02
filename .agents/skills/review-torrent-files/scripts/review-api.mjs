import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";

export async function loadConfig(requiredKeys) {
  try {
    return parseEnv(
      await readFile(
        new URL("../../../../.env.review", import.meta.url),
        "utf8",
      ),
    );
  } catch {
    throw new Error(`Could not read .env.review. Set ${requiredKeys} there.`);
  }
}

export async function getJson(url, headers, service, body) {
  let response;
  try {
    response = await fetch(url, {
      method: body === undefined ? "GET" : "PUT",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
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

export function streammateRequest(config) {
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
    throw new Error(
      "Set STREAMMATE_PROD_URL to the HTTPS backend origin without a path.",
    );
  const key = config.STREAMMATE_PROD_API_KEY;
  if (!key || /[^\x21-\x7e]|,/.test(key)) {
    throw new Error("Set STREAMMATE_PROD_API_KEY to one Streammate admin key.");
  }
  return (path, body) =>
    getJson(
      new URL(path, origin),
      {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      "Streammate API",
      body,
    );
}

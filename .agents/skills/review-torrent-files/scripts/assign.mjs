import { readFileSync } from "node:fs";
import { applyAssignment, parseAssignment } from "./assignment.mjs";
import { loadConfig, streammateRequest } from "./review-api.mjs";

try {
  const [hash, id, ...extra] = process.argv.slice(2);
  if (!hash || !id || extra.length || process.stdin.isTTY) {
    throw new Error(
      "Usage: assign.mjs <hash> <file-id> with one confirmed assignment as JSON on stdin.",
    );
  }
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    throw new Error("Provide one valid assignment JSON object on stdin.");
  }
  const change = parseAssignment(hash, id, input);
  const config = await loadConfig(
    "STREAMMATE_PROD_URL and STREAMMATE_PROD_API_KEY",
  );
  console.log(
    JSON.stringify(
      await applyAssignment(change, streammateRequest(config)),
      null,
      2,
    ),
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

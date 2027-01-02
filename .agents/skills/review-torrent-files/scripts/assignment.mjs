const fields = ["imdbCode", "season", "episode"];
const imdbCode = /^tt\d*[1-9]\d*$/;

function hasFields(value, names) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === names.length &&
    names.every((name) => Object.hasOwn(value, name))
  );
}

function validAssignment(value, allowUnassigned) {
  if (value.imdbCode === null) {
    return allowUnassigned && value.season === null && value.episode === null;
  }
  if (typeof value.imdbCode !== "string" || !imdbCode.test(value.imdbCode))
    return false;
  return (
    (value.season === null && value.episode === null) ||
    [value.season, value.episode].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  );
}

export function parseAssignment(hash, id, input) {
  const fileID = Number(id);
  if (
    !/^[a-f0-9]{40}$/i.test(hash ?? "") ||
    !/^[1-9]\d*$/.test(id ?? "") ||
    !Number.isSafeInteger(fileID)
  ) {
    throw new Error("Provide one torrent hash and one positive file ID.");
  }
  if (
    !hasFields(input, ["expected", "assignment"]) ||
    !hasFields(input.expected, ["path", ...fields]) ||
    typeof input.expected.path !== "string" ||
    !input.expected.path.trim() ||
    !validAssignment(input.expected, true) ||
    !hasFields(input.assignment, fields) ||
    !validAssignment(input.assignment, false)
  ) {
    throw new Error(
      "Provide the reviewed path and current assignment plus one proposed IMDb assignment. Use null for both episode fields for a movie.",
    );
  }
  return {
    hash: hash.toLowerCase(),
    fileID,
    expected: input.expected,
    assignment: input.assignment,
  };
}

function matchingFile(data, hash, fileID) {
  if (
    data?.torrent?.hash !== hash ||
    data.torrent.archived !== false ||
    !Array.isArray(data.files)
  ) {
    return null;
  }
  const files = data.files.filter((file) => file?.id === fileID);
  return files.length === 1 ? files[0] : null;
}

function sameAssignment(file, assignment) {
  return fields.every((field) => file[field] === assignment[field]);
}

export async function applyAssignment(
  { hash, fileID, expected, assignment },
  request,
) {
  const path = `/api/torrents/${hash}/files`;
  const file = matchingFile(await request(path), hash, fileID);
  if (
    !file ||
    file.path !== expected.path ||
    file.unsupported !== false ||
    file.lookupPending !== false ||
    !sameAssignment(file, expected)
  ) {
    throw new Error(
      "The file no longer matches the review or cannot be assigned. No update was sent. Read it again before asking for confirmation.",
    );
  }
  if (sameAssignment(file, assignment))
    return { status: "unchanged", hash, fileID, ...assignment };

  try {
    const updated = matchingFile(
      await request(path, { ids: [fileID], ...assignment }),
      hash,
      fileID,
    );
    if (
      !updated ||
      updated.path !== file.path ||
      !sameAssignment(updated, assignment)
    ) {
      throw new Error("The response did not contain the requested assignment.");
    }
  } catch (error) {
    throw new Error(
      `Could not verify the update: ${error.message} Read the saved file before retrying.`,
    );
  }
  return { status: "applied", hash, fileID, ...assignment };
}

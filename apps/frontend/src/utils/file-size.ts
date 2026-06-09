const SIZE_UNITS = new Map([
  ["b", 1],
  ["byte", 1],
  ["bytes", 1],
  ["kb", 1 << 10],
  ["kib", 1 << 10],
  ["mb", 1 << 20],
  ["mib", 1 << 20],
  ["gb", 1 << 30],
  ["gib", 1 << 30],
  ["tb", 1024 ** 4],
  ["tib", 1024 ** 4],
]);

const DISPLAY_UNITS = [
  { label: "TB", bytes: 1024 ** 4 },
  { label: "GB", bytes: 1 << 30 },
  { label: "MB", bytes: 1 << 20 },
  { label: "KB", bytes: 1 << 10 },
];

export function parseFileSize(value: string): number {
  const input = value.trim().replaceAll(",", "");
  const match = input.match(/^(\d+(?:\.\d+)?)\s*([a-zA-Z]*)$/);
  if (!match) {
    throw new Error("Invalid file size");
  }

  const amount = Number(match[1]);
  const unit = (match[2] || "bytes").toLowerCase();
  const multiplier = SIZE_UNITS.get(unit);
  if (!Number.isFinite(amount) || amount < 0 || multiplier === undefined) {
    throw new Error("Invalid file size");
  }

  return Math.floor(amount * multiplier);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new Error("Invalid file size");
  }

  const displayUnit = DISPLAY_UNITS.find((unit) => bytes >= unit.bytes);
  if (!displayUnit) {
    return `${Math.floor(bytes)} B`;
  }

  return `${formatAmount(bytes / displayUnit.bytes)} ${displayUnit.label}`;
}

function formatAmount(amount: number): string {
  return amount.toFixed(amount >= 10 ? 1 : 2).replace(/\.?0+$/, "");
}

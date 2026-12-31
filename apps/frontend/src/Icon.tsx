const paths = {
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  filter: "M4 6h16M7 12h10m-7 6h4",
  plus: "M12 4v16M4 12h16",
  descending: "M12 4v16m-6-6 6 6 6-6",
  ascending: "M12 20V4m-6 6 6-6 6 6",
  sort: "M8 9l4-4 4 4m-8 6 4 4 4-4",
  copy: "M9 9h11v12H9zM5 15H3V3h12v2",
  more: "M5 12h.02M12 12h.02M19 12h.02",
  view: "M3 12Q12 -3 21 12Q12 27 3 12M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  cache:
    "M6 17a5 5 0 0 1-1-9 7 7 0 0 1 13 0A4.5 4.5 0 0 1 18 17M12 21V10m-4 4 4-4 4 4",
  edit: "M4 16 17 3a2 2 0 0 1 3 3L7 19l-4 1zM14 6l3 3M12 20h9",
  archive: "M3 4h18v4H3zM5 8v12h14V8M10 12h4",
  cooldown: "M4 10a8 8 0 1 1 1 7M4 4v6h6M12 8v5l3 2",
  restore: "M4 10a8 8 0 1 1 1 7M4 4v6h6",
  back: "M20 12H4m7-7-7 7 7 7",
  check: "M4 12l5 5L20 6",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 8h.01M12 12v4",
  brand: "M5 9v6m5-11v16m5-13v10m5-7v4",
};
export function Icon({
  name,
  size = 17,
}: {
  name: keyof typeof paths;
  size?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 3.5 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

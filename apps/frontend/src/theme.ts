import { createTheme } from "@mantine/core";

const fontFamily =
  "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";

export const theme = createTheme({
  primaryColor: "teal",
  primaryShade: 8,
  defaultRadius: "sm",
  fontFamily,
  headings: {
    fontFamily,
  },
});

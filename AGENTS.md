## Data at boundaries

- Validate and parse input where it enters the system, including HTTP requests, upstream responses, environment variables, files and database reads. Turn each value into a typed value at that point.
- Treat a missing or malformed optional value from an upstream service as absent, not as an error. Reject invalid required values with a clear error.
- Keep raw text out of inner code. Code past the boundary works only with parsed values and does not parse them again.
- Store parsed facts in typed columns. Do not store text built for display.
- Build display text from stored facts when the response is built, using one shared formatter for every view that shows the value.

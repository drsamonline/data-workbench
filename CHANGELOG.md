# Changelog

## 0.1.0 — 2026-12-19

**First version: open a file, ask it a question, take the answer away.**

- `workbench.js` — CSV (RFC 4180: quotes, doubled quotes, embedded newlines, CRLF, BOM), TSV,
  JSON (array of objects or `{columns, rows}`), type inference, a documented SQL subset, an SVG
  chart, and CSV export that round-trips.
- `index.html` — drag a file, see the grid, run a query, look at the chart, export the result.
  No upload, no account, no CDN.
- 56 assertions in `test-node.js`.
- **Refused, not guessed:** `JOIN`, `UNION`, `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`,
  `CREATE`, `WITH`, `HAVING` are named and refused; an unquoted text value is refused; an unknown
  column is refused with the column list.
- **Not in this version:** Parquet (needs the engine decision the design left as a measurement),
  multi-file joins, pivots. Each is a gap with a reason, not a promise.

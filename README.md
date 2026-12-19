# data-workbench

<!-- visual:start -->
<p align="center">
  <img src="assets/readme/card.svg" alt="data-workbench: Open a CSV, TSV or JSON file and ask it a question - offline, in the browser, on the machine the data is already on. No upload, no account, no server, no CDN." width="100%">
</p>
<!-- visual:end -->

**Open a CSV, TSV or JSON file and ask it a question — offline, in the browser, on the machine the
data is already on.** No upload, no account, no server, no CDN.

Built to the design in `collection1/docs/DESIGN-app-data-workbench.md` (P2-09). Aimed at the data a
clinic or an audit already has: a month of billing, a sample schedule, a repertory export.

## What it does

| Step | Detail |
|---|---|
| **Open** | drag a `.csv`, `.tsv` or `.json` file onto the page, or pick one. Nothing leaves the tab |
| **See** | the grid, with each column's type inferred (number, date, text, empty) |
| **Ask** | a documented SQL subset — see below — in one box |
| **Look** | a bar or line chart of any numeric column, drawn as SVG in the page |
| **Take** | export the result as CSV, byte-identical columns to the ones you selected |

## The query subset, in full

```
SELECT <cols | * | COUNT/SUM/AVG/MIN/MAX(…) [AS name], …>
FROM   <table>
WHERE  <cond> [AND|OR <cond>] …
GROUP BY <col>, …
ORDER BY <col | alias> [ASC|DESC], …
LIMIT  <n>
```

- `cond`: `<col> = != <> < <= > >= <value>`, `<col> LIKE 'pat%'`, `<col> IS [NOT] NULL`
- `value`: `'text'`, `123`, `12.5`, `TRUE`, `FALSE`, `NULL`

**Anything outside the subset is refused, not guessed.** A `JOIN`, a `DROP`, an unquoted text value
— each throws with the reason. A data tool that silently answers a different question than the one
asked is worse than one that says no.

## Why not a database in WebAssembly

The design left the engine decision (sql.js versus DuckDB-WASM) as a **measurement**: compressed
transfer size and time-to-first-query on a 50 MB CSV and a 50 MB Parquet file. That measurement has
not been taken, so this version ships a query engine of its own — a few hundred lines, no download,
and a documented subset — rather than pretending a megabyte of WASM was chosen on evidence.

Parquet is the one format this version does not read, for the same reason: it needs the engine that
has not been chosen yet.

## Verified

```
node test-node.js
56 passed, 0 failed
```

The suite covers the parser (quoted commas, doubled quotes, embedded newlines, CRLF, BOM, custom
delimiters, short rows), type inference, every operator in the subset, grouping and aggregates,
ordering, limits, the refusals, the chart (including label escaping), and a CSV export that
round-trips through the parser.

## Layout

```
workbench.js     the core: parse, type, query, chart, export — zero dependencies, browser and node
index.html       the page: drop a file, run a query, see the grid and the chart
test-node.js     the proof
```

## Licence

PolyForm Noncommercial 1.0.0. See `LICENSE`.
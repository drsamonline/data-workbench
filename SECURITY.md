# Security

## The model

A data file is untrusted input. The parser is written for that: it never evaluates a cell, never
builds a DOM node from a cell without escaping it, and the query engine reads only the columns a
query names.

| Risk | Handling |
|---|---|
| A cell containing markup | escaped on render; the chart escapes its labels |
| A query outside the subset | refused by name (`JOIN`, `DROP`, …), never approximated |
| A very large file | the grid renders the first 500 rows and says so; the query runs on all of them |
| A malformed file | an error with the reason, not a partial table presented as the truth |

## Reporting

Open an issue at github.com/drsamonline/data-workbench. There is no bug bounty.

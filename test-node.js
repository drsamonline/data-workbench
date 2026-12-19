/* test-node.js — the workbench core: parsing, typing, the query subset, the chart, the export.
 *
 *   node test-node.js
 *
 * Every case is a way a data tool is wrong without saying so: a quoted comma split into two
 * cells, a number compared as text, a query outside the subset answered anyway, a chart that
 * drops the rows it could not parse.
 */
"use strict";

const W = require("./workbench.js");

let pass = 0;
const failures = [];
const ok = (c, n, d) => { if (c) { pass++; return; } failures.push(n); console.log("  FAIL  " + n + (d ? "  — " + d : "")); };
const eq = (a, b, n) => ok(JSON.stringify(a) === JSON.stringify(b), n + " (got " + JSON.stringify(a) + ")");
const throws = (fn, re, n) => {
  try { fn(); ok(false, n + " — did not throw"); }
  catch (e) { ok(re.test(e.message), n + " — wrong message: " + e.message); }
};

/* --------------------------------------------------------------------- parsing */

const csv = 'name,age,city\n"Shah, R",34,Surat\n"Mehta ""A""",41,Mumbai\n';
const t = W.parseCSV(csv);
eq(t.columns, ["name", "age", "city"], "the header becomes the columns");
eq(t.rows.length, 2, "two rows");
eq(t.rows[0].name, "Shah, R", "a quoted comma stays one cell");
eq(t.rows[1].name, 'Mehta "A"', "a doubled quote becomes one quote");

eq(W.parseCSV('a,b\n1,"two\nlines"\n').rows[0].b, "two\nlines", "a quoted newline stays in the cell");
eq(W.parseCSV("a,b\r\n1,2\r\n").rows[0].b, "2", "CRLF is handled");
eq(W.parseCSV("\uFEFFa,b\n1,2\n").columns, ["a", "b"], "a BOM is stripped");
eq(W.parseCSV("a;b\n1;2\n", { delimiter: ";" }).rows[0].b, "2", "a custom delimiter works");
eq(W.parseCSV("a,b\n1,2\n\n3,4\n").rows.length, 2, "a blank line is not a row");
eq(W.parseCSV("a,,c\n1,2,3\n").columns, ["a", "column_2", "c"], "an empty header gets a name");
eq(W.parseCSV("a,b\n1\n").rows[0].b, "", "a short row is padded, not dropped");
eq(W.parseCSV("").rows, [], "an empty file is an empty table");

/* ------------------------------------------------------------------------ JSON */

const j = W.parseJSON('[{"a":1,"b":"x"},{"a":2,"c":true}]');
eq(j.columns, ["a", "b", "c"], "JSON columns are the union of the keys");
eq(j.rows.length, 2, "JSON rows");
eq(W.parseJSON('{"columns":["a","b"],"rows":[[1,2]]}').rows[0].b, 2, "a {columns, rows} export is read");
throws(() => W.parseJSON('"just a string"'), /array of objects/, "a non-table JSON is refused");

/* ----------------------------------------------------------------------- types */

const typed = W.parseCSV("n,x,d,e\n1,abc,2026-01-02,\n2,def,2026-03-04,\n");
eq(W.inferTypes(typed), { n: "number", x: "text", d: "date", e: "empty" }, "types are inferred per column");
eq(W.inferTypes(W.parseCSV("n\n1,200\n2,400\n")).n, "number", "a thousands separator is still a number, and the parser says so");

/* ----------------------------------------------------------------------- query */

const table = W.parseCSV("city,kind,amount\nSurat,opd,100\nSurat,ipd,250\nMumbai,opd,75\nMumbai,ipd,300\nSurat,opd,50\n");

eq(W.query(table, "SELECT * FROM t").rows.length, 5, "SELECT * returns every row");
eq(W.query(table, "SELECT city FROM t").columns, ["city"], "SELECT names the column");
eq(W.query(table, "SELECT city AS town FROM t").rows[0].town, "Surat", "AS renames");

eq(W.query(table, "SELECT * FROM t WHERE city = 'Surat'").rows.length, 3, "WHERE on text");
eq(W.query(table, "SELECT * FROM t WHERE amount > 100").rows.length, 2, "WHERE on a number compares numerically");
eq(W.query(table, "SELECT * FROM t WHERE amount > '100'").rows.length, 2, "…even when the literal is quoted");
eq(W.query(table, "SELECT * FROM t WHERE city LIKE 'Mum%'").rows.length, 2, "LIKE % ");
eq(W.query(table, "SELECT * FROM t WHERE city LIKE '_urat'").rows.length, 3, "LIKE _ ");
eq(W.query(table, "SELECT * FROM t WHERE city = 'Surat' AND kind = 'opd'").rows.length, 2, "AND");
eq(W.query(table, "SELECT * FROM t WHERE amount < 80 OR kind = 'ipd'").rows.length, 4, "OR (two under 80, two ipd)");
eq(W.query(table, "SELECT * FROM t WHERE city = 'Nowhere'").rows.length, 0, "no match is an empty result, not an error");

const grouped = W.query(table, "SELECT city, COUNT(*) AS n, SUM(amount) AS total FROM t GROUP BY city ORDER BY total DESC");
eq(grouped.columns, ["city", "n", "total"], "GROUP BY puts the key first");
eq(grouped.rows[0], { city: "Surat", n: 3, total: 400 }, "SUM and COUNT per group, ordered by the total");
eq(grouped.rows[1].total, 375, "the second group's total");
eq(W.query(table, "SELECT COUNT(*) AS n FROM t").rows[0].n, 5, "COUNT(*) with no GROUP BY is one row");
eq(W.query(table, "SELECT AVG(amount) AS a FROM t").rows[0].a, 155, "AVG");
eq(W.query(table, "SELECT MIN(amount) AS lo, MAX(amount) AS hi FROM t").rows[0], { lo: 50, hi: 300 }, "MIN and MAX");
eq(W.query(table, "SELECT * FROM t ORDER BY amount DESC LIMIT 2").rows.map((r) => r.amount), ["300", "250"], "ORDER BY + LIMIT");
eq(W.query(table, "SELECT * FROM t ORDER BY amount ASC LIMIT 1").rows[0].amount, "50", "ORDER BY ASC uses numbers, not strings");

/* -------------------------------------------------------------------- refusals */

throws(() => W.query(table, "SELECT nope FROM t"), /no such column: nope/, "an unknown column is refused");
throws(() => W.query(table, "SELECT * FROM t JOIN u ON t.a = u.a"), /only SELECT/, "a JOIN is refused, not ignored");
throws(() => W.query(table, "SELECT * FROM t WHERE city = Surat"), /not a value/, "an unquoted text value is refused");
throws(() => W.query(table, "DROP TABLE t"), /only SELECT/, "a DROP is refused");
throws(() => W.query(table, "SELECT * FROM t ORDER BY amount SIDEWAYS"), /ORDER BY/, "a bad ORDER BY is refused");

/* ----------------------------------------------------------------------- chart */

const chartData = W.query(table, "SELECT city, SUM(amount) AS total FROM t GROUP BY city").rows;
const bar = W.chart(chartData, { label: "city", value: "total" });
ok(bar.startsWith("<svg"), "the chart is an SVG");
ok(bar.includes("</svg>"), "…and it closes");
ok((bar.match(/<rect/g) || []).length >= 3, "one bar per row, plus the background");
const line = W.chart(chartData, { label: "city", value: "total", kind: "line" });
ok(line.includes("<polyline"), "the line chart draws a polyline");
ok(line.includes("<circle"), "…with a point per row");
throws(() => W.chart([{ a: "x", b: "y" }], { label: "a", value: "b" }), /no numeric values/, "a chart of no numbers is refused");
const escaped = W.chart([{ l: "<script>", v: 1 }], { label: "l", value: "v" });
ok(!escaped.includes("<script>"), "a label cannot inject markup");
ok(escaped.includes("&lt;script&gt;"), "…it is escaped instead");

/* ---------------------------------------------------------------------- export */

const out = W.toCSV(["a", "b"], [{ a: "x,y", b: 'he said "hi"' }, { a: 1, b: null }]);
eq(out.split("\n")[0], "a,b", "the header is written");
ok(out.includes('"x,y"'), "a comma is quoted");
ok(out.includes('"he said ""hi"""'), "a quote is doubled");
ok(out.split("\n")[2] === "1,", "a null is an empty cell");
eq(W.parseCSV(out).rows[0].a, "x,y", "the export round-trips through the parser");

/* ----------------------------------------------------------------- determinism */

eq(W.query(table, "SELECT city, SUM(amount) AS t FROM t GROUP BY city"),
   W.query(table, "SELECT city, SUM(amount) AS t FROM t GROUP BY city"), "the same query gives the same answer");

console.log("\n  " + pass + " passed, " + failures.length + " failed");
if (failures.length) process.exit(1);

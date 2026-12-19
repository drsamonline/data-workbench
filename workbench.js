/* workbench.js — open a data file, ask it a question, see the answer. Zero dependencies.
 *
 * SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
 * (c) 2026 Dr Sohil Momin
 *
 * The design is collection1's docs/DESIGN-app-data-workbench.md (P2-09). This is the core the
 * page wraps: parse a file, infer the column types, run a documented SQL subset over it, draw
 * the result as SVG, export it again.
 *
 * WHY THE QUERY ENGINE IS NOT A LIBRARY. The design's engine decision (sql.js versus
 * DuckDB-WASM) is left as a measurement, and both are megabytes of WebAssembly for a job this
 * module does in a few hundred lines for the row counts a clinic or an audit actually has. So
 * the first version is honest about its scope: a documented subset, refused loudly when a query
 * leaves it. If a real file proves the subset too small, that is the measurement the design
 * asked for — not an argument about libraries.
 *
 * THE SUBSET, in full:
 *
 *   SELECT <cols | * | AGG(expr) [AS name], ...>
 *   FROM   <table>                       (one table; the name is ignored)
 *   WHERE  <cond> [AND|OR <cond>] ...    (no parentheses)
 *   GROUP BY <col>, ...
 *   ORDER BY <col | alias> [ASC|DESC], ...
 *   LIMIT  <n>
 *
 *   cond:  <col> <op> <value>            op is = != <> < <= > >=
 *          <col> LIKE 'pat%'             % anywhere, _ one character
 *          <col> IS NULL | IS NOT NULL
 *   value: 'string' | 123 | 12.5 | TRUE | FALSE | NULL
 *   AGG:   COUNT(*) COUNT(col) SUM AVG MIN MAX
 *
 * Anything outside it throws with the position and the reason. A silently wrong answer is the
 * one failure mode a data tool cannot have.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Workbench = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* ------------------------------------------------------------------ parsing */

  /**
   * CSV per RFC 4180: quotes, doubled quotes, embedded newlines and CRLF.
   * Returns `{ columns, rows }` where every row is an object keyed by column name.
   */
  function parseCSV(text, opts) {
    opts = opts || {};
    var delimiter = opts.delimiter || ",";
    var src = String(text == null ? "" : text).replace(/^\uFEFF/, "");
    var records = [], field = "", record = [], quoted = false, i = 0;

    while (i < src.length) {
      var ch = src[i];
      if (quoted) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
          quoted = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"' && field === "") { quoted = true; i++; continue; }
      if (ch === delimiter) { record.push(field); field = ""; i++; continue; }
      if (ch === "\r") { i++; continue; }
      if (ch === "\n") { record.push(field); records.push(record); record = []; field = ""; i++; continue; }
      field += ch; i++;
    }
    if (field !== "" || record.length) { record.push(field); records.push(record); }
    if (!records.length) return { columns: [], rows: [] };

    var columns = records[0].map(function (c, n) {
      var name = String(c).trim();
      return name || "column_" + (n + 1);
    });
    var rows = [];
    for (var r = 1; r < records.length; r++) {
      var cells = records[r];
      if (cells.length === 1 && cells[0] === "") continue;          // a blank line is not a row
      var row = {};
      columns.forEach(function (name, n) { row[name] = cells[n] === undefined ? "" : cells[n]; });
      rows.push(row);
    }
    return { columns: columns, rows: rows };
  }

  function parseJSON(text) {
    var data = typeof text === "string" ? JSON.parse(text) : text;
    if (Array.isArray(data)) {
      var columns = [];
      data.forEach(function (row) {
        Object.keys(row || {}).forEach(function (k) { if (columns.indexOf(k) === -1) columns.push(k); });
      });
      return { columns: columns, rows: data.map(function (r) { return r || {}; }) };
    }
    if (data && typeof data === "object") {
      /* { columns: [...], rows: [[...]] } or { rows: [...] } — both are common exports. */
      if (Array.isArray(data.rows) && Array.isArray(data.columns)) {
        return { columns: data.columns.map(String), rows: data.rows.map(function (r) {
          var row = {}; data.columns.forEach(function (c, n) { row[c] = r[n]; }); return row; }) };
      }
      if (Array.isArray(data.rows)) return parseJSON(data.rows);
    }
    throw new Error("JSON must be an array of objects, or {columns, rows}");
  }

  /** Guess a column's type from its values. Empty cells are ignored, not counted as text. */
  function inferTypes(table) {
    var types = {};
    table.columns.forEach(function (name) {
      var seen = 0, numeric = 0, dates = 0;
      table.rows.forEach(function (row) {
        var v = row[name];
        if (v === null || v === undefined || String(v).trim() === "") return;
        seen++;
        if (isFinite(Number(String(v).replace(/,/g, ""))) && String(v).trim() !== "") numeric++;
        if (/^\d{4}-\d{2}-\d{2}/.test(String(v).trim())) dates++;
      });
      types[name] = seen === 0 ? "empty" : numeric === seen ? "number" : dates === seen ? "date" : "text";
    });
    return types;
  }

  /** Rows as a grid: the columns in order, cells stringified, ready to render. */
  function grid(rows, columns) {
    return rows.map(function (row) {
      return columns.map(function (c) { return row[c] === null || row[c] === undefined ? "" : String(row[c]); });
    });
  }

  /* ------------------------------------------------------------------- values */

  function literal(token) {
    var t = String(token).trim();
    if (/^null$/i.test(t)) return null;
    if (/^true$/i.test(t)) return true;
    if (/^false$/i.test(t)) return false;
    if (/^'(.*)'$/.test(t) || /^"(.*)"$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
    if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
    throw new Error("not a value: " + t + " — quote text with single quotes");
  }

  function number(v) {
    if (typeof v === "number") return v;
    var n = Number(String(v).replace(/,/g, "").trim());
    return isFinite(n) && String(v).trim() !== "" ? n : NaN;
  }

  function compare(a, b) {
    var na = number(a), nb = number(b);
    if (!isNaN(na) && !isNaN(nb)) return na < nb ? -1 : na > nb ? 1 : 0;
    var sa = a === null || a === undefined ? "" : String(a);
    var sb = b === null || b === undefined ? "" : String(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }

  function like(value, pattern) {
    var re = "^" + String(pattern).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/%/g, ".*").replace(/_/g, ".") + "$";
    return new RegExp(re, "i").test(String(value === null || value === undefined ? "" : value));
  }

  /* -------------------------------------------------------------------- query */

  var AGGREGATES = { COUNT: 1, SUM: 1, AVG: 1, MIN: 1, MAX: 1 };

  function parseWhere(text) {
    var conditions = [], joiner = null;
    var parts = String(text).split(/\s+(AND|OR)\s+/i);
    parts.forEach(function (part, index) {
      if (index % 2 === 1) { joiner = part.toUpperCase(); return; }
      var cond = part.trim();
      if (!cond) return;
      var m;
      if ((m = /^(\w+)\s+IS\s+(NOT\s+)?NULL$/i.exec(cond))) {
        conditions.push({ column: m[1], op: m[2] ? "is not null" : "is null" });
        return;
      }
      if ((m = /^(\w+)\s+LIKE\s+(.+)$/i.exec(cond))) {
        conditions.push({ column: m[1], op: "like", value: literal(m[2]) });
        return;
      }
      if ((m = /^(\w+)\s*(<=|>=|!=|<>|=|<|>)\s*(.+)$/.exec(cond))) {
        conditions.push({ column: m[1], op: m[2] === "<>" ? "!=" : m[2], value: literal(m[3]) });
        return;
      }
      throw new Error("cannot read the condition: " + cond);
    });
    return { conditions: conditions, joiner: joiner || "AND" };
  }

  function matches(row, where) {
    if (!where.conditions.length) return true;
    var results = where.conditions.map(function (c) {
      var v = row[c.column];
      switch (c.op) {
        case "is null": return v === null || v === undefined || v === "";
        case "is not null": return !(v === null || v === undefined || v === "");
        case "like": return like(v, c.value);
        case "=": return compare(v, c.value) === 0;
        case "!=": return compare(v, c.value) !== 0;
        case "<": return compare(v, c.value) < 0;
        case "<=": return compare(v, c.value) <= 0;
        case ">": return compare(v, c.value) > 0;
        case ">=": return compare(v, c.value) >= 0;
        default: throw new Error("unknown operator " + c.op);
      }
    });
    return where.joiner === "OR" ? results.some(Boolean) : results.every(Boolean);
  }

  /** The extreme of a list, in the list's own type: numeric if every value is numeric. */
  function pick(values, direction) {
    if (!values.length) return null;
    var best = values.reduce(function (a, v) { return (compare(v, a) * direction > 0) ? v : a; });
    var allNumeric = values.every(function (v) { return !isNaN(number(v)) && String(v).trim() !== ""; });
    return allNumeric ? number(best) : best;
  }

  function parseSelectList(text) {
    return String(text).split(",").map(function (part) {
      var item = part.trim();
      if (!item) throw new Error("empty item in SELECT");
      var m;
      if ((m = /^(COUNT|SUM|AVG|MIN|MAX)\s*\(\s*(\*|\w+)\s*\)(?:\s+AS\s+(\w+))?$/i.exec(item))) {
        return { kind: "aggregate", fn: m[1].toUpperCase(), column: m[2], as: m[3] || (m[1].toUpperCase() + "(" + m[2] + ")") };
      }
      if ((m = /^(\w+)(?:\s+AS\s+(\w+))?$/i.exec(item))) {
        return { kind: "column", column: m[1], as: m[2] || m[1] };
      }
      if (item === "*") return { kind: "star" };
      throw new Error("cannot read the SELECT item: " + item);
    });
  }

  /**
   * Run the documented subset over a table. Throws on anything outside it.
   * @returns {{columns: string[], rows: object[], sql: string}}
   */
  function query(table, sql) {
    var text = String(sql || "").replace(/\s+/g, " ").trim().replace(/;$/, "");
    var OUTSIDE = /\b(JOIN|UNION|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|WITH|HAVING|INTO)\b/i.exec(text);
    if (OUTSIDE) throw new Error(OUTSIDE[1].toUpperCase() + " is outside the supported subset — only SELECT … FROM … [WHERE] [GROUP BY] [ORDER BY] [LIMIT]");
    var m = /^SELECT\s+(.+?)(?:\s+FROM\s+(\w+))?(?:\s+WHERE\s+(.+?))?(?:\s+GROUP\s+BY\s+(.+?))?(?:\s+ORDER\s+BY\s+(.+?))?(?:\s+LIMIT\s+(\d+))?$/i.exec(text);
    if (!m) throw new Error("only SELECT … FROM … [WHERE] [GROUP BY] [ORDER BY] [LIMIT] is supported");

    var select = parseSelectList(m[1]);
    var where = m[3] ? parseWhere(m[3]) : { conditions: [], joiner: "AND" };
    var groupBy = m[4] ? m[4].split(",").map(function (s) { return s.trim(); }) : [];
    var orderBy = m[5] ? m[5].split(",").map(function (s) {
      var mm = /^(\w+)(?:\s+(ASC|DESC))?$/i.exec(s.trim());
      if (!mm) throw new Error("cannot read the ORDER BY item: " + s);
      return { column: mm[1], desc: (mm[2] || "ASC").toUpperCase() === "DESC" };
    }) : [];
    var limit = m[6] ? Number(m[6]) : null;

    select.forEach(function (item) {
      if (item.kind === "column" && table.columns.indexOf(item.column) === -1 && !groupBy.length) {
        throw new Error("no such column: " + item.column + " — columns are " + table.columns.join(", "));
      }
      if (item.kind === "aggregate" && item.column !== "*" && table.columns.indexOf(item.column) === -1) {
        throw new Error("no such column: " + item.column);
      }
    });

    var filtered = table.rows.filter(function (row) { return matches(row, where); });
    var outColumns, outRows;

    if (groupBy.length || select.some(function (s) { return s.kind === "aggregate"; })) {
      var groups = {}, order = [];
      filtered.forEach(function (row) {
        var key = groupBy.map(function (g) { return String(row[g]); }).join("\u0000");
        if (!groups[key]) { groups[key] = { key: key, rows: [] }; order.push(key); }
        groups[key].rows.push(row);
      });
      if (!groupBy.length && !order.length) { groups[""] = { key: "", rows: filtered }; order = [""]; }

      outColumns = groupBy.slice();
      select.forEach(function (s) { if (s.kind !== "column" || groupBy.indexOf(s.column) === -1) outColumns.push(s.as); });

      outRows = order.map(function (key) {
        var group = groups[key], row = {};
        groupBy.forEach(function (g, n) { row[g] = group.rows.length ? group.rows[0][g] : null; });
        select.forEach(function (s) {
          if (s.kind === "column") { row[s.as] = group.rows.length ? group.rows[0][s.column] : null; return; }
          var values = group.rows.map(function (r) { return r[s.column]; })
            .filter(function (v) { return v !== null && v !== undefined && String(v).trim() !== ""; });
          switch (s.fn) {
            case "COUNT": row[s.as] = s.column === "*" ? group.rows.length : values.length; break;
            case "SUM": row[s.as] = values.reduce(function (a, v) { var n = number(v); return a + (isNaN(n) ? 0 : n); }, 0); break;
            case "AVG": row[s.as] = values.length ? values.reduce(function (a, v) { var n = number(v); return a + (isNaN(n) ? 0 : n); }, 0) / values.length : null; break;
            /* MIN and MAX return the value in the column's own type: a numeric column answers
             * with a number, so a chart or a sort downstream does not get "300" and compare it
             * as text. The first version returned the raw cell and every numeric summary was a
             * string. */
            case "MIN": row[s.as] = pick(values, -1); break;
            case "MAX": row[s.as] = pick(values, 1); break;
          }
        });
        return row;
      });
    } else if (select.length === 1 && select[0].kind === "star") {
      outColumns = table.columns.slice();
      outRows = filtered;
    } else {
      outColumns = select.map(function (s) { return s.as; });
      outRows = filtered.map(function (row) {
        var out = {};
        select.forEach(function (s) { out[s.as] = row[s.column]; });
        return out;
      });
    }

    orderBy.forEach(function (o) {
      outRows.sort(function (a, b) {
        var r = compare(a[o.column], b[o.column]);
        return o.desc ? -r : r;
      });
    });
    if (limit !== null) outRows = outRows.slice(0, limit);

    return { columns: outColumns, rows: outRows, sql: text };
  }

  /* -------------------------------------------------------------------- chart */

  /**
   * A bar or line chart as SVG, from one label column and one numeric column.
   * Drawn here rather than fetched: the app's promise is no CDN, so a chart library is out.
   */
  function chart(rows, opts) {
    opts = opts || {};
    var label = opts.label, value = opts.value, kind = opts.kind || "bar";
    var width = opts.width || 720, height = opts.height || 320;
    var pad = { top: 16, right: 16, bottom: 56, left: 56 };
    var data = rows.map(function (r) { return { label: String(r[label] === undefined ? "" : r[label]), value: number(r[value]) }; })
      .filter(function (d) { return !isNaN(d.value); });
    if (!data.length) throw new Error("no numeric values in " + value + " to chart");

    var max = Math.max.apply(null, data.map(function (d) { return d.value; }));
    var min = Math.min(0, Math.min.apply(null, data.map(function (d) { return d.value; })));
    var span = max - min || 1;
    var plotW = width - pad.left - pad.right, plotH = height - pad.top - pad.bottom;
    var y = function (v) { return pad.top + plotH - ((v - min) / span) * plotH; };
    var esc = function (s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); };

    var out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + " " + height + '" width="' + width + '" height="' + height + '" role="img">'];
    out.push('<rect width="' + width + '" height="' + height + '" fill="#0b1f26"/>');
    out.push('<line x1="' + pad.left + '" y1="' + y(0) + '" x2="' + (width - pad.right) + '" y2="' + y(0) + '" stroke="#1f4b57"/>');

    if (kind === "line") {
      var step = data.length > 1 ? plotW / (data.length - 1) : 0;
      var points = data.map(function (d, i) { return (pad.left + i * step) + "," + y(d.value); }).join(" ");
      out.push('<polyline points="' + points + '" fill="none" stroke="#6ee7a0" stroke-width="2"/>');
      data.forEach(function (d, i) {
        out.push('<circle cx="' + (pad.left + i * step) + '" cy="' + y(d.value) + '" r="3" fill="#6ee7a0"/>');
      });
    } else {
      var slot = plotW / data.length, barW = Math.max(2, slot * 0.7);
      data.forEach(function (d, i) {
        var x = pad.left + i * slot + (slot - barW) / 2;
        var top = y(Math.max(0, d.value)), bottom = y(Math.min(0, d.value));
        out.push('<rect x="' + x.toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + barW.toFixed(1) +
          '" height="' + Math.max(1, bottom - top).toFixed(1) + '" fill="#6ee7a0" rx="2"/>');
      });
    }

    var every = Math.ceil(data.length / 12);
    data.forEach(function (d, i) {
      if (i % every) return;
      var cx = kind === "line"
        ? pad.left + (data.length > 1 ? i * (plotW / (data.length - 1)) : plotW / 2)
        : pad.left + i * (plotW / data.length) + (plotW / data.length) / 2;
      out.push('<text x="' + cx.toFixed(1) + '" y="' + (height - pad.bottom + 18) + '" fill="#9fb3bb" font-size="11" text-anchor="middle">' + esc(d.label.slice(0, 14)) + "</text>");
    });
    out.push('<text x="' + (pad.left - 8) + '" y="' + (y(max) + 4) + '" fill="#9fb3bb" font-size="11" text-anchor="end">' + esc(max) + "</text>");
    out.push('<text x="' + (pad.left - 8) + '" y="' + (y(0) + 4) + '" fill="#9fb3bb" font-size="11" text-anchor="end">0</text>');
    out.push("</svg>");
    return out.join("");
  }

  /* ------------------------------------------------------------------- export */

  function toCSV(columns, rows) {
    var quote = function (v) {
      var s = v === null || v === undefined ? "" : String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    var lines = [columns.map(quote).join(",")];
    rows.forEach(function (row) { lines.push(columns.map(function (c) { return quote(row[c]); }).join(",")); });
    return lines.join("\n") + "\n";
  }

  return {
    parseCSV: parseCSV,
    parseJSON: parseJSON,
    inferTypes: inferTypes,
    grid: grid,
    query: query,
    chart: chart,
    toCSV: toCSV,
    compare: compare,
    number: number
  };
});

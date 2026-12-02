// RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF/LF, embedded newlines).
// Also strips a UTF-8 BOM and auto-detects ';' or tab delimiters used by some bank exports.
export function parseCsv(text, { maxRows = 20000 } = {}) {
  let s = String(text ?? "");
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const firstLine = s.slice(0, s.indexOf("\n") === -1 ? s.length : s.indexOf("\n"));
  const counts = { ",": (firstLine.match(/,/g) || []).length, ";": (firstLine.match(/;/g) || []).length, "\t": (firstLine.match(/\t/g) || []).length };
  const delim = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] > 0 ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] : ",";
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"' && field === "") q = true;
    else if (c === delim) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
      if (rows.length > maxRows) throw new Error(`more than ${maxRows} rows`);
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  return rows.map((r) => r.map((v) => v.trim()));
}

const norm = (h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Find the header row (within the first 15 rows) that best matches `schema`
 * ({ field: [synonyms...] }) and return objects keyed by field.
 */
export function rowsToObjects(rows, schema, { required = [] } = {}) {
  let best = { idx: -1, map: {}, score: 0 };
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    // Score every (column, field) pair: exact synonym = 1000, else length of the longest
    // synonym contained in the header. Assign greedily from the best score down so each
    // column maps to one field and "IFSC Code" prefers ifsc over code.
    const pairs = [];
    rows[r].forEach((h, i) => {
      const n = norm(h);
      if (!n) return;
      for (const [field, syns] of Object.entries(schema)) {
        let score = 0;
        for (const s of syns.map(norm)) {
          if (n === s) score = Math.max(score, 1000);
          else if (s.length >= 4 && n.includes(s)) score = Math.max(score, s.length);
        }
        if (score) pairs.push({ i, field, score });
      }
    });
    pairs.sort((a, b) => b.score - a.score);
    const map = {}, usedCols = new Set();
    for (const p of pairs) {
      if (map[p.field] !== undefined || usedCols.has(p.i)) continue;
      map[p.field] = p.i;
      usedCols.add(p.i);
    }
    const score = Object.keys(map).length;
    if (score > best.score) best = { idx: r, map, score };
  }
  const missing = required.filter((f) => best.map[f] === undefined);
  if (best.idx < 0 || missing.length) return { ok: false, missing, headerRow: best.idx };
  const out = [];
  for (const r of rows.slice(best.idx + 1)) {
    const o = {};
    for (const [f, i] of Object.entries(best.map)) o[f] = r[i] ?? "";
    out.push(o);
  }
  return { ok: true, items: out, columns: best.map, headerRow: best.idx };
}

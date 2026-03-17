/** Utils.gs — KeepStock v2 (HARDENED)
 *  Utility layer: header detection, text normalization, date parsing, day diff, logging.
 */
var KSv2 = KSv2 || {};

KSv2.Util = {
  // ---------- Timezone ----------
  tz() {
    return Session.getScriptTimeZone();
  },

  // ---------- Text / Header ----------
  // Normalize text: collapse spaces, normalize parentheses spacing, trim.
  norm(s) {
    s = String(s ?? "");
    s = s.replace(/\s+/g, " ").trim();
    // normalize parentheses spacing: "x( y )" -> "x (y)"
    s = s.replace(/\s*\(\s*/g, " (").replace(/\s*\)\s*/g, ")").trim();
    return s;
  },

  // Header equality that tolerates:
  // - different spacing
  // - extra text in parentheses
  // - substring containment
  headerEquals(a, b) {
    a = this.norm(a);
    b = this.norm(b);
    if (!a || !b) return false;
    if (a === b) return true;

    const stripParen = (x) => this.norm(x).replace(/\s*\([^)]*\)\s*/g, "").trim();
    const a2 = stripParen(a);
    const b2 = stripParen(b);
    if (a2 && b2 && a2 === b2) return true;

    // containment check (after normalize)
    if (a.includes(b) || b.includes(a)) return true;

    return false;
  },

  // Find header row (1-based). Scans up to CFG.BEHAVIOR.HEADER_SCAN_ROWS rows.
  // mustHaveHeaders: array of header strings that must exist in the row.
  findHeaderRow_(sheet, mustHaveHeaders) {
    const scanLimit = KSv2?.CFG?.BEHAVIOR?.HEADER_SCAN_ROWS || 200;

    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    const maxRows = Math.min(lastRow, scanLimit);

    if (maxRows < 1 || lastCol < 1) return 1;
    if (!Array.isArray(mustHaveHeaders) || mustHaveHeaders.length === 0) return 1;

    const values = sheet.getRange(1, 1, maxRows, lastCol).getDisplayValues();

    for (let r = 0; r < values.length; r++) {
      const row = values[r].map(v => this.norm(v));
      let ok = true;

      for (const h of mustHaveHeaders) {
        const hh = this.norm(h);
        const found = row.some(cell => this.headerEquals(cell, hh));
        if (!found) { ok = false; break; }
      }

      if (ok) return r + 1;
    }

    // fallback to row 1
    return 1;
  },

  // Build header map: keys => colIndex (1-based) or -1
  // wantedMap: { KEY: "HeaderName", ... }
  buildHeaderMap_(sheet, headerRow, wantedMap) {
    const lastCol = sheet.getLastColumn();
    const row = sheet.getRange(headerRow, 1, 1, lastCol).getDisplayValues()[0];
    const normRow = row.map(v => this.norm(v));

    const out = {};
    Object.keys(wantedMap || {}).forEach(k => {
      const target = this.norm(wantedMap[k]);
      let idx = -1;

      for (let c = 0; c < normRow.length; c++) {
        if (this.headerEquals(normRow[c], target)) { idx = c + 1; break; }
      }
      out[k] = idx;
    });

    return out;
  },

  // ---------- Date ----------
  // Convert various inputs into Date (local time), or null if cannot parse.
  // Supports:
  // - Date object
  // - Google Sheets serial number (days since 1899-12-30)
  // - "dd/mm/yyyy" or "d/m/yyyy"
  // - "yyyy-mm-dd"
  // - "dd/mm/yy" (assumes 20yy for 00-69, 19yy for 70-99)
  toDate(v) {
    if (v === null || v === undefined || v === "") return null;

    // Date object
    if (Object.prototype.toString.call(v) === "[object Date]" && !isNaN(v)) {
      return v;
    }

    // Numeric serial date (from getValues())
    if (typeof v === "number" && isFinite(v)) {
      // Google Sheets epoch: 1899-12-30
      const epoch = new Date(1899, 11, 30);
      const d = new Date(epoch.getTime() + v * 24 * 3600 * 1000);
      return isNaN(d) ? null : d;
    }

    const s = String(v).trim();
    if (!s) return null;

    // dd/mm/yyyy
    let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));

    // dd/mm/yy
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    if (m) {
      const yy = Number(m[3]);
      const fullYear = (yy <= 69) ? (2000 + yy) : (1900 + yy);
      return new Date(fullYear, Number(m[2]) - 1, Number(m[1]));
    }

    // yyyy-mm-dd
    m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));

    // STRICT: avoid locale-dependent parsing as much as possible.
    // Fallback only when string looks ISO-like (contains month name) or full DateTime.
    // Otherwise return null to prevent silent wrong dates.
    const looksSafeFallback =
      /\d{4}.*\d{1,2}.*\d{1,2}/.test(s) || /[A-Za-z]/.test(s) || s.includes("T");
    if (looksSafeFallback) {
      const d = new Date(s);
      return isNaN(d) ? null : d;
    }

    return null;
  },

  // Normalize date to start of day (00:00:00) local time.
  startOfDay(d) {
    if (!d) return null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  },

  fmtDMY(d) {
    if (!d) return "";
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const yy = d.getFullYear();
    return `${dd}/${mm}/${yy}`;
  },

  toYM(d) {
    if (!d) return "";
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    return `${yyyy}-${mm}`;
  },

  maxDate(a, b) {
    if (!a && !b) return null;
    if (a && !b) return a;
    if (!a && b) return b;
    return (a.getTime() >= b.getTime()) ? a : b;
  },

  // Days difference: today - due (both normalized to start of day).
  // Returns:
  // - integer days (negative => not due yet)
  // - null if inputs invalid
  daysBetween(today, due) {
    if (!today || !due) return null;

    const t1 = this.startOfDay(today);
    const t2 = this.startOfDay(due);
    if (!t1 || !t2) return null;

    const MS_PER_DAY = 24 * 3600 * 1000;
    return Math.floor((t1.getTime() - t2.getTime()) / MS_PER_DAY);
  },

  // ---------- Logging ----------
  safeJson_(obj) {
    try {
      return obj ? JSON.stringify(obj) : "";
    } catch (e) {
      // prevent logging from crashing business logic
      return String(obj);
    }
  },

  log(event, obj) {
    const ss = SpreadsheetApp.getActive();
    const name = KSv2?.CFG?.APP?.LOG_SHEET || "KS_Log";
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);

    // Ensure header exists
    if (sh.getLastRow() === 0 || sh.getRange(1, 1).getDisplayValue() !== "เวลา") {
      sh.clear();
      sh.getRange(1, 1, 1, 3).setValues([["เวลา", "เหตุการณ์", "รายละเอียด"]]);
    }

    const detail = this.safeJson_(obj);

    // Avoid appendRow (slower on large sheets); write to next row directly
    const r = sh.getLastRow() + 1;
    sh.getRange(r, 1, 1, 3).setValues([[new Date(), event, detail]]);
  },
};

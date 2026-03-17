/**
 * OCW_RunLog.gs (SAFE REPLACE - FULL FILE)
 * Version: OCW_RUNLOG_2026-02-10A
 *
 * Purpose:
 * - Central run log sheet for OpenClaw (OCW_)
 * - Append-only log for auditing & debugging
 *
 * Output sheet:
 * - OCW_RunLog
 *
 * Rules:
 * - No onOpen(), no menu
 * - Safe even if called with partial fields
 */

// =====================================================
// CONFIG
// =====================================================
const OCW_RUNLOG_CFG = {
  SHEET_NAME: "OCW_RunLog",
  HEADERS: [
    "ts",
    "trace_id",
    "action",
    "ok",
    "intent",
    "channel",
    "sender_id",
    "lead_id",
    "summary",
    "error_code",
    "error_message"
  ],
  MAX_CELL_LEN: 5000
};

// =====================================================
// PUBLIC API
// =====================================================

/**
 * Initialize log sheet (create + set header if needed)
 * @return {GoogleAppsScript.Spreadsheet.Sheet}
 */
function OCW_RunLog_init() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(OCW_RUNLOG_CFG.SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(OCW_RUNLOG_CFG.SHEET_NAME);
    sh.getRange(1, 1, 1, OCW_RUNLOG_CFG.HEADERS.length).setValues([OCW_RUNLOG_CFG.HEADERS]);
    return sh;
  }

  // ensure header exists
  if (sh.getLastRow() < 1) {
    sh.getRange(1, 1, 1, OCW_RUNLOG_CFG.HEADERS.length).setValues([OCW_RUNLOG_CFG.HEADERS]);
    return sh;
  }

  // if header row mismatched or empty, do minimal repair: fill empty cells only
  const lastCol = Math.max(sh.getLastColumn(), OCW_RUNLOG_CFG.HEADERS.length);
  const row1 = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  let changed = false;
  for (let i = 0; i < OCW_RUNLOG_CFG.HEADERS.length; i++) {
    if (!row1[i]) {
      row1[i] = OCW_RUNLOG_CFG.HEADERS[i];
      changed = true;
    }
  }
  if (changed) sh.getRange(1, 1, 1, lastCol).setValues([row1]);

  return sh;
}

/**
 * Write a log record (safe)
 * @param {object} meta
 * meta fields (all optional):
 * - trace_id, action, ok, intent, channel, sender_id, lead_id, summary
 * - error: { code, message }
 */
function OCW_RunLog_write(meta) {
  try {
    const sh = OCW_RunLog_init();
    const m = (meta && typeof meta === "object") ? meta : {};

    const ts = new Date().toISOString();

    const traceId = OCW__str(m.trace_id || "");
    const action = OCW__str(m.action || "");
    const ok = (m.ok === true) ? "TRUE" : (m.ok === false ? "FALSE" : "");

    const intent = OCW__str(m.intent || "");
    const channel = OCW__str(m.channel || "");
    const senderId = OCW__str(m.sender_id || "");
    const leadId = OCW__str(m.lead_id || "");

    const summary = OCW__clip(OCW__str(m.summary || ""), OCW_RUNLOG_CFG.MAX_CELL_LEN);

    const errCode = OCW__str(m.error_code || (m.error && m.error.code) || "");
    const errMsg = OCW__clip(OCW__str(m.error_message || (m.error && m.error.message) || ""), 1000);

    sh.appendRow([ts, traceId, action, ok, intent, channel, senderId, leadId, summary, errCode, errMsg]);
    return { ok: true };
  } catch (e) {
    // never throw: logging must not break business flow
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

/**
 * Convenience: log from a response object {ok,action,data,error,trace_id}
 * @param {object} req
 * @param {object} res
 * @param {object=} extra { intent?, lead_id?, summary? }
 */
function OCW_RunLog_writeFromReqRes(req, res, extra) {
  const ex = (extra && typeof extra === "object") ? extra : {};
  const r = (res && typeof res === "object") ? res : {};

  const err = r.error || null;

  return OCW_RunLog_write({
    trace_id: (r.trace_id || (req && req.trace_id) || ""),
    action: (r.action || (req && req.action) || ""),
    ok: (r.ok === true),
    intent: ex.intent || (req && req.intent) || "",
    channel: (req && req.channel) || "",
    sender_id: (req && req.sender_id) || "",
    lead_id: ex.lead_id || (req && req.lead_id) || "",
    summary: ex.summary || "",
    error: err ? { code: err.code, message: err.message } : null
  });
}

// =====================================================
// PRIVATE HELPERS (local; avoid dependency loops)
// =====================================================

function OCW__str(v) {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

function OCW__clip(s, maxLen) {
  if (!s) return "";
  const m = maxLen || 1000;
  if (s.length <= m) return s;
  return s.slice(0, m - 3) + "...";
}

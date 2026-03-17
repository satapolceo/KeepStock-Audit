/**
 * OpenClaw_MKT_Leads.gs (SAFE REPLACE - FULL FILE)
 * Version: OPENCLAW_MKT_LEADS_2026-02-09D
 *
 * Actions:
 * - lead_create_customer
 * - lead_update_customer
 * - lead_get
 *
 * Writes:
 * - MKT_CUSTOMER_LEADS
 *
 * NO onOpen(), NO onInstall()
 */

// ==============================
// 0) CONFIG (GLOBAL GUARDED)  ✅ กันประกาศซ้ำ
// ==============================
(function () {
  if (!globalThis.OPENCLAW_LEADS_CFG) {
    globalThis.OPENCLAW_LEADS_CFG = {
      SHEET_CUSTOMER_LEADS: "MKT_CUSTOMER_LEADS",

      REQUIRED_HEADERS_CREATE: [
        "lead_id","lead_type","lead_status","channel","sender_id","name","phone","email",
        "initial_message","last_message_text","last_contact_at","created_at","updated_at",
        "need_size_sqm_min","need_size_sqm_max","need_budget_min","need_budget_max","need_duration_months",
        "need_floor_preference","need_move_in_date",
        "offered_room_id","quote_id","quote_pdf_url","visit_id","visit_datetime",
        "followup_status","followup_round","followup_last_sent_at",
        "lost_reason","closed_at","notes"
      ],

      REQUIRED_HEADERS_UPDATE: [
        "lead_id",
        "lead_status",
        "followup_status",
        "followup_round",
        "followup_last_sent_at",
        "is_paused",
        "paused_at",
        "is_closed",
        "closed_at",
        "lost_reason",
        "last_message_text",
        "followup_note",
        "updated_at",
        "updated_by",
        "updated_channel"
      ],

      DEFAULT_LEAD_TYPE: "WAREHOUSE_RENT",
      DEFAULT_LEAD_STATUS: "NEW",
      DEFAULT_FOLLOWUP_STATUS: "OPEN",
      DEFAULT_FOLLOWUP_ROUND: 0
    };
  }
})();

// ==============================
// 1) ACTION: lead_create_customer
// ==============================
function MKT_leadCreateCustomer_action_(req) {
  try {
    const CFG = globalThis.OPENCLAW_LEADS_CFG;
    const traceId = (req && req.trace_id) ? String(req.trace_id) : _trace_();
    const nowIso = new Date().toISOString();

    const payload = (req && req.payload) ? req.payload : {};
    const lead = payload.lead || {};

    const channel = _s_(lead.channel) || _s_(req && req.channel);
    const senderId = _s_(lead.sender_id) || _s_(req && req.sender_id);

    const name = _s_(lead.name);
    const phone = _s_(lead.phone); // ✅ force string
    const email = _s_(lead.email);
    const msg = _s_(lead.message);

    if (!msg) return _respErr_("VALIDATION_ERROR", req, "lead.message is required", { field: "lead.message" });

    const needs = lead.needs || {};
    const sizeMin = _numOrBlank_(needs.size_sqm_min);
    const sizeMax = _numOrBlank_(needs.size_sqm_max);
    const budMin  = _numOrBlank_(needs.budget_min);
    const budMax  = _numOrBlank_(needs.budget_max);
    const duration = _numOrBlank_(needs.duration_months);
    const floorPref = _s_(needs.floor_preference);
    const moveIn = _ymdOrBlank_(needs.move_in_date);

    const sh = _leadSheet_();
    if (!sh) return _respErr_("SHEET_NOT_FOUND", req, "Missing sheet MKT_CUSTOMER_LEADS", { sheet: CFG.SHEET_CUSTOMER_LEADS });

    const header = _getHeader_(sh);
    const idx = _idxMap_(header);

    // ensure columns exist (append missing safely)
    _ensureHeaders_(sh, idx, CFG.REQUIRED_HEADERS_CREATE);

    // rebuild map after ensure
    const header2 = _getHeader_(sh);
    const idx2 = _idxMap_(header2);

    const leadId = _newLeadId_();
    const row = new Array(header2.length).fill("");

    _set_(row, idx2, "lead_id", leadId);
    _set_(row, idx2, "lead_type", CFG.DEFAULT_LEAD_TYPE);
    _set_(row, idx2, "lead_status", CFG.DEFAULT_LEAD_STATUS);

    _set_(row, idx2, "channel", channel);
    _set_(row, idx2, "sender_id", senderId);

    _set_(row, idx2, "name", name);
    _set_(row, idx2, "phone", phone);
    _set_(row, idx2, "email", email);

    _set_(row, idx2, "initial_message", msg);
    _set_(row, idx2, "last_message_text", msg);
    _set_(row, idx2, "last_contact_at", nowIso);
    _set_(row, idx2, "created_at", nowIso);
    _set_(row, idx2, "updated_at", nowIso);

    _set_(row, idx2, "need_size_sqm_min", sizeMin);
    _set_(row, idx2, "need_size_sqm_max", sizeMax);
    _set_(row, idx2, "need_budget_min", budMin);
    _set_(row, idx2, "need_budget_max", budMax);
    _set_(row, idx2, "need_duration_months", duration);
    _set_(row, idx2, "need_floor_preference", floorPref);
    _set_(row, idx2, "need_move_in_date", moveIn);

    _set_(row, idx2, "followup_status", CFG.DEFAULT_FOLLOWUP_STATUS);
    _set_(row, idx2, "followup_round", CFG.DEFAULT_FOLLOWUP_ROUND);

    sh.appendRow(row);

    return _respOk_("lead_create_customer", req, {
      lead_id: leadId,
      lead_status: CFG.DEFAULT_LEAD_STATUS,
      followup_status: CFG.DEFAULT_FOLLOWUP_STATUS,
      written_to: CFG.SHEET_CUSTOMER_LEADS,
      written_at: nowIso
    });

  } catch (e) {
    return _respErr_("EXCEPTION", req, String(e && e.message ? e.message : e), { stack: String(e && e.stack ? e.stack : "") });
  }
}

// ==============================
// 2) ACTION: lead_update_customer
// ==============================
function MKT_leadUpdateCustomer_action_(req) {
  try {
    const CFG = globalThis.OPENCLAW_LEADS_CFG;
    const sh = _leadSheet_();
    if (!sh) return _respErr_("SHEET_NOT_FOUND", req, "Missing sheet MKT_CUSTOMER_LEADS");

    const leadId = _s_(req && req.lead_id);
    if (!leadId) return _respErr_("MISSING_LEAD_ID", req, "Missing lead_id");

    // ensure headers exist
    const header = _getHeader_(sh);
    const idx = _idxMap_(header);
    _ensureHeaders_(sh, idx, CFG.REQUIRED_HEADERS_UPDATE);

    const header2 = _getHeader_(sh);
    const idx2 = _idxMap_(header2);

    const rowIndex = _findRowByLeadId_(sh, idx2, leadId);
    if (rowIndex === -1) return _respErr_("LEAD_NOT_FOUND", req, `ไม่พบ lead_id: ${leadId}`);

    const nowIso = new Date().toISOString();
    const current = _readRowByHeader_(sh, rowIndex, idx2);

    const nextStatus = _s_(req && req.status);
    const pause = (req && typeof req.pause === "boolean") ? req.pause : null;
    const close = (req && typeof req.close === "boolean") ? req.close : null;
    const lostReason = (req && req.lost_reason != null) ? _s_(req.lost_reason) : "";
    const followInc = (req && typeof req.followup_inc === "boolean") ? req.followup_inc : true;

    const byChannel = _s_(req && req.by_channel);
    const byUser = _s_(req && req.by_user);

    if (nextStatus) {
      const ALLOWED = ["NEW","QUALIFYING","QUOTED","VISIT_SCHEDULED","WON","LOST"];
      if (ALLOWED.indexOf(nextStatus) === -1) return _respErr_("INVALID_STATUS", req, `Invalid status: ${nextStatus}`, { allowed: ALLOWED });
    }

    let leadStatus = _s_(current.lead_status);
    if (nextStatus) leadStatus = nextStatus;

    let isPaused = _toBool_(current.is_paused);
    let isClosed = _toBool_(current.is_closed);
    let pausedAt = _s_(current.paused_at);
    let closedAt = _s_(current.closed_at);
    let currentLost = _s_(current.lost_reason);

    // pause toggle
    if (pause === true) { isPaused = true; pausedAt = pausedAt || nowIso; }
    if (pause === false) { isPaused = false; pausedAt = ""; }

    // explicit close toggle
    if (close === true) { isClosed = true; closedAt = closedAt || nowIso; }
    if (close === false) { isClosed = false; closedAt = ""; }

    // status-driven close
    if (leadStatus === "WON" || leadStatus === "LOST") {
      isClosed = true;
      closedAt = closedAt || nowIso;
    }

    // ✅ REOPEN RULE: status ไม่ใช่ LOST/WON และไม่ได้สั่ง close=true => เปิดใหม่ + ล้าง lost_reason
    const isReopen = !!(leadStatus && leadStatus !== "LOST" && leadStatus !== "WON" && close !== true);
    if (isReopen) {
      isClosed = false;
      closedAt = "";
      currentLost = "";
    }

    // lost_reason set
    let nextLost = currentLost;
    if ((leadStatus === "LOST" || close === true) && lostReason) nextLost = lostReason;
    if (isReopen) nextLost = "";

    // followup round
    let round = _toInt_(current.followup_round, 0);
    if (followInc) round += 1;

    // followup status
    let followStatus = "OPEN";
    if (isClosed) followStatus = "CLOSED";
    else if (isPaused) followStatus = "PAUSED";

    const updates = {};
    if (nextStatus) updates["lead_status"] = leadStatus;

    updates["followup_status"] = followStatus;
    if (followInc) updates["followup_round"] = round;

    updates["followup_last_sent_at"] = nowIso;

    if (pause !== null) {
      updates["is_paused"] = isPaused ? "TRUE" : "FALSE";
      updates["paused_at"] = pausedAt;
    }

    // ✅ เขียนทุกครั้ง เพื่อให้ reopen เคลียร์ได้แน่นอน
    updates["is_closed"] = isClosed ? "TRUE" : "FALSE";
    updates["closed_at"] = closedAt;
    updates["lost_reason"] = nextLost;

    if (req && req.last_message_text != null) updates["last_message_text"] = _s_(req.last_message_text);
    if (req && req.followup_note != null) updates["followup_note"] = _s_(req.followup_note);

    updates["updated_at"] = nowIso;
    if (byUser) updates["updated_by"] = byUser;
    if (byChannel) updates["updated_channel"] = byChannel;

    _writeRowByHeader_(sh, rowIndex, idx2, updates);

    return _respOk_("lead_update_customer", req, { lead_id: leadId, row: rowIndex, updated: updates });

  } catch (e) {
    return _respErr_("EXCEPTION", req, String(e && e.message ? e.message : e), { stack: String(e && e.stack ? e.stack : "") });
  }
}

// ==============================
// 3) ACTION: lead_get
// ==============================
function MKT_leadGet_action_(req) {
  try {
    const sh = _leadSheet_();
    if (!sh) return _respErr_("SHEET_NOT_FOUND", req, "Missing sheet MKT_CUSTOMER_LEADS");

    const leadId = _s_(req && req.lead_id);
    if (!leadId) return _respErr_("MISSING_LEAD_ID", req, "Missing lead_id");

    const header = _getHeader_(sh);
    const idx = _idxMap_(header);

    if (idx["lead_id"] === undefined) return _respErr_("HEADER_MISSING", req, "Missing header: lead_id");

    const rowIndex = _findRowByLeadId_(sh, idx, leadId);
    if (rowIndex === -1) return _respErr_("LEAD_NOT_FOUND", req, `ไม่พบ lead_id: ${leadId}`);

    const lead = _readRowByHeader_(sh, rowIndex, idx);

    // normalize booleans + phone as string
    lead.phone = _s_(lead.phone);
    lead.is_paused = _toBool_(lead.is_paused);
    lead.is_closed = _toBool_(lead.is_closed);

    return _respOk_("lead_get", req, { lead_id: leadId, row: rowIndex, lead: lead });

  } catch (e) {
    return _respErr_("EXCEPTION", req, String(e && e.message ? e.message : e), { stack: String(e && e.stack ? e.stack : "") });
  }
}

// ==============================
// 4) TESTS (direct)  ✅ ไม่ผ่าน dispatcher ก็เทสได้
// ==============================
function TEST_lead_create_customer() {
  const req = {
    action: "lead_create_customer",
    trace_id: "TEST-" + new Date().getTime(),
    channel: "LINE",
    sender_id: "U-TEST-001",
    payload: {
      lead: {
        name: "คุณทดสอบ",
        phone: "0892020194",
        email: "test@example.com",
        message: "สนใจเช่าห้อง ชั้น 1 ขนาดประมาณ 40 ตรม. งบไม่เกิน 70000",
        needs: { size_sqm_min: 35, size_sqm_max: 45, budget_max: 70000, floor_preference: "ชั้น 1" }
      }
    }
  };
  const res = MKT_leadCreateCustomer_action_(req);
  Logger.log(JSON.stringify(res, null, 2));
  return res;
}

// ==============================
// 5) HELPERS
// ==============================
function _leadSheet_() {
  const ss = SpreadsheetApp.getActive();
  return ss.getSheetByName(globalThis.OPENCLAW_LEADS_CFG.SHEET_CUSTOMER_LEADS);
}

function _getHeader_(sh) {
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(x => String(x || "").trim());
}

function _idxMap_(headerArr) {
  const m = {};
  for (let i = 0; i < headerArr.length; i++) if (headerArr[i]) m[headerArr[i]] = i;
  return m;
}

function _ensureHeaders_(sh, idx, requiredHeaders) {
  const missing = [];
  for (const h of requiredHeaders) if (idx[h] === undefined) missing.push(h);
  if (!missing.length) return;

  const startCol = sh.getLastColumn() + 1;
  sh.getRange(1, startCol, 1, missing.length).setValues([missing]);
}

function _set_(row, idx, key, val) {
  if (idx[key] === undefined) return;
  row[idx[key]] = (val === null || val === undefined) ? "" : val;
}

function _readRowByHeader_(sh, rowIndex, idx) {
  const maxCol = sh.getLastColumn();
  const values = sh.getRange(rowIndex, 1, 1, maxCol).getValues()[0];
  const obj = {};
  Object.keys(idx).forEach(k => obj[k] = values[idx[k]]);
  return obj;
}

function _writeRowByHeader_(sh, rowIndex, idx, updates) {
  Object.keys(updates).forEach(k => {
    if (idx[k] === undefined) return;
    sh.getRange(rowIndex, idx[k] + 1).setValue(updates[k]);
  });
}

function _findRowByLeadId_(sh, idx, leadId) {
  const col = idx["lead_id"] + 1;
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return -1;
  const vals = sh.getRange(2, col, lastRow - 1, 1).getValues();
  for (let i = 0; i < vals.length; i++) if (_s_(vals[i][0]) === leadId) return i + 2;
  return -1;
}

function _newLeadId_() {
  const t = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMdd-HHmmss");
  const r = Math.floor(Math.random() * 100000).toString().padStart(5, "0");
  return "LEAD-" + t + "-" + r;
}

function _s_(x) {
  if (x === null || x === undefined) return "";
  return String(x).trim();
}

function _numOrBlank_(x) {
  if (x === null || x === undefined || x === "") return "";
  const n = Number(x);
  return isFinite(n) ? n : "";
}

function _ymdOrBlank_(x) {
  const s = _s_(x);
  if (!s) return "";
  const p = s.split("-");
  if (p.length === 3 && p[0].length === 4) return s;
  return "";
}

function _toInt_(x, defVal) {
  const n = parseInt(String(x || "").replace(/[^\d\-]/g, ""), 10);
  return isNaN(n) ? defVal : n;
}

function _toBool_(x) {
  if (x === true) return true;
  if (x === false) return false;
  const s = _s_(x).toUpperCase();
  return (s === "TRUE" || s === "YES" || s === "1");
}

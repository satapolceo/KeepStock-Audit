/** OCW_Dispatch.gs (SAFE REPLACE)
 * Version: OCW_DISPATCH_2026-02-17A
 * PATCH:
 * - rooms_available: ถ้ามี req.data.criteria -> map เข้า req.needs + req.limit ก่อนส่งต่อให้ OPENCLAW_dispatch
 */

function OCW_CORE_dispatch(req) {
  // wrapper เพื่อความเข้ากันได้ (ถ้ามีไฟล์อื่นเรียกชื่อเดิม)
  return OCW_CORE_dispatch__20260217A(req);
}

function OCW_CORE_dispatch__20260217A(req) {
  const traceId = (req && req.trace_id) ? String(req.trace_id) : OCW_UTIL_traceId_("OCW");
  try {
    const action = (req && req.action) ? String(req.action).trim() : "";
    if (!action) return OCW_RESP_err("BAD_REQ", "Missing action", { req: req || null }, traceId);

    if (action === "ping") {
      return OCW_RESP_ok("ping", {
        message: "pong",
        now: new Date().toISOString(),
        version: "OCW_DISPATCH_2026-02-17A"
      }, traceId);
    }

    if (action === "message_ingest") {
      if (typeof OCW_MSG_messageIngest === "function") return OCW_MSG_messageIngest(req, traceId);
      if (typeof OCW_MessageIngest_handle === "function") return OCW_MessageIngest_handle(req, traceId);
      return OCW_RESP_err("MISSING_HANDLER", "Missing handler: message_ingest", { tried: ["OCW_MSG_messageIngest", "OCW_MessageIngest_handle"] }, traceId);
    }

    // ✅ PATCH จุดสำคัญ: ทำให้ criteria มีผล แม้ OPENCLAW_dispatch จะเป็นตัวเก่า
    let forwardReq = Object.assign({}, req, { trace_id: traceId });

    if (action === "rooms_available") {
      const criteria = OCW_REQ_getCriteria_(forwardReq);
      const mappedNeeds = OCW_REQ_mapCriteriaToNeeds_(criteria);

      // ใส่เข้า needs/ne​eds_json ให้ legacy อ่านได้
      if (Object.keys(mappedNeeds).length) {
        forwardReq.needs = Object.assign({}, (forwardReq.needs || {}), mappedNeeds);
        forwardReq.needs_json = forwardReq.needs; // ส่งเป็น object ได้ (ปลายทาง parseSafe รับ)
      }

      // limit ให้มีผล
      if (criteria && criteria.limit !== undefined && criteria.limit !== null && criteria.limit !== "") {
        forwardReq.limit = OCW_UTIL_int_(criteria.limit, forwardReq.limit || null);
      }
    }

    if (typeof OPENCLAW_dispatch === "function") {
      const legacyRes = OPENCLAW_dispatch(forwardReq);
      if (legacyRes && typeof legacyRes === "object") return legacyRes;
    }

    return OCW_RESP_err(
      "UNKNOWN_ACTION",
      "Unknown action: " + action,
      { allowed: ["ping","message_ingest","lead_create_customer","lead_get","lead_update_customer","lead_add_message","rooms_available"] },
      traceId
    );

  } catch (e) {
    return OCW_RESP_err("EXCEPTION", String(e && e.message ? e.message : e), { stack: String(e && e.stack ? e.stack : "") }, traceId);
  }
}

function OCW_RESP_ok(action, data, traceId) {
  return { ok: true, action: String(action || ""), data: data || {}, error: null, trace_id: traceId || OCW_UTIL_traceId_("OCW") };
}
function OCW_RESP_err(code, message, details, traceId) {
  return { ok: false, action: (details && details.req && details.req.action) ? String(details.req.action) : "UNKNOWN", data: null, error: { code: String(code||"ERR"), message: String(message||"Error"), details: details||{} }, trace_id: traceId || OCW_UTIL_traceId_("OCW") };
}
function OCW_UTIL_traceId_(prefix) {
  const p = prefix || "OCW";
  return p + "-" + Date.now() + "-" + Math.floor(Math.random() * 100000);
}

// =====================================================
// OCW_* (APPEND-ONLY HELPERS)  [NEW]
// =====================================================

function OCW_REQ_getCriteria_(req) {
  const r = (req && typeof req === "object") ? req : {};
  const d = (r.data && typeof r.data === "object") ? r.data : null;

  if (d && d.criteria && typeof d.criteria === "object") return d.criteria;
  if (r.criteria && typeof r.criteria === "object") return r.criteria;

  if (d && typeof d === "object") {
    const keys = Object.keys(d);
    if (keys.indexOf("vacant_only") >= 0 || keys.indexOf("limit") >= 0 || keys.indexOf("size_sqm_min") >= 0 || keys.indexOf("budget_max") >= 0) {
      return d;
    }
  }
  return {};
}

function OCW_REQ_mapCriteriaToNeeds_(criteria) {
  const c = (criteria && typeof criteria === "object") ? criteria : {};
  const out = {};

  if (c.vacant_only !== undefined) out.vacant_only = OCW_UTIL_bool_(c.vacant_only);

  const roomPrefix = OCW_UTIL_firstNonEmpty_([c.room_prefix, c.roomPrefix, c.prefix]);
  if (roomPrefix) out.room_prefix = String(roomPrefix).trim();

  const payCycle = OCW_UTIL_firstNonEmpty_([c.pay_cycle, c.payCycle, c.cycle]);
  if (payCycle) out.pay_cycle = payCycle;

  const minS = OCW_UTIL_firstNonNull_([c.size_sqm_min, c.min_sqm, c.min]);
  const maxS = OCW_UTIL_firstNonNull_([c.size_sqm_max, c.max_sqm, c.max]);
  if (minS !== null && minS !== undefined) out.min_sqm = OCW_UTIL_num_(minS);
  if (maxS !== null && maxS !== undefined) out.max_sqm = OCW_UTIL_num_(maxS);

  const bud = OCW_UTIL_firstNonNull_([c.budget_max, c.max_rent, c.rent_max, c.maxBudget]);
  if (bud !== null && bud !== undefined) out.budget_max = OCW_UTIL_num_(bud);

  return out;
}

function OCW_UTIL_firstNonEmpty_(arr) {
  if (!arr || !arr.length) return "";
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v === null || v === undefined) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return "";
}

function OCW_UTIL_firstNonNull_(arr) {
  if (!arr || !arr.length) return null;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v !== null && v !== undefined && v !== "") return v;
  }
  return null;
}

function OCW_UTIL_bool_(v) {
  if (v === true || v === false) return v;
  const s = String(v).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes" || s === "y") return true;
  if (s === "false" || s === "0" || s === "no" || s === "n") return false;
  return !!v;
}

function OCW_UTIL_int_(v, def) {
  const n = parseInt(v, 10);
  return isNaN(n) ? def : n;
}

function OCW_UTIL_num_(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}
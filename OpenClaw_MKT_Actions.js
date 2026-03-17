/**
 * OpenClaw_MKT_Actions.gs (SAFE REPLACE - FULL FILE)
 * Version: OPENCLAW_MKT_ACTIONS_2026-02-09C
 *
 * FIXES:
 * 1) active boolean/string -> normalized (no more active:false when TRUE)
 * 2) contract_end parsing -> supports Date object and Date-string (days_to_expire works)
 * 3) vacant fallback -> treat tenant_name "ว่าง"/"-"/"VACANT" as empty; and/or status_raw contains "ห้องว่าง"
 *
 * Action implemented:
 * - rooms_available  (Marketing-first v1)
 */

const OPENCLAW_MKT_CFG = {
  SHEET_ROOMS_CACHE: "MKT_ROOMS_CACHE",
  SHEET_DB: "DB",
  DB_HEADERS: { ROOM: "ห้อง", AGENT_ID: "Agent ID", AGENT_NAME: "Agent Name" },
  EXPIRING_SOON_DAYS: 30
};

/**
 * rooms_available criteria:
 * {
 *  only_vacant?: boolean (default true)
 *  floor?: "ชั้น 1"|"ชั้น 2"
 *  agent_id?: string
 *  exclude_expiring_soon?: boolean (default false)
 *  size_sqm_min/max?: number
 *  budget_min/max?: number  (rent_monthly)
 * }
 */
function MKT_roomsAvailable_action_(req) {
  const traceId = (req && req.trace_id) ? String(req.trace_id) : _trace_();
  const payload = (req && req.payload) ? req.payload : {};
  const criteria = payload.criteria || {};

  const onlyVacant = (criteria.only_vacant === undefined) ? true : !!criteria.only_vacant;
  const excludeExpSoon = !!criteria.exclude_expiring_soon;

  const sizeMin = _numOrNull_(criteria.size_sqm_min);
  const sizeMax = _numOrNull_(criteria.size_sqm_max);
  const budMin = _numOrNull_(criteria.budget_min);
  const budMax = _numOrNull_(criteria.budget_max);

  const floor = criteria.floor ? String(criteria.floor).trim() : "";
  const agentId = criteria.agent_id ? String(criteria.agent_id).trim() : "";

  const cache = _loadRoomsCache_();
  if (!cache.ok) return _respErr_(cache.error || "CACHE_ERROR", req, cache.message || "Cannot load rooms cache", cache.details, traceId);

  const agentMap = (agentId) ? _buildAgentMapFromDB_() : null;
  if (agentId && (!agentMap || !agentMap.ok)) {
    return _respErr_("DB_AGENT_MAP_ERROR", req, "Cannot build agent map from DB", agentMap && agentMap.details ? agentMap.details : {}, traceId);
  }

  const now = new Date();
  const expDays = OPENCLAW_MKT_CFG.EXPIRING_SOON_DAYS;

  const out = [];
  for (const r of cache.rooms) {
    const isActive = _isTrue_(r.active);
    if (!isActive) continue;

    const isVacant = _isVacantByCache_(r); // NEW: robust vacant detection
    if (onlyVacant && !isVacant) continue;

    if (floor && r.floor !== floor) continue;

    if (sizeMin !== null && r.size_sqm !== null && r.size_sqm < sizeMin) continue;
    if (sizeMax !== null && r.size_sqm !== null && r.size_sqm > sizeMax) continue;

    if (budMin !== null && r.rent_monthly !== null && r.rent_monthly < budMin) continue;
    if (budMax !== null && r.rent_monthly !== null && r.rent_monthly > budMax) continue;

    const endDate = _toDate_(r.contract_end);
    const daysToExpire = endDate ? _daysDiff_(now, endDate) : null;
    const isExpSoon = (daysToExpire !== null) ? (daysToExpire >= 0 && daysToExpire <= expDays) : false;
    if (excludeExpSoon && isExpSoon) continue;

    let agent_id = null, agent_name = null;
    if (agentId) {
      const am = agentMap.map[r.room_id];
      agent_id = am ? (am.agent_id || "") : "";
      agent_name = am ? (am.agent_name || "") : "";
      if (agent_id !== agentId) continue;
    }

    out.push({
  room_id: r.room_id,
  size_sqm: r.size_sqm,
  availability: isVacant ? "VACANT" : (r.availability || "UNKNOWN"),
  rent_monthly: _rentFallback_(r),  // ✅ PATCH: fallback price
  deposit: r.deposit,
  floor: r.floor,
  zone: r.zone,
  active: isActive,
  tenant_name: r.tenant_name,
  contract_end: endDate ? Utilities.formatDate(endDate, Session.getScriptTimeZone(), "yyyy-MM-dd") : null,
  days_to_expire: daysToExpire,
  is_expiring_soon: isExpSoon,
  agent_id: agent_id || null,
  agent_name: agent_name || null,
  note: r.note || null
  });
  }

  return {
    ok: true,
    action: "rooms_available",
    trace_id: traceId,
    data: {
      matched_count: out.length,
      criteria: {
        only_vacant: onlyVacant,
        exclude_expiring_soon: excludeExpSoon,
        size_sqm_min: sizeMin,
        size_sqm_max: sizeMax,
        budget_min: budMin,
        budget_max: budMax,
        floor: floor || null,
        agent_id: agentId || null,
        expiring_soon_days: expDays
      },
      rooms: out
    },
    error: null
  };
}

/** TEST: 2-phase */
function TEST_rooms_available() {
  const base = {
    action: "rooms_available",
    trace_id: "TEST-" + new Date().getTime(),
    channel: "WEB",
    sender_id: "tester",
    meta: { locale: "th-TH", timestamp: new Date().toISOString() }
  };

  const reqA = JSON.parse(JSON.stringify(base));
  reqA.payload = { criteria: { only_vacant: false, floor: "ชั้น 1" } };
  const resA = MKT_roomsAvailable_action_(reqA);
  console.log("[TEST A] only_vacant=false floor=ชั้น 1 => matched_count=" + (resA?.data?.matched_count ?? "n/a"));

  const reqB = JSON.parse(JSON.stringify(base));
  reqB.trace_id = base.trace_id + "-B";
  reqB.payload = { criteria: { only_vacant: true, floor: "ชั้น 1" } };
  const resB = MKT_roomsAvailable_action_(reqB);
  console.log("[TEST B] only_vacant=true floor=ชั้น 1 => matched_count=" + (resB?.data?.matched_count ?? "n/a"));

  // keep logs small
  console.log("[SUMMARY] A=" + (resA?.data?.matched_count ?? "n/a") + " B=" + (resB?.data?.matched_count ?? "n/a"));
  return { ok: true, A: resA?.data?.matched_count ?? null, B: resB?.data?.matched_count ?? null };
}

/** LOAD cache */
function _loadRoomsCache_() {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(OPENCLAW_MKT_CFG.SHEET_ROOMS_CACHE);
  if (!sh) return { ok: false, error: "CACHE_NOT_FOUND", message: "Missing sheet MKT_ROOMS_CACHE", details: { sheet: OPENCLAW_MKT_CFG.SHEET_ROOMS_CACHE } };

  const values = sh.getDataRange().getValues();
  if (!values || values.length < 2) return { ok: false, error: "CACHE_EMPTY", message: "MKT_ROOMS_CACHE empty", details: {} };

  const header = values[0].map(x => String(x || "").trim());
  const idx = _indexMap_(header);

  // NOTE: include status_raw for better vacant detection
  const need = ["room_id","size_sqm","availability","rent_monthly","deposit","tenant_name","contract_end","floor","zone","active","note","status_raw"];
  for (const k of need) {
    if (idx[k] === undefined) {
      return { ok: false, error: "CACHE_HEADER_MISSING", message: `Missing header in MKT_ROOMS_CACHE: ${k}`, details: { missing: k, header } };
    }
  }

  const rooms = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const roomId = _s_(row[idx.room_id]);
    if (!roomId) continue;

    rooms.push({
      room_id: roomId,
      size_sqm: _numOrNull_(row[idx.size_sqm]),
      availability: _s_(row[idx.availability]),
      rent_monthly: _numOrNull_(row[idx.rent_monthly]),
      deposit: _numOrNull_(row[idx.deposit]),
      status_raw: _s_(row[idx.status_raw]),
      tenant_name: _s_(row[idx.tenant_name]),
      contract_end: row[idx.contract_end], // keep raw (can be Date)
      floor: _s_(row[idx.floor]),
      zone: _s_(row[idx.zone]),
      active: row[idx.active], // can be boolean
      note: _s_(row[idx.note])
    });
  }

  return { ok: true, rooms };
}

function _buildAgentMapFromDB_() {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(OPENCLAW_MKT_CFG.SHEET_DB);
  if (!sh) return { ok: false, details: { sheet: OPENCLAW_MKT_CFG.SHEET_DB } };

  const values = sh.getDataRange().getValues();
  if (!values || values.length < 2) return { ok: true, map: {} };

  const header = values[0].map(x => String(x || "").trim());
  const idx = _indexMap_(header);

  const roomKey = OPENCLAW_MKT_CFG.DB_HEADERS.ROOM;
  const agentKey = OPENCLAW_MKT_CFG.DB_HEADERS.AGENT_ID;
  const nameKey = OPENCLAW_MKT_CFG.DB_HEADERS.AGENT_NAME;

  if (idx[roomKey] === undefined) return { ok: false, details: { missing: roomKey, header } };
  if (idx[agentKey] === undefined) return { ok: false, details: { missing: agentKey, header } };
  if (idx[nameKey] === undefined) return { ok: false, details: { missing: nameKey, header } };

  const map = {};
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const room = _s_(row[idx[roomKey]]);
    if (!room) continue;
    map[room] = { agent_id: _s_(row[idx[agentKey]]), agent_name: _s_(row[idx[nameKey]]) };
  }
  return { ok: true, map };
}

/** Vacant logic (robust) */
function _isVacantByCache_(r) {
  // Base: cache availability already VACANT
  if (_s_(r.availability).toUpperCase() === "VACANT") return true;

  // Treat tenant "ว่าง" as empty
  const t = _s_(r.tenant_name).toLowerCase();
  const tenantEmpty = (!t) || (t === "ว่าง") || (t === "-") || (t === "vacant");

  const s = _s_(r.status_raw).toLowerCase();
  const statusVacant = s.includes("ห้องว่าง") || s === "ว่าง" || s.includes("ว่าง");

  // If tenant is empty-like AND status hints vacant => vacant
  if (tenantEmpty && statusVacant) return true;

  // If tenant is "ว่าง" but status_raw missing, still treat as vacant (marketing-friendly)
  if (tenantEmpty && !s) return true;

  return false;
}

/** helpers */
function _indexMap_(headerArr) {
  const m = {};
  for (let i = 0; i < headerArr.length; i++) {
    const h = headerArr[i];
    if (!h) continue;
    m[h] = i;
  }
  return m;
}

function _respErr_(code, req, msg, details, traceIdOverride) {
  return {
    ok: false,
    action: (req && req.action) ? req.action : "unknown",
    trace_id: traceIdOverride || ((req && req.trace_id) ? req.trace_id : _trace_()),
    data: null,
    error: { code: code || "ERROR", message: msg || "Error", details: details || {} }
  };
}

function _trace_() {
  return "TRC-" + new Date().getTime() + "-" + Math.floor(Math.random() * 100000);
}

function _s_(x) {
  if (x === null || x === undefined) return "";
  return String(x).trim();
}

function _numOrNull_(x) {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return isFinite(n) ? n : null;
}

function _isTrue_(x) {
  if (x === true) return true;
  const s = _s_(x).toLowerCase();
  return (s === "true" || s === "yes" || s === "1" || s === "y" || s === "ใช่" || s === "TRUE".toLowerCase());
}

function _toDate_(x) {
  if (!x) return null;
  if (Object.prototype.toString.call(x) === "[object Date]" && !isNaN(x.getTime())) return x;
  const s = _s_(x);
  if (!s) return null;

  // try yyyy-MM-dd first
  const parts = s.split("-");
  if (parts.length === 3 && parts[0].length === 4) {
    const y = Number(parts[0]), m = Number(parts[1]), d = Number(parts[2]);
    if (isFinite(y) && isFinite(m) && isFinite(d)) return new Date(y, m - 1, d, 0, 0, 0, 0);
  }

  // fallback parse date string
  const d2 = new Date(s);
  if (!isNaN(d2.getTime())) return d2;

  return null;
}

function _daysDiff_(fromDate, toDate) {
  if (!fromDate || !toDate) return null;
  const ms = (toDate.getTime() - fromDate.getTime());
  return Math.floor(ms / (24 * 3600 * 1000));
}
function TEST_cache_rent_null_count() {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(OPENCLAW_MKT_CFG.SHEET_ROOMS_CACHE);
  if (!sh) throw new Error("Missing sheet: " + OPENCLAW_MKT_CFG.SHEET_ROOMS_CACHE);

  const values = sh.getDataRange().getValues();
  const header = values[0].map(x => String(x || "").trim());
  const idx = _indexMap_(header);

  if (idx["room_id"] === undefined) throw new Error("Missing header room_id");
  if (idx["rent_monthly"] === undefined) throw new Error("Missing header rent_monthly");

  let total = 0, nullRent = 0;
  const samples = [];

  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const room = _s_(row[idx["room_id"]]);
    if (!room) continue;
    total++;

    const rent = row[idx["rent_monthly"]];
    const n = (rent === null || rent === "" || rent === undefined) ? null : Number(rent);
    if (n === null || !isFinite(n)) {
      nullRent++;
      if (samples.length < 10) samples.push({ room_id: room, rent_monthly: rent });
    }
  }

  const out = { total_rooms: total, null_rent_count: nullRent, samples };
  Logger.log(JSON.stringify(out, null, 2));
  return out;
}
// ==============================
// PATCH: rent_monthly fallback
// ==============================
const OCW_MKT_PRICE_FALLBACK = {
  // ✅ ปรับตัวเลขนี้ทีหลังได้ตามจริง
  RATE_PER_SQM: 120,  // ตัวอย่าง: 120 ต่อ ตร.ม./เดือน
  MIN_RENT: 0
};

function _rentFallback_(room) {
  const r = (room && room.rent_monthly != null) ? Number(room.rent_monthly) : NaN;
  if (isFinite(r) && r > 0) return r;

  const sqm = (room && room.size_sqm != null) ? Number(room.size_sqm) : NaN;
  if (!isFinite(sqm) || sqm <= 0) return null;

  const calc = Math.round(sqm * OCW_MKT_PRICE_FALLBACK.RATE_PER_SQM);
  return (calc >= OCW_MKT_PRICE_FALLBACK.MIN_RENT) ? calc : null;
}
function TEST_rooms_available_check_rent_samples() {
  const req = {
    action: "rooms_available",
    trace_id: "TEST-RENT-SAMPLES-" + new Date().getTime(),
    payload: { criteria: { only_vacant: true, floor: "ชั้น 1" } }
  };

  const res = MKT_roomsAvailable_action_(req);
  const rooms = (res && res.data && res.data.rooms) ? res.data.rooms : [];

  const pick = ["M9","M12","M13"];
  const found = rooms
    .filter(r => pick.indexOf(String(r.room_id || "").toUpperCase()) !== -1)
    .map(r => ({
      room_id: r.room_id,
      size_sqm: r.size_sqm,
      rent_monthly: r.rent_monthly,
      floor: r.floor
    }));

  const out = {
    ok: true,
    matched_count: res?.data?.matched_count ?? null,
    found_count: found.length,
    samples: found
  };

  Logger.log(JSON.stringify(out, null, 2));
  return out;
}

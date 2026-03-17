/**
 * OCW_Phase2_Actions.gs (SAFE REPLACE - FULL FILE)
 * Version: OCW_PHASE2_ACTIONS_2026-02-11B
 *
 * CHANGE (B):
 * - recommend_room sorting priority:
 *   1) closest to target size (if size range provided)
 *   2) lowest rent
 *   3) stable tie-break by room_id
 *
 * Dependencies:
 * - OCW_Resp.gs : OCW_respOk / OCW_respErr / OCW_traceId (optional)
 * - OpenClaw_MKT_Actions.gs : MKT_roomsAvailable_action_
 */

// =====================================================
// ACTION: recommend_room
// =====================================================
function OCW_recommend_room_action_(req) {
  const safeReq = (req && typeof req === "object") ? req : {};
  const traceId = safeReq.trace_id
    ? String(safeReq.trace_id)
    : (typeof OCW_traceId === "function" ? OCW_traceId() : ("OCW-" + new Date().getTime()));
  safeReq.trace_id = traceId;

  const criteria = (safeReq.payload && safeReq.payload.criteria) ? safeReq.payload.criteria : {};

  // 1) Call rooms_available directly (avoid dispatch recursion)
  const ra = _OCW_P2_roomsAvailable_(traceId, criteria);
  if (!ra.ok) return ra;

  const rooms = (ra.data && ra.data.rooms) ? ra.data.rooms : [];
  if (!rooms.length) {
    return OCW_respOk("recommend_room", { count: 0, top3: [] }, { trace_id: traceId });
  }

  // 2) Target size (mid of min/max) if provided
  const sizeMin = _numOrNull_(criteria.size_sqm_min);
  const sizeMax = _numOrNull_(criteria.size_sqm_max);
  const targetSize = (sizeMin !== null && sizeMax !== null) ? ((sizeMin + sizeMax) / 2) : null;

  // 3) Score + sort (NEW PRIORITY)
  const scored = rooms.map(r => {
    const rent = _numOrNull_(r.rent_monthly);
    const sqm  = _numOrNull_(r.size_sqm);
    const vacant = (_s_(r.availability).toUpperCase() === "VACANT");

    // Primary: size distance (smaller is better). If no target, treat as 0.
    const sizeDist = (targetSize !== null && sqm !== null) ? Math.abs(sqm - targetSize) : 0;

    // Secondary: rent (smaller is better). If missing, push to bottom.
    const rentScore = (rent !== null) ? rent : 999999;

    // Keep vacant first (already filtered normally, but safe)
    const vacantPenalty = vacant ? 0 : 999999;

    return {
      r,
      sizeDist: sizeDist,
      rentScore: rentScore,
      vacantPenalty: vacantPenalty,
      roomKey: _s_(r.room_id).toUpperCase()
    };
  });

  scored.sort((a, b) => {
    // 0) vacant first
    if (a.vacantPenalty !== b.vacantPenalty) return a.vacantPenalty - b.vacantPenalty;

    // 1) closest size first
    if (a.sizeDist !== b.sizeDist) return a.sizeDist - b.sizeDist;

    // 2) lowest rent
    if (a.rentScore !== b.rentScore) return a.rentScore - b.rentScore;

    // 3) stable by room id
    return (a.roomKey < b.roomKey) ? -1 : (a.roomKey > b.roomKey ? 1 : 0);
  });

  const top = scored.slice(0, 3).map(x => {
    const r = x.r;
    const rent = _numOrNull_(r.rent_monthly);
    const sqm  = _numOrNull_(r.size_sqm);
    const floor = _s_(r.floor);
    const vacantTxt = (_s_(r.availability).toUpperCase() === "VACANT") ? "ห้องว่าง" : (_s_(r.availability) || "UNKNOWN");

    const reason = [
      (rent !== null ? ("ค่าเช่า " + rent) : "ค่าเช่า -"),
      (sqm !== null ? ("ขนาด " + sqm + " ตร.ม.") : "ขนาด -"),
      (floor ? floor : "ชั้น -"),
      vacantTxt
    ].join(" | ");

    return {
      room_id: _s_(r.room_id),
      size_sqm: sqm,
      rent_monthly: rent,
      floor: floor || null,
      reason: reason
    };
  });

  return OCW_respOk("recommend_room", { count: top.length, top3: top }, { trace_id: traceId });
}


// =====================================================
// ACTION: room_detail
// =====================================================
function OCW_room_detail_action_(req) {
  const safeReq = (req && typeof req === "object") ? req : {};
  const traceId = safeReq.trace_id
    ? String(safeReq.trace_id)
    : (typeof OCW_traceId === "function" ? OCW_traceId() : ("OCW-" + new Date().getTime()));
  safeReq.trace_id = traceId;

  const roomId =
    _s_(safeReq.room_id) ||
    _s_(safeReq.payload && safeReq.payload.room_id) ||
    _s_(safeReq.payload && safeReq.payload.criteria && safeReq.payload.criteria.room_id);

  if (!roomId) {
    return OCW_respErr("room_detail", "BAD_REQ", "Missing room_id", { hint: "send req.room_id or req.payload.room_id" }, { trace_id: traceId });
  }

  const criteria = Object.assign({}, (safeReq.payload && safeReq.payload.criteria) ? safeReq.payload.criteria : {}, { only_vacant: false });
  const ra = _OCW_P2_roomsAvailable_(traceId, criteria);
  if (!ra.ok) return ra;

  const rooms = (ra.data && ra.data.rooms) ? ra.data.rooms : [];
  const hit = rooms.find(x => _s_(x.room_id).toUpperCase() === _s_(roomId).toUpperCase());

  if (!hit) {
    return OCW_respOk("room_detail", { room_id: roomId, found_room_id: null, rent_monthly: null, size_sqm: null, floor: null, availability: null }, { trace_id: traceId });
  }

  return OCW_respOk(
    "room_detail",
    {
      room_id: roomId,
      found_room_id: _s_(hit.room_id),
      rent_monthly: _numOrNull_(hit.rent_monthly),
      size_sqm: _numOrNull_(hit.size_sqm),
      floor: _s_(hit.floor) || null,
      availability: _s_(hit.availability) || null
    },
    { trace_id: traceId }
  );
}


// =====================================================
// INTERNAL: call rooms_available safely (direct legacy call)
// =====================================================
function _OCW_P2_roomsAvailable_(traceId, criteria) {
  if (typeof MKT_roomsAvailable_action_ !== "function") {
    return OCW_respErr("rooms_available", "LEGACY_FN_MISSING", "MKT_roomsAvailable_action_ not found", { need: "OpenClaw_MKT_Actions.gs" }, { trace_id: traceId });
  }

  const req2 = { action: "rooms_available", trace_id: traceId, payload: { criteria: criteria || {} } };
  const raw = MKT_roomsAvailable_action_(req2);

  if (raw && typeof raw === "object" && typeof raw.ok === "boolean" && ("action" in raw) && ("error" in raw)) return raw;
  return OCW_respOk("rooms_available", raw || null, { trace_id: traceId });
}


// =====================================================
// SMALL HELPERS
// =====================================================
function _s_(x) {
  if (x === null || x === undefined) return "";
  return String(x).trim();
}
function _numOrNull_(x) {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return isFinite(n) ? n : null;
}

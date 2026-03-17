/**
 * OCW_ChannelReply.gs (NEW FILE)
 * Version: OCW_CHANNEL_REPLY_2026-02-11A
 *
 * Purpose:
 * - Convert inbound human message -> reply_text (single message)
 * - Uses existing OCW_dispatch + Phase2 recommend_room handler
 * - No doPost/doGet
 *
 * Input (req):
 * {
 *   action: "message_ingest",
 *   channel: "LINE"|"FB"|"WEB",
 *   sender_id: "...",
 *   text: "สนใจเช่าห้อง ...",
 *   trace_id?: "...",
 *   payload?: {...}
 * }
 *
 * Output:
 * { ok, action:"message_ingest", data:{ reply_text, intent, nextAction, criteria, top3 }, error, trace_id }
 */

// ==============================
// PUBLIC ACTION
// ==============================
function OCW_message_ingest_action_(req) {
  const safeReq = (req && typeof req === "object") ? req : {};
  const traceId = safeReq.trace_id ? String(safeReq.trace_id) : _OCW_CR_trace_();

  const text = _OCW_CR_pickText_(safeReq);
  if (!text) {
    return _OCW_CR_err_("message_ingest", "BAD_REQ", "Missing text/message", { got: safeReq }, traceId);
  }

  // 1) Classify intent via existing router
  const icReq = {
    action: "intent_classify",
    trace_id: traceId,
    channel: safeReq.channel || "WEB",
    sender_id: safeReq.sender_id || "",
    text: text,
    payload: safeReq.payload || {}
  };

  const icRes = (typeof OCW_dispatch === "function")
    ? OCW_dispatch(icReq)
    : _OCW_CR_err_("intent_classify", "DISPATCH_MISSING", "OCW_dispatch not found", {}, traceId);

  const icData = (icRes && icRes.ok && icRes.data) ? icRes.data : null;
  const intentObj = icData && icData.intent ? icData.intent : null;
  const intent = intentObj && intentObj.intent ? String(intentObj.intent) : "UNKNOWN";

  // 2) Build reply
  if (intent === "INTENT_CUSTOMER_RENT") {
    // We already have rooms_available result in icRes.data.next (legacy response)
    const criteria = icData.criteria || null;
    const roomsNext = icData.next; // rooms_available response (normalized legacy)

    const rooms = _OCW_CR_extractRooms_(roomsNext);
    const top3Avail = rooms.slice(0, 3).map(r => ({
      room_id: r.room_id,
      rent_monthly: r.rent_monthly,
      size_sqm: r.size_sqm,
      floor: r.floor
    }));

    // Call Phase2 recommend handler directly (avoid recursion loops)
    const rec = (typeof OCW_recommend_room_action_ === "function")
      ? OCW_recommend_room_action_({
          action: "recommend_room",
          trace_id: traceId,
          payload: { criteria: criteria, rooms_available: roomsNext }
        })
      : null;

    const recTop3 = _OCW_CR_extractTop3_(rec);

    const replyText = _OCW_CR_buildRentReply_(criteria, top3Avail, recTop3);

    return _OCW_CR_ok_("message_ingest", {
      reply_text: replyText,
      intent: intent,
      nextAction: "rooms_available",
      criteria: criteria,
      top3: recTop3.length ? recTop3 : top3Avail
    }, traceId);
  }

  if (intent === "INTENT_CUSTOMER_SUPPORT") {
    const ask = (icData && icData.ask_1q) ? String(icData.ask_1q) : "ต้องการเอกสาร/ช่วยเหลือแบบไหนครับ?";
    return _OCW_CR_ok_("message_ingest", {
      reply_text: ask,
      intent: intent,
      nextAction: "support_collect_type",
      criteria: null,
      top3: []
    }, traceId);
  }

  if (intent === "INTENT_AGENT_APPLY") {
    const ask = (icData && icData.ask_1q) ? String(icData.ask_1q) : "สมัครเอเจนท์ใช่ไหมครับ ขอชื่อ-เบอร์โทร-พื้นที่ที่ดูแล (เช่น สมุทรปราการ/บางพลี/เทพารักษ์) ได้ไหมครับ?";
    return _OCW_CR_ok_("message_ingest", {
      reply_text: ask,
      intent: intent,
      nextAction: "agent_collect_profile",
      criteria: null,
      top3: []
    }, traceId);
  }

  // UNKNOWN fallback (one question)
  const fallbackAsk =
    (intentObj && intentObj.ask_1q) ||
    "ต้องการติดต่อเรื่องไหนครับ: 1) เช่าห้อง 2) ขอเอกสาร/ช่วยเหลือ 3) สมัครเอเจนท์ ?";

  return _OCW_CR_ok_("message_ingest", {
    reply_text: String(fallbackAsk),
    intent: "UNKNOWN",
    nextAction: null,
    criteria: null,
    top3: []
  }, traceId);
}

// ==============================
// TESTS (shows in Run dropdown)
// ==============================
function OCW_TEST_message_ingest_3cases_compact() {
  const cases = [
    { name: "RENT", text: "สนใจเช่าห้อง ชั้น 1 ประมาณ 40 ตรม งบ 70,000" },
    { name: "SUPPORT", text: "ขอใบเสร็จหน่อยครับ" },
    { name: "AGENT", text: "อยากสมัครเป็นเอเจนท์" }
  ];

  const out = [];
  for (const c of cases) {
    const res = OCW_message_ingest_action_({
      action: "message_ingest",
      trace_id: "TEST-INGEST-" + c.name + "-" + new Date().getTime(),
      channel: "WEB",
      sender_id: "tester",
      text: c.text
    });

    out.push({
      case: c.name,
      ok: !!res.ok,
      intent: res?.data?.intent || null,
      nextAction: res?.data?.nextAction || null,
      reply_text: res?.data?.reply_text || null,
      top3: res?.data?.top3 || []
    });
  }

  Logger.log(JSON.stringify(out, null, 2));
  return out;
}

// ==============================
// PRIVATE HELPERS
// ==============================
function _OCW_CR_pickText_(req) {
  return String(
    req.text ||
    req.message ||
    (req.payload && (req.payload.text || req.payload.message)) ||
    ""
  ).trim();
}

function _OCW_CR_extractRooms_(roomsAvailableRes) {
  // roomsAvailableRes: normalized legacy { ok, action, data:{ rooms:[] } ... }
  const rooms = (roomsAvailableRes && roomsAvailableRes.ok && roomsAvailableRes.data && roomsAvailableRes.data.rooms)
    ? roomsAvailableRes.data.rooms
    : [];
  return Array.isArray(rooms) ? rooms : [];
}

function _OCW_CR_extractTop3_(recRes) {
  // recRes should be normalized OCW_respOk => { ok, action, data:{count,top3} }
  const top3 = (recRes && recRes.ok && recRes.data && Array.isArray(recRes.data.top3))
    ? recRes.data.top3
    : [];
  return top3.slice(0, 3).map(x => ({
    room_id: x.room_id,
    rent_monthly: x.rent_monthly,
    size_sqm: x.size_sqm,
    floor: x.floor,
    reason: x.reason
  }));
}

function _OCW_CR_buildRentReply_(criteria, top3Avail, top3Rec) {
  const floor = criteria && criteria.floor ? String(criteria.floor) : "";
  const bmax = criteria && criteria.budget_max != null ? String(criteria.budget_max) : "";
  const smin = criteria && criteria.size_sqm_min != null ? String(criteria.size_sqm_min) : "";
  const smax = criteria && criteria.size_sqm_max != null ? String(criteria.size_sqm_max) : "";

  const head = [
    "ได้เลยครับ ✅ ผมเจอห้องที่เข้ากับเงื่อนไขให้แล้ว",
    floor ? ("• ชั้น: " + floor) : null,
    (smin || smax) ? ("• ขนาด: " + (smin || "?") + "–" + (smax || "?") + " ตร.ม.") : null,
    bmax ? ("• งบไม่เกิน: " + bmax) : null
  ].filter(Boolean).join("\n");

  const pick = (top3Rec && top3Rec.length) ? top3Rec : top3Avail;

  const lines = pick.map((r, i) => {
    const reason = r.reason ? (" — " + r.reason) : "";
    return `${i + 1}) ${r.room_id} • ${r.size_sqm} ตร.ม. • ${r.rent_monthly}${reason}`;
  }).join("\n");

  const tail = "\n\nพิมพ์เลข 1/2/3 เพื่อให้ผมล็อกห้องและส่งรายละเอียด/รูปห้องให้ได้เลยครับ";
  return head + "\n\n" + lines + tail;
}

function _OCW_CR_ok_(action, data, traceId) {
  if (typeof OCW_respOk === "function") return OCW_respOk(action, data, { trace_id: traceId });
  return { ok: true, action: action, data: data, error: null, trace_id: traceId };
}

function _OCW_CR_err_(action, code, message, details, traceId) {
  if (typeof OCW_respErr === "function") return OCW_respErr(action, code, message, details, { trace_id: traceId });
  return { ok: false, action: action, data: null, error: { code, message, details: details || {} }, trace_id: traceId };
}

function _OCW_CR_trace_() {
  return "CR-" + new Date().getTime() + "-" + Math.floor(Math.random() * 100000);
}

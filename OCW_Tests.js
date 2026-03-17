/**
 * OCW_Tests.gs (SAFE REPLACE - FULL FILE)
 * Version: OCW_TESTS_2026-02-11A
 *
 * Purpose:
 * - Minimal smoke tests for Flow v1 + Phase 2 (recommend_room pipeline)
 * - No menu / no deploy
 */

function OCW_TEST_ping() {
  const req = {
    action: "ping",
    trace_id: "TEST-PING-" + new Date().getTime(),
    channel: "WEB",
    sender_id: "tester",
    meta: { ts: new Date().toISOString() }
  };
  const res = OCW_dispatch(req);
  Logger.log(JSON.stringify(res, null, 2));
  return res;
}

/**
 * Phase 1: intent_classify (3 cases) — compact output only
 */
function OCW_TEST_intent_classify_3cases_compact() {
  const base = { action: "intent_classify", channel: "LINE", sender_id: "U-TEST-001" };

  const cases = [
    { name: "RENT", text: "สนใจเช่าห้อง ชั้น 1 ประมาณ 40 ตรม งบ 70,000" },
    { name: "SUPPORT", text: "ขอใบเสร็จ/สัญญา/เอกสารการเช่า ของห้อง M45 ครับ" },
    { name: "AGENT", text: "ผมอยากสมัครเป็นเอเจนท์ ช่วยส่งขั้นตอนสมัครให้หน่อย" }
  ];

  const out = [];
  for (const c of cases) {
    const req = Object.assign({}, base, {
      trace_id: "TEST-INTENT-" + c.name + "-" + new Date().getTime(),
      message: c.text,
      payload: { message: c.text }
    });

    const res = OCW_dispatch(req);

    out.push({
      case: c.name,
      ok: !!res?.ok,
      intent: res?.data?.intent?.intent || res?.data?.intent || null,
      nextAction: res?.data?.next?.action || res?.data?.nextAction || null,
      ask_1q: res?.data?.ask_1q || null
    });
  }

  Logger.log(JSON.stringify(out, null, 2));
  return out;
}

/**
 * Phase 1: RENT -> criteria + rooms_available (compact)
 */
function OCW_TEST_intent_to_rooms_with_criteria_compact() {
  const msg = "สนใจเช่าห้อง ชั้น 1 ประมาณ 40 ตรม งบ 70,000";
  const req = {
    action: "intent_classify",
    trace_id: "TEST-CRIT-" + new Date().getTime(),
    channel: "LINE",
    sender_id: "U-TEST-001",
    message: msg,
    payload: { message: msg }
  };

  const res = OCW_dispatch(req);

  const criteria = res?.data?.criteria || null;
  const matched = res?.data?.next?.data?.matched_count ?? null;
  const top3 = (res?.data?.next?.data?.rooms || []).slice(0, 3).map(r => ({
    room_id: r.room_id,
    size_sqm: r.size_sqm,
    rent_monthly: r.rent_monthly,
    floor: r.floor
  }));

  const out = {
    ok: !!res?.ok,
    intent: res?.data?.intent?.intent || null,
    nextAction: res?.data?.next?.action || null,
    criteria,
    matched_count: matched,
    top3
  };

  Logger.log(JSON.stringify(out, null, 2));
  return out;
}

/**
 * Phase 2: RECOMMEND ROOM (PIPELINE)
 * - Step A: run intent_classify (RENT) -> get rooms_available list
 * - Step B: call recommend_room handler DIRECTLY (avoid dispatch recursion)
 * - Output: show input rooms count + output count + handler used
 *
 * IMPORTANT:
 * - This test will tell usทันทีว่า count=0 เพราะ "ไม่มี rooms ส่งเข้า" หรือ "logic กรองจนหมด"
 */
function OCW_TEST_P2_recommend_room_pipeline_compact() {
  // A) get rooms via Flow v1 (already proven OK)
  const a = OCW_TEST_intent_to_rooms_with_criteria_compact();

  // pull full rooms list from the raw intent_classify response (call once, keep it small)
  const msg = "สนใจเช่าห้อง ชั้น 1 ประมาณ 40 ตรม งบ 70,000";
  const reqA = {
    action: "intent_classify",
    trace_id: "TEST-P2-A-" + new Date().getTime(),
    channel: "LINE",
    sender_id: "U-TEST-001",
    message: msg,
    payload: { message: msg }
  };
  const resA = OCW_dispatch(reqA);

  const criteria = resA?.data?.criteria || null;
  const rooms = (resA?.data?.next?.data?.rooms || []);
  const inCount = rooms.length;

  // B) call Phase2 recommend handler directly (NO OCW_dispatch to avoid recursion)
  const reqB = {
    action: "recommend_room",
    trace_id: "TEST-P2-B-" + new Date().getTime(),
    channel: "LINE",
    sender_id: "U-TEST-001",
    payload: {
      criteria: criteria || {},
      rooms: rooms // <-- key input
    }
  };

  const call = _OCW_TEST_callFirstFn_([
    "OCW_recommend_room_action_",
    "OCW_recommendRoom_action_",
    "recommend_room_action_",
    "recommend_room"
  ], reqB);

  const rawB = call.res;

  // normalize both shapes:
  // shape1: { ok, action, data:{count,top3}, error }
  // shape2: { ok, action, count, top3, error }
  const data = rawB?.data || null;
  const count = (data && typeof data.count === "number") ? data.count : (typeof rawB?.count === "number" ? rawB.count : 0);
  const top3 = (data && Array.isArray(data.top3)) ? data.top3 : (Array.isArray(rawB?.top3) ? rawB.top3 : []);

  const out = {
    ok: true,
    criteria,
    rooms_available_in: { matched_count: inCount, top3: rooms.slice(0,3).map(r => ({room_id:r.room_id,rent_monthly:r.rent_monthly,size_sqm:r.size_sqm,floor:r.floor})) },
    recommend_room_out: { handler_used: call.used, count, top3 }
  };

  Logger.log(JSON.stringify(out, null, 2));
  return out;
}

// ------------------------------
// helper: call first existing fn
// ------------------------------
function _OCW_TEST_callFirstFn_(fnNames, req) {
  for (const name of fnNames) {
    const fn = (typeof globalThis !== "undefined") ? globalThis[name] : this[name];
    if (typeof fn === "function") {
      return { used: name, res: fn(req) };
    }
  }
  return {
    used: null,
    res: {
      ok: false,
      action: req?.action || "unknown",
      data: null,
      error: { code: "TEST_HANDLER_NOT_FOUND", message: "No recommend_room handler found", details: { tried: fnNames } },
      trace_id: req?.trace_id || ("TEST-" + new Date().getTime())
    }
  };
}

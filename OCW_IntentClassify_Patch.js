/**
 * OCW_IntentClassify_Patch.gs (NEW FILE)
 * Version: OCW_INTENT_PATCH_2026-02-10A
 *
 * Purpose:
 * - Override intent_classify action to reduce UNKNOWN for clear SUPPORT requests
 * - Priority: AGENT > SUPPORT > RENT > UNKNOWN
 *
 * Contract:
 * - response: { ok, action, data, error, trace_id }
 */

function OCW_INTENT_classify_action_(req) {
  const traceId = (req && req.trace_id) ? String(req.trace_id) : ("TRC-" + Date.now());
  const text = OCW_INT_extractText_(req);

  const sig = OCW_INT_signals_(text);

  // Priority 1: Agent apply
  if (sig.hasAgent) {
    return {
      ok: true,
      action: "intent_classify",
      trace_id: traceId,
      data: {
        ok: true,
        intent: "INTENT_AGENT_APPLY",
        confidence: 0.75,
        signals: sig,
        ask_1q: null
      },
      error: null
    };
  }

  // Priority 2: Customer support (documents/support) wins even if contains "เช่า"
  // Strong support if:
  // - hasSupport AND (hasRoomCode OR hasDocKeyword OR hasRepairKeyword)
  const strongSupport = sig.hasSupport && (sig.hasRoomCode || sig.hasDocKeyword || sig.hasRepairKeyword);
  if (strongSupport) {
    return {
      ok: true,
      action: "intent_classify",
      trace_id: traceId,
      data: {
        ok: true,
        intent: "INTENT_CUSTOMER_SUPPORT",
        confidence: 0.78,
        signals: sig,
        ask_1q: null
      },
      error: null
    };
  }

  // Priority 3: Rent
  if (sig.hasRent) {
    return {
      ok: true,
      action: "intent_classify",
      trace_id: traceId,
      data: {
        ok: true,
        intent: "INTENT_CUSTOMER_RENT",
        confidence: 0.70,
        signals: sig,
        ask_1q: null
      },
      error: null
    };
  }

  // Unknown (ask 1Q)
  return {
    ok: true,
    action: "intent_classify",
    trace_id: traceId,
    data: {
      ok: true,
      intent: "UNKNOWN",
      confidence: 0.40,
      signals: sig,
      ask_1q: "ต้องการ “เช่าห้องใหม่” หรือ “ขอเอกสาร/ช่วยเหลือสำหรับผู้เช่าปัจจุบัน” ครับ?"
    },
    error: null
  };
}

function OCW_INT_extractText_(req) {
  const a = (req && (req.text || req.message)) ? String(req.text || req.message) : "";
  const b = (req && req.payload && (req.payload.message || req.payload.text)) ? String(req.payload.message || req.payload.text) : "";
  const t = (a || b || "").trim();
  return t;
}

function OCW_INT_signals_(text) {
  const t = String(text || "").toLowerCase();

  const roomCode = OCW_INT_roomCode_(t);

  const agentKw = [
    "เอเจนท์","agent","นายหน้า","ตัวแทน","สมัครเอเจนท์","สมัคร agent","คอมมิชชั่น","commission"
  ];

  const docKw = [
    "ใบเสร็จ","ใบกำกับ","ใบกำกับภาษี","สัญญา","เอกสาร","invoice","receipt","contract","statement","ใบแจ้งหนี้"
  ];

  const repairKw = [
    "แจ้งซ่อม","ซ่อม","ไฟดับ","น้ำรั่ว","ประตู","กุญแจ","คีย์การ์ด","keycard","ปัญหา","เสีย"
  ];

  const supportKw = [
    ...docKw,
    ...repairKw,
    "ต่อสัญญา","ขยายสัญญา","ย้ายออก","คืนห้อง","เปลี่ยนผู้ติดต่อ","แก้ไขข้อมูล","ชำระเงิน","เลื่อนชำระ"
  ];

  const rentKw = [
    "เช่า","ห้องว่าง","ว่างไหม","จอง","ย้ายเข้า","ราคา","ค่าเช่า","มัดจำ","ขนาด","ตรม","ตร.ม","ชั้น 1","ชั้น 2","floor"
  ];

  const hasAgent = OCW_INT_hasAny_(t, agentKw);
  const hasDocKeyword = OCW_INT_hasAny_(t, docKw);
  const hasRepairKeyword = OCW_INT_hasAny_(t, repairKw);
  const hasSupport = OCW_INT_hasAny_(t, supportKw);
  const hasRent = OCW_INT_hasAny_(t, rentKw);

  return {
    hasRent: !!hasRent,
    hasSupport: !!hasSupport,
    hasAgent: !!hasAgent,
    hasAgentField: false,
    hasRoomCode: !!roomCode,
    roomCode: roomCode || null,
    hasDocKeyword: !!hasDocKeyword,
    hasRepairKeyword: !!hasRepairKeyword
  };
}

function OCW_INT_roomCode_(t) {
  // match like "M45", "m45", "A12" (keep it simple)
  const m = String(t || "").match(/\b([a-z]{1,2}\d{1,4})\b/i);
  if (!m) return "";
  return String(m[1] || "").toUpperCase();
}

function OCW_INT_hasAny_(t, list) {
  for (var i = 0; i < list.length; i++) {
    const k = String(list[i]).toLowerCase();
    if (k && t.indexOf(k) !== -1) return true;
  }
  return false;
}
/**
 * Compatibility bridge for existing dispatcher call
 * Dispatcher calls: OCW_Intent_classify(safeReq)
 * We route it to:   OCW_INTENT_classify_action_(req) and return .data
 */

function OCW_Intent_classify(req) {
  const res = OCW_INTENT_classify_action_(req);
  // Dispatcher expects "ic" object, not full {ok,action,...}
  return (res && res.data) ? res.data : {
    ok: false,
    intent: "UNKNOWN",
    confidence: 0,
    signals: {},
    ask_1q: "ต้องการ “เช่าห้องใหม่” หรือ “ขอเอกสาร/ช่วยเหลือสำหรับผู้เช่าปัจจุบัน” ครับ?"
  };
}
// ==============================
// PATCH: extract basic needs from text
// ==============================
function OCW_INT_extractNeedsFromText_(text) {
  const t = String(text || "");

  // budget: supports "70,000" "70000" and words "งบ" "ไม่เกิน"
  let budget_max = null;
  const mBudget = t.match(/(?:งบ|ไม่เกิน|budget)\s*([0-9]{1,3}(?:[,][0-9]{3})+|[0-9]{4,})/i);
  if (mBudget && mBudget[1]) {
    budget_max = Number(String(mBudget[1]).replace(/,/g, ""));
    if (!isFinite(budget_max)) budget_max = null;
  }

  // size: supports "40 ตรม" "40 ตร.ม" "40 sqm"
  let size = null;
  const mSize = t.match(/([0-9]{1,3})\s*(?:ตรม|ตร\.ม|ตร\.ม\.|sqm)/i);
  if (mSize && mSize[1]) {
    size = Number(mSize[1]);
    if (!isFinite(size)) size = null;
  }

  // floor: "ชั้น 1/2"
  let floor = null;
  const mFloor = t.match(/ชั้น\s*([12])/i);
  if (mFloor && mFloor[1]) floor = "ชั้น " + mFloor[1];

  // convert size -> min/max +-5 sqm
  const needs = {};
  if (budget_max !== null) needs.budget_max = budget_max;
  if (size !== null) {
    needs.size_sqm_min = Math.max(0, size - 5);
    needs.size_sqm_max = size + 5;
  }
  if (floor) needs.floor = floor;

  return needs;
}

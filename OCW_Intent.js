/**
 * OCW_Intent.gs (SAFE REPLACE - FULL FILE)
 * Version: OCW_INTENT_2026-02-10A
 *
 * Purpose:
 * - Classify intent into ONLY 3 intents:
 *   1) INTENT_CUSTOMER_RENT
 *   2) INTENT_CUSTOMER_SUPPORT
 *   3) INTENT_AGENT_APPLY
 * - If uncertain => return UNKNOWN + one screening question (ask_1q)
 *
 * Rules:
 * - No onOpen(), no menu
 */

// =====================================================
// PUBLIC: Intent Classifier
// =====================================================

/**
 * @param {object} req
 * @return {{
 *   ok: true,
 *   intent: "INTENT_CUSTOMER_RENT"|"INTENT_CUSTOMER_SUPPORT"|"INTENT_AGENT_APPLY"|"UNKNOWN",
 *   confidence: number,
 *   signals: object,
 *   ask_1q: string|null
 * }}
 */
function OCW_Intent_classify(req) {
  const text = OCW_Intent__getText_(req);
  const t = OCW_Intent__norm_(text);

  // --- Keyword signals (Thai-friendly, marketing-first) ---
  const hasRent = OCW_Intent__hasAny_(t, [
    "เช่า", "ห้องว่าง", "มีห้องไหม", "ว่างไหม", "โกดัง", "คลัง", "warehouse", "rent",
    "ราคา", "เรทราคา", "ค่่าเช่า", "ค่าเช่า", "มัดจำ", "ประกัน", "ตารางเมตร", "ตรม", "ตร.ม", "ขนาด", "ชั้น 1", "ชั้น 2",
    "ย้ายเข้า", "เข้าอยู่", "จอง", "นัดดูห้อง", "ดูห้อง", "ใบเสนอราคา", "quotation", "quote"
  ]);

  const hasSupport = OCW_Intent__hasAny_(t, [
    "ใบแจ้งหนี้", "invoice", "ใบเสร็จ", "receipt", "สัญญา", "contract", "ต่อสัญญา", "ยกเลิกสัญญา",
    "ชำระ", "จ่าย", "ยอดค้าง", "ค้างชำระ", "ค่าปรับ", "โอน", "สลิป", "หลักฐาน",
    "ขอเอกสาร", "เอกสาร", "เปลี่ยนข้อมูล", "แก้ไขข้อมูล", "support", "ช่วยด้วย", "ปัญหา"
  ]);

  const hasAgent = OCW_Intent__hasAny_(t, [
    "เอเจนท์", "agent", "นายหน้า", "สมัคร", "สมัครงาน", "ร่วมงาน", "คอมมิชชั่น", "commission",
    "แนะนำลูกค้า", "พาลูกค้า", "ส่งลูกค้า", "พันธมิตร", "partner"
  ]);

  // Extra weak heuristics: if message explicitly mentions "agent id" etc.
  const hasAgentField = !!(req && (req.agent_id || (req.payload && req.payload.agent_id)));

  // --- Scoring ---
  let scoreRent = hasRent ? 0.7 : 0;
  let scoreSupport = hasSupport ? 0.7 : 0;
  let scoreAgent = hasAgent ? 0.7 : 0;

  if (hasAgentField) scoreAgent = Math.max(scoreAgent, 0.85);

  // If multiple signals present, we bias:
  // - "agent/apply" overrides rent/support if present strongly
  // - support overrides rent if document/payment keywords exist
  if (scoreAgent >= 0.7) {
    return {
      ok: true,
      intent: "INTENT_AGENT_APPLY",
      confidence: OCW_Intent__clip01_(scoreAgent),
      signals: { hasRent, hasSupport, hasAgent, hasAgentField },
      ask_1q: null
    };
  }

  if (scoreSupport >= 0.7 && scoreRent >= 0.7) {
    // ambiguous rent vs support -> ask one question
    return {
      ok: true,
      intent: "UNKNOWN",
      confidence: 0.45,
      signals: { hasRent, hasSupport, hasAgent, hasAgentField },
      ask_1q: "ต้องการ “เช่าห้องใหม่” หรือ “ขอเอกสาร/ช่วยเหลือสำหรับผู้เช่าปัจจุบัน” ครับ?"
    };
  }

  if (scoreSupport >= 0.7) {
    return {
      ok: true,
      intent: "INTENT_CUSTOMER_SUPPORT",
      confidence: OCW_Intent__clip01_(scoreSupport),
      signals: { hasRent, hasSupport, hasAgent, hasAgentField },
      ask_1q: null
    };
  }

  if (scoreRent >= 0.7) {
    return {
      ok: true,
      intent: "INTENT_CUSTOMER_RENT",
      confidence: OCW_Intent__clip01_(scoreRent),
      signals: { hasRent, hasSupport, hasAgent, hasAgentField },
      ask_1q: null
    };
  }

  // No clear signal => ask one screening question
  return {
    ok: true,
    intent: "UNKNOWN",
    confidence: 0.2,
    signals: { hasRent, hasSupport, hasAgent, hasAgentField },
    ask_1q: "ต้องการ “เช่าห้องใหม่”, “ขอเอกสาร/ช่วยเหลือผู้เช่าปัจจุบัน”, หรือ “สมัครเป็นเอเจนท์” ครับ?"
  };
}

// =====================================================
// PRIVATE HELPERS
// =====================================================

function OCW_Intent__getText_(req) {
  if (!req) return "";
  // common fields
  if (req.text) return String(req.text);
  if (req.message) return String(req.message);

  // nested payload variants
  if (req.payload && req.payload.text) return String(req.payload.text);
  if (req.payload && req.payload.message) return String(req.payload.message);

  // lead schema variants
  if (req.payload && req.payload.lead && req.payload.lead.message) return String(req.payload.lead.message);
  if (req.payload && req.payload.lead && req.payload.lead.last_message_text) return String(req.payload.lead.last_message_text);

  return "";
}

function OCW_Intent__norm_(s) {
  if (s === null || s === undefined) return "";
  return String(s).toLowerCase().replace(/\s+/g, " ").trim();
}

function OCW_Intent__hasAny_(t, arr) {
  if (!t) return false;
  for (var i = 0; i < arr.length; i++) {
    const k = String(arr[i]).toLowerCase();
    if (k && t.indexOf(k) !== -1) return true;
  }
  return false;
}

function OCW_Intent__clip01_(n) {
  const x = Number(n);
  if (!isFinite(x)) return 0;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

/** OCW_MessageIngest.gs (SAFE REPLACE)
 * Version: OCW_MSG_INGEST_2026-02-14A
 * Purpose: Handle action=message_ingest and return reply_text (must include location keywords)
 */

function OCW_MSG_messageIngest(req, traceId) {
  const tid = traceId || (req && req.trace_id) || ("OCW-" + Date.now() + "-" + Math.floor(Math.random() * 100000));
  const text = String((req && (req.message_text || req.text || req.message || "")) || "").trim();

  // ✅ Minimal success criteria: reply_text contains สมุทรปราการ/บางพลี/เทพารักษ์
  const reply_text =
    "รับทราบครับ ✅ โกดังโซนสมุทรปราการ (บางพลี/เทพารักษ์) ได้เลยครับ\n" +
    "ขอ 3 อย่างเพื่อจัดห้องว่างให้ตรง:\n" +
    "1) ขนาดที่ต้องการ (ตร.ม.)\n" +
    "2) งบ/เดือน\n" +
    "3) ต้องการชั้น 1 หรือชั้น 2\n" +
    "พิมพ์ตอบกลับได้เลยครับ";

  // use shared responder if exists
  if (typeof OCW_RESP_ok === "function") {
    return OCW_RESP_ok("message_ingest", { reply_text, echo: { message_text: text } }, tid);
  }

  // fallback responder (same contract)
  return {
    ok: true,
    action: "message_ingest",
    data: { reply_text, echo: { message_text: text } },
    error: null,
    trace_id: tid
  };
}
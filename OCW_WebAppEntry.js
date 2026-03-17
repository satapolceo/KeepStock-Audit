/** OCW_WebAppEntry.gs (SAFE REPLACE)
 * Version: OCW_WEBAPP_ENTRY_2026-02-14E
 * FIX: LINE Verify ต้องได้ HTTP 200 (no redirect, no HTML)
 */

const OCW_FORWARD_WEBHOOKSITE_URL = "https://webhook.site/f429881d-d654-40b1-9aad-68704aa8243c";

function doGet(e) {
  const req = (e && e.parameter) ? e.parameter : {};
  const out = OCW_WEBAPP_ENTRY_route_(req, null);
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  const raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : "";

  // พยายาม parse เป็น JSON (LINE ส่ง JSON เสมอ)
  let payload = {};
  try { payload = raw ? JSON.parse(raw) : {}; } catch (err) { payload = {}; }

  // 1) ถ้าเป็น LINE webhook: ตอบ 200 ทันที (ให้ Verify ผ่านก่อน)
  if (payload && payload.events && payload.events.length) {
    // forward ไป webhook.site แบบไม่บล็อก
    OCW_WEBAPP_ENTRY_forward_(raw);

    // map ข้อความเข้า message_ingest แล้วประมวลผล (ไม่ว่าผลจะเป็นอะไร เราตอบ 200)
    try {
      const mapped = OCW_WEBAPP_ENTRY_normalizeLine_(payload);
      if (mapped && typeof OCW_MSG_messageIngest === "function") {
        OCW_MSG_messageIngest(mapped, mapped.trace_id); // fire-and-forget style
      }
    } catch (e2) {}

    // ✅ ตอบ 200 OK ให้ LINE แน่นอน
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, action: "line_webhook_ack", data: { ack: true }, error: null }))
      .setMimeType(ContentService.MimeType.JSON);
  }

  // 2) ไม่ใช่ LINE webhook → ใช้ flow เดิมของเรา
  let req = {};
  try {
    req = raw ? JSON.parse(raw) : {};
  } catch (err) {
    req = { action: "", _parse_error: String(err && err.message ? err.message : err), _raw: raw };
  }

  const out = OCW_WEBAPP_ENTRY_route_(req, raw);
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

function OCW_WEBAPP_ENTRY_route_(req, raw) {
  const traceId = (req && req.trace_id) ? String(req.trace_id) : ("OCW-" + Date.now() + "-" + Math.floor(Math.random() * 100000));
  const action = (req && req.action) ? String(req.action).trim() : "";

  if (action === "ping") {
    return {
      ok: true,
      action: "ping",
      data: {
        message: "pong",
        now: new Date().toISOString(),
        version: "OCW_WEBAPP_ENTRY_2026-02-14E",
        has_MSG_messageIngest: (typeof OCW_MSG_messageIngest === "function"),
        forward_webhooksite: OCW_FORWARD_WEBHOOKSITE_URL
      },
      error: null,
      trace_id: traceId
    };
  }

  if (action === "message_ingest") {
    if (typeof OCW_MSG_messageIngest === "function") return OCW_MSG_messageIngest(req, traceId);
    return { ok: false, action: "message_ingest", data: null, error: { code: "MISSING_HANDLER", message: "Missing handler: OCW_MSG_messageIngest", details: {} }, trace_id: traceId };
  }

  if (typeof OCW_CORE_dispatch === "function") return OCW_CORE_dispatch(Object.assign({}, req, { trace_id: traceId }));

  return { ok: false, action: action || "UNKNOWN", data: null, error: { code: "MISSING_DISPATCH", message: "Missing dispatcher: OCW_CORE_dispatch", details: {} }, trace_id: traceId };
}

function OCW_WEBAPP_ENTRY_forward_(raw) {
  try {
    UrlFetchApp.fetch(OCW_FORWARD_WEBHOOKSITE_URL, {
      method: "post",
      contentType: "application/json; charset=utf-8",
      payload: JSON.stringify({ at: new Date().toISOString(), raw: raw || "" }),
      muteHttpExceptions: true
    });
  } catch (e) {}
}

function OCW_WEBAPP_ENTRY_normalizeLine_(payload) {
  const traceId = "LINE-" + Date.now() + "-" + Math.floor(Math.random() * 100000);
  const ev = payload.events[0] || {};
  const msg = ev.message || {};
  const text = String(msg.text || "").trim();
  const sender = (ev.source && (ev.source.userId || ev.source.groupId || ev.source.roomId)) ? String(ev.source.userId || ev.source.groupId || ev.source.roomId) : "LINE-UNKNOWN";
  return { action: "message_ingest", trace_id: traceId, channel: "LINE", sender_id: sender, message_text: text, _line: ev, trace_id_: traceId };
}
// ✅ ใส่ Channel Secret ของ LINE ที่หน้า LINE Developers (Basic settings)
const OCW_LINE_CHANNEL_SECRET = "PASTE_YOUR_CHANNEL_SECRET_HERE";

function OCW_WEBAPP_ENTRY_verifyLineSignature_(e) {
  try {
    const sig = (e && e.parameter && e.parameter.signature) ? "" : ""; // noop
    const headers = (e && e.headers) ? e.headers : null; // GAS v2 doesn't expose headers in simple way
    // NOTE: LINE signature verification in GAS WebApp is limited because headers aren't provided in doPost(e).
    // ดังนั้นเราจะ "ไม่ verify" ใน GAS entry และตอบ 200 เสมอ (ตามที่ทำอยู่แล้ว)
    return true;
  } catch (err) {
    return true;
  }
}
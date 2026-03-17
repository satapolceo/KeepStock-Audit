/** OCW_RoomLocks.gs (SAFE REPLACE)
 * Version: OCW_ROOMLOCKS_2026-02-12B
 * Sheet: OCW_ROOM_LOCKS
 */

function OCW_RL_cfg_() {
  return { sheetName: "OCW_ROOM_LOCKS", ttlMinutes: 30 };
}

function OCW_RL_initSheet_() {
  const ss = SpreadsheetApp.getActive();
  const cfg = OCW_RL_cfg_();
  let sh = ss.getSheetByName(cfg.sheetName);
  if (!sh) sh = ss.insertSheet(cfg.sheetName);
  if (sh.getLastRow() === 0) {
    sh.appendRow(["locked_at_iso","expires_at_iso","room_id","status","channel","sender_id","trace_id","note"]);
  }
  return sh;
}

function OCW_RL_isLocked(roomId) {
  const sh = OCW_RL_initSheet_();
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return { locked: false };

  const values = sh.getRange(2, 1, lastRow - 1, 8).getValues();
  const now = new Date();

  for (let i = values.length - 1; i >= 0; i--) {
    const row = values[i];
    const expiresIso = row[1];
    const rid = String(row[2] || "");
    const status = String(row[3] || "");
    if (rid !== String(roomId)) continue;
    if (status !== "LOCKED") return { locked: false };
    const exp = expiresIso ? new Date(expiresIso) : null;
    if (exp && exp.getTime() > now.getTime()) return { locked: true, expires_at_iso: expiresIso };
    return { locked: false };
  }
  return { locked: false };
}

function OCW_RL_lock(roomId, channel, senderId, traceId, note) {
  if (!roomId) return OCW_RESP_err("BAD_REQ", "Missing room_id", { room_id: roomId }, traceId);

  const st = OCW_RL_isLocked(roomId);
  if (st.locked) {
    return OCW_RESP_err("ROOM_LOCKED", "Room already locked", { room_id: roomId, expires_at_iso: st.expires_at_iso }, traceId);
  }

  const sh = OCW_RL_initSheet_();
  const cfg = OCW_RL_cfg_();
  const now = new Date();
  const exp = new Date(now.getTime() + cfg.ttlMinutes * 60 * 1000);

  sh.appendRow([
    now.toISOString(), exp.toISOString(),
    String(roomId), "LOCKED",
    String(channel || ""), String(senderId || ""),
    String(traceId || ""), String(note || "")
  ]);

  return OCW_RESP_ok("room_lock", {
    room_id: String(roomId),
    locked_at_iso: now.toISOString(),
    expires_at_iso: exp.toISOString(),
    ttl_minutes: cfg.ttlMinutes
  }, traceId);
}

function OCW_RL_handleRoomLockAction(req, traceIdOverride) {
  const traceId = traceIdOverride || (req && req.trace_id) || OCW_UTIL_traceId_("OCW");
  const roomId = (req && (req.room_id || req.roomId)) ? String(req.room_id || req.roomId) : "";
  const channel = (req && req.channel) ? String(req.channel) : "";
  const senderId = (req && req.sender_id) ? String(req.sender_id) : "";

  const res = OCW_RL_lock(roomId, channel, senderId, traceId, "action=room_lock");
  if (!res.ok) return res;

  res.data.reply_text =
    "ล็อกห้อง " + roomId + " ให้แล้วครับ ✅\n" +
    "รบกวนส่งชื่อ + เบอร์โทร และวัน/เวลาที่สะดวกเข้าชมได้เลยครับ";
  return res;
}

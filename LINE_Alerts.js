/**
 * LINE_Alerts.gs (SAFE REPLACE - FULL FILE)
 * Version: LINE_ALERTS_2026-02-09B
 *
 * FIX (2026-02-09B):
 * - Due/Collect today (DB): do NOT alert if payment date exists in column O (auto pay date)
 *   Rule:
 *     - If dueDate (N) = today
 *     - and payDate (O) is a valid date
 *     - and payDate <= dueDate
 *     => skip (already paid / prepaid)
 * - Also skip if status contains "จ่ายแล้ว" (extra safety)
 *
 * Notes:
 * - No onOpen()
 * - Overdue from Dashboard remains Mode B (1 room = 1 message)
 */

/** =========================
 *  CONFIG (EDIT HERE)
 *  ========================= */
const KS_LINE_ALERTS_CFG = {
  // LINE OA
  LINE_ACCESS_TOKEN: "wtCyo052dgDljjiTvwSc/OZQTI6NV3CHoAN3ymIUWOecrztB9naVgSbZSE22ft0Q8ixcK8/VBRyZSgtEcxhzXxPPEIYbzTpViMjLtq8hI1ZvflG2ti0agBhsr2uEW82Xps+kvs3PPQrRJNtkesHPqwdB04t89/1O/w1cDnyilFU=",
  LINE_TARGET_TYPE: "group", // "group" | "user" | "room"
  LINE_TARGET_ID: "C6757e957915350c98ea80fcb70fdfc28",

  // Email
  EMAIL_TO: "satapol2011@gmail.com, keepstocksme@gmail.com",
  EMAIL_CC: "",

  // Sheets
  SHEET_DASH: "แดชบอร์ดผู้บริหาร",
  DASH_HEADER_ROW: 14,
  DASH_COL_START: 9,  // I=9
  DASH_COL_END: 13,   // M=13
  DASH_DATA_START_ROW: 15,

  SHEET_DB: "DB",

  // DB headers (must match your real headers)
  // NOTE: PAY_DATE_AUTO is used for column O "วันที่ชำระเงิน (ออโต้)" (fallback to column O if header not found)
  DB_HEADERS: {
    ROOM: "ห้อง",
    TENANT: "ชื่อผู้เช่า",
    DUE_DATE: "วันที่เก็บค่าเช่า",
    STATUS: "สถานะ",
    CONTRACT_END: "วันสิ้นสุดสัญญา",
    PAY_DATE_AUTO: "วันที่ชำระเงิน (ออโต้)"
  },

  // Contract alert days
  CONTRACT_ALERT_DAYS: [30, 14, 7],

  // Behavior
  INCLUDE_EMAIL: true,
  INCLUDE_LINE: true,

  // Timezone
  TZ: "Asia/Bangkok"
};

/** =========================
 *  PUBLIC ENTRYPOINT
 *  ========================= */
function LINEALERTS_runDaily0830() {
  const now = new Date();
  const todayKey = _fmtDateKey_(now);

  // Global daily dedupe (prevents accidental multi-trigger runs)
  if (_dedupeGlobalDaily_("LINEALERTS_DAILY", todayKey)) {
    _log_("SKIP", `Global daily dedupe hit for ${todayKey}`);
    return;
  }

  const ss = SpreadsheetApp.getActive();

  // (1) 🔴 Overdue from Dashboard => Mode B (one room per message)
  const overdueItems = _readOverdueFromDashboard_(ss);

  // (2) 🟡 Due/Collect today from DB (NOW checks payment date in column O)
  const dueTodayItems = _readDueTodayFromDB_(ss);

  // (3) ⏳ Contract expiring soon from DB
  const contractItems = _readContractExpiringFromDB_(ss);

  // If nothing to send
  if (overdueItems.length === 0 && dueTodayItems.length === 0 && contractItems.length === 0) {
    const msgNone = `✅ KeepStock แจ้งเตือน (ไม่มีรายการ)\nวันที่: ${_fmtHumanDate_(now)}\n— ไม่มีรายการค้างชำระ/ครบกำหนด/ใกล้หมดสัญญา`;
    _sendAll_(msgNone, "[KeepStock] Daily Alerts: NONE", msgNone);
    return;
  }

  // Send overdue: Mode B => 1 room = 1 message (dedupe per-room per day)
  for (const it of overdueItems) {
    const roomKey = (it.room || "").trim();
    if (!roomKey) continue;

    if (_dedupeRoomDaily_("OVERDUE", roomKey, todayKey)) {
      _log_("SKIP", `Room daily dedupe hit OVERDUE room=${roomKey} day=${todayKey}`);
      continue;
    }

    const msg = _formatOverdueMessage_(it, now);
    _sendAll_(msg, `[KeepStock] OVERDUE ${roomKey}`, msg);
  }

  // Send combined DB summary (to reduce spam)
  const summaryMsg = _formatDBSummaryMessage_(dueTodayItems, contractItems, now);
  if (summaryMsg) {
    if (_dedupeGlobalDaily_("LINEALERTS_DB_SUMMARY", todayKey)) {
      _log_("SKIP", `DB summary dedupe hit day=${todayKey}`);
    } else {
      _sendAll_(summaryMsg, "[KeepStock] DB Alerts Summary", summaryMsg);
    }
  }
}

/** =========================
 *  OPTIONAL: Install trigger
 *  ========================= */
function LINEALERTS_installDaily0830Trigger() {
  const fnName = "LINEALERTS_runDaily0830";

  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(t => {
    if (t.getHandlerFunction && t.getHandlerFunction() === fnName) {
      ScriptApp.deleteTrigger(t);
    }
  });

  ScriptApp.newTrigger(fnName)
    .timeBased()
    .everyDays(1)
    .atHour(8)
    .nearMinute(30)
    .create();

  _log_("OK", "Installed daily trigger at ~08:30");
}

/** =========================
 *  READERS
 *  ========================= */

/**
 * Dashboard table:
 * I=ห้อง, J=ผู้เช่า, K=กำหนดเก็บเงิน, L=ชำระล่าสุด, M=สถานะ
 */
function _readOverdueFromDashboard_(ss) {
  const sh = ss.getSheetByName(KS_LINE_ALERTS_CFG.SHEET_DASH);
  if (!sh) throw new Error(`ไม่พบชีท: ${KS_LINE_ALERTS_CFG.SHEET_DASH}`);

  const lastRow = sh.getLastRow();
  if (lastRow < KS_LINE_ALERTS_CFG.DASH_DATA_START_ROW) return [];

  const numRows = lastRow - KS_LINE_ALERTS_CFG.DASH_DATA_START_ROW + 1;
  const range = sh.getRange(
    KS_LINE_ALERTS_CFG.DASH_DATA_START_ROW,
    KS_LINE_ALERTS_CFG.DASH_COL_START,
    numRows,
    KS_LINE_ALERTS_CFG.DASH_COL_END - KS_LINE_ALERTS_CFG.DASH_COL_START + 1
  );
  const values = range.getValues();

  const items = [];
  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const room = (row[0] || "").toString().trim(); // I
    const tenant = (row[1] || "").toString().trim(); // J
    const due = row[2]; // K
    const lastPay = row[3]; // L
    const status = (row[4] || "").toString().trim(); // M

    if (!room) continue;

    const s = status.toLowerCase();
    const isOverdue =
      s.includes("ค้าง") ||
      s.includes("ยังไม่จ่าย") ||
      s.includes("ค้างชำระ") ||
      s.includes("overdue");

    if (!isOverdue) continue;

    items.push({
      room,
      tenant,
      due_date: due,
      last_pay: lastPay,
      status
    });
  }
  return items;
}

/**
 * DB Due/Collect today:
 * RULE (FIX):
 * - Alert only if dueDate (N) = today AND NOT already paid/prepaid
 * - "Already paid/prepaid" if:
 *    - payDate (O) is valid AND payDate <= dueDate
 *   OR
 *    - status contains "จ่ายแล้ว"
 */
function _readDueTodayFromDB_(ss) {
  const sh = ss.getSheetByName(KS_LINE_ALERTS_CFG.SHEET_DB);
  if (!sh) throw new Error(`ไม่พบชีท: ${KS_LINE_ALERTS_CFG.SHEET_DB}`);

  const data = sh.getDataRange().getValues();
  if (!data || data.length < 2) return [];

  const header = data[0].map(x => (x || "").toString().trim());

  // Required indexes
  const baseIdx = _mapHeaderIndexRequired_(header, {
    ROOM: KS_LINE_ALERTS_CFG.DB_HEADERS.ROOM,
    TENANT: KS_LINE_ALERTS_CFG.DB_HEADERS.TENANT,
    DUE_DATE: KS_LINE_ALERTS_CFG.DB_HEADERS.DUE_DATE,
    STATUS: KS_LINE_ALERTS_CFG.DB_HEADERS.STATUS
  });

  // Payment date (auto) index:
  // Try header name first, else fallback to column O (1-based 15 => 0-based 14)
  let payAutoIdx = _findHeaderIndexAny_(header, [
    KS_LINE_ALERTS_CFG.DB_HEADERS.PAY_DATE_AUTO,
    "วันที่ชำระเงิน(ออโต้)",
    "วันที่ชำระเงิน ออโต้",
    "วันที่ชำระเงิน"
  ]);
  if (payAutoIdx === -1) payAutoIdx = 14; // Column O fallback

  const today = _stripTime_(new Date());
  const out = [];

  for (let r = 1; r < data.length; r++) {
    const row = data[r];

    const room = _safeCellStr_(row[baseIdx.ROOM]);
    const tenant = _safeCellStr_(row[baseIdx.TENANT]);
    const dueDate = row[baseIdx.DUE_DATE];   // column N expected
    const status = _safeCellStr_(row[baseIdx.STATUS]);
    const statusLower = status.toLowerCase();

    if (!room) continue;
    if (!_isValidDate_(dueDate)) continue;

    const dueDay = _stripTime_(new Date(dueDate));
    const isToday = dueDay.getTime() === today.getTime();
    if (!isToday) continue;

    // Exclude vacant
    if (statusLower.includes("ห้องว่าง")) continue;

    // Extra safety: if status says paid => skip
    if (statusLower.includes("จ่ายแล้ว")) continue;

    // Payment-date check (Column O)
    const payDate = row[payAutoIdx];
    if (_isValidDate_(payDate)) {
      const payDay = _stripTime_(new Date(payDate));
      // If paid/prepaid on/before due date => do NOT alert
      if (payDay.getTime() <= dueDay.getTime()) continue;
    }

    out.push({
      room,
      tenant,
      due_date: dueDate,
      pay_date_auto: (_isValidDate_(payDate) ? payDate : ""),
      status
    });
  }

  return out;
}

/**
 * DB Contract Expiring soon:
 */
function _readContractExpiringFromDB_(ss) {
  const sh = ss.getSheetByName(KS_LINE_ALERTS_CFG.SHEET_DB);
  if (!sh) throw new Error(`ไม่พบชีท: ${KS_LINE_ALERTS_CFG.SHEET_DB}`);

  const data = sh.getDataRange().getValues();
  if (!data || data.length < 2) return [];

  const header = data[0].map(x => (x || "").toString().trim());
  const idx = _mapHeaderIndexRequired_(header, {
    ROOM: KS_LINE_ALERTS_CFG.DB_HEADERS.ROOM,
    TENANT: KS_LINE_ALERTS_CFG.DB_HEADERS.TENANT,
    STATUS: KS_LINE_ALERTS_CFG.DB_HEADERS.STATUS,
    CONTRACT_END: KS_LINE_ALERTS_CFG.DB_HEADERS.CONTRACT_END
  });

  const today = _stripTime_(new Date());
  const alertDays = KS_LINE_ALERTS_CFG.CONTRACT_ALERT_DAYS.slice().sort((a,b)=>a-b);

  const out = [];
  for (let r = 1; r < data.length; r++) {
    const row = data[r];
    const room = _safeCellStr_(row[idx.ROOM]);
    const tenant = _safeCellStr_(row[idx.TENANT]);
    const endDate = row[idx.CONTRACT_END];
    const status = _safeCellStr_(row[idx.STATUS]);

    if (!room) continue;
    if (!_isValidDate_(endDate)) continue;

    const endDay = _stripTime_(new Date(endDate));
    const diffDays = Math.floor((endDay.getTime() - today.getTime()) / (24 * 3600 * 1000));

    if (diffDays < 0) continue;
    if (!alertDays.includes(diffDays)) continue;

    if (status.toLowerCase().includes("ห้องว่าง")) continue;

    out.push({
      room,
      tenant,
      contract_end: endDate,
      days_left: diffDays,
      status
    });
  }
  return out;
}

/** =========================
 *  FORMATTERS
 *  ========================= */

function _formatOverdueMessage_(it, now) {
  const lines = [];
  lines.push(`🔴 แจ้งเตือนค้างชำระ (แยกห้อง)`);
  lines.push(`วันที่: ${_fmtHumanDate_(now)}`);
  lines.push(`ห้อง: ${it.room}`);
  if (it.tenant) lines.push(`ผู้เช่า: ${it.tenant}`);
  if (_isValidDate_(it.due_date)) lines.push(`กำหนดเก็บเงิน: ${_fmtShortDate_(it.due_date)}`);
  else if (it.due_date) lines.push(`กำหนดเก็บเงิน: ${it.due_date}`);
  if (_isValidDate_(it.last_pay)) lines.push(`ชำระล่าสุด: ${_fmtShortDate_(it.last_pay)}`);
  else if (it.last_pay) lines.push(`ชำระล่าสุด: ${it.last_pay}`);
  if (it.status) lines.push(`สถานะ: ${it.status}`);
  return lines.join("\n");
}

function _formatDBSummaryMessage_(dueTodayItems, contractItems, now) {
  const lines = [];
  lines.push(`📌 KeepStock สรุปแจ้งเตือน (DB)`);
  lines.push(`วันที่: ${_fmtHumanDate_(now)}`);

  if (dueTodayItems.length > 0) {
    lines.push("");
    lines.push(`🟡 ถึงวันเก็บค่าเช่า/ครบกำหนดวันนี้ (${dueTodayItems.length} ห้อง)`);
    for (const it of dueTodayItems) {
      const bits = [];
      bits.push(`- ${it.room}`);
      if (it.tenant) bits.push(it.tenant);
      bits.push(_isValidDate_(it.due_date) ? _fmtShortDate_(it.due_date) : (it.due_date || ""));
      // show pay_date_auto if exists (debug-friendly)
      if (_isValidDate_(it.pay_date_auto)) bits.push(`ชำระ(ออโต้): ${_fmtShortDate_(it.pay_date_auto)}`);
      if (it.status) bits.push(`(${it.status})`);
      lines.push(bits.filter(Boolean).join(" | "));
    }
  }

  if (contractItems.length > 0) {
    lines.push("");
    lines.push(`⏳ ใกล้หมดสัญญา (${contractItems.length} ห้อง)`);
    contractItems.sort((a,b)=>a.days_left-b.days_left);
    for (const it of contractItems) {
      const bits = [];
      bits.push(`- ${it.room}`);
      if (it.tenant) bits.push(it.tenant);
      bits.push(`เหลือ ${it.days_left} วัน`);
      bits.push(_isValidDate_(it.contract_end) ? _fmtShortDate_(it.contract_end) : (it.contract_end || ""));
      lines.push(bits.filter(Boolean).join(" | "));
    }
  }

  if (lines.length <= 2) return "";
  return lines.join("\n");
}

/** =========================
 *  SENDERS
 *  ========================= */

function _sendAll_(text, emailSubject, emailBody) {
  if (KS_LINE_ALERTS_CFG.INCLUDE_LINE) _sendLine_(text);
  if (KS_LINE_ALERTS_CFG.INCLUDE_EMAIL) _sendEmail_(emailSubject, emailBody);
}

function _sendLine_(text) {
  const token = KS_LINE_ALERTS_CFG.LINE_ACCESS_TOKEN;
  const targetId = KS_LINE_ALERTS_CFG.LINE_TARGET_ID;
  if (!token || token.includes("PUT_")) throw new Error("กรุณาตั้งค่า LINE_ACCESS_TOKEN ใน KS_LINE_ALERTS_CFG");
  if (!targetId || targetId.includes("PUT_")) throw new Error("กรุณาตั้งค่า LINE_TARGET_ID ใน KS_LINE_ALERTS_CFG");

  const url = "https://api.line.me/v2/bot/message/push";
  const payload = { to: targetId, messages: [{ type: "text", text: text }] };

  const res = UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "application/json",
    headers: { Authorization: "Bearer " + token },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    _log_("ERR", `LINE push failed code=${code} body=${res.getContentText()}`);
    throw new Error(`LINE push failed (HTTP ${code})`);
  }

  _log_("OK", `LINE sent (${text.length} chars)`);
}

function _sendEmail_(subject, body) {
  const to = (KS_LINE_ALERTS_CFG.EMAIL_TO || "").trim();
  if (!to) return;

  const opt = {};
  const cc = (KS_LINE_ALERTS_CFG.EMAIL_CC || "").trim();
  if (cc) opt.cc = cc;

  GmailApp.sendEmail(to, subject || "[KeepStock] Alerts", body || "", opt);
  _log_("OK", `EMAIL sent to=${to}`);
}

/** =========================
 *  DEDUPE
 *  ========================= */

function _dedupeGlobalDaily_(keyPrefix, dayKey) {
  const props = PropertiesService.getScriptProperties();
  const key = `${keyPrefix}__${dayKey}`;
  const v = props.getProperty(key);
  if (v) return true;
  props.setProperty(key, new Date().toISOString());
  return false;
}

function _dedupeRoomDaily_(keyPrefix, room, dayKey) {
  const props = PropertiesService.getScriptProperties();
  const safeRoom = (room || "").toString().trim().replace(/\s+/g, "");
  const key = `${keyPrefix}__ROOM__${safeRoom}__${dayKey}`;
  const v = props.getProperty(key);
  if (v) return true;
  props.setProperty(key, new Date().toISOString());
  return false;
}

/** =========================
 *  HELPERS
 *  ========================= */

function _mapHeaderIndexRequired_(headerArr, requiredMap) {
  const map = {};
  for (let i = 0; i < headerArr.length; i++) {
    const h = (headerArr[i] || "").toString().trim();
    if (h) map[h] = i;
  }

  const idx = {};
  for (const k in requiredMap) {
    const name = requiredMap[k];
    if (!(name in map)) throw new Error(`ไม่พบคอลัมน์ "${name}" ในชีท DB`);
    idx[k] = map[name];
  }
  return idx;
}

function _findHeaderIndexAny_(headerArr, candidates) {
  const norm = headerArr.map(x => (x || "").toString().trim());
  for (const c of candidates) {
    if (!c) continue;
    const needle = c.toString().trim();
    const i = norm.indexOf(needle);
    if (i !== -1) return i;
  }
  return -1;
}

function _fmtDateKey_(d) {
  return Utilities.formatDate(d, KS_LINE_ALERTS_CFG.TZ, "yyyy-MM-dd");
}

function _fmtHumanDate_(d) {
  return Utilities.formatDate(d, KS_LINE_ALERTS_CFG.TZ, "dd/MM/yyyy");
}

function _fmtShortDate_(d) {
  return Utilities.formatDate(new Date(d), KS_LINE_ALERTS_CFG.TZ, "dd/MM/yyyy");
}

function _stripTime_(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function _isValidDate_(x) {
  if (!x) return false;
  const d = new Date(x);
  return Object.prototype.toString.call(d) === "[object Date]" && !isNaN(d.getTime());
}

function _safeCellStr_(x) {
  if (x === null || x === undefined) return "";
  return x.toString().trim();
}

function _log_(level, msg) {
  try { console.log(`[LINEALERTS][${level}] ${msg}`); } catch (e) {}
}
function LINEALERTS_resetDedupeToday() {
  const props = PropertiesService.getScriptProperties();
  const todayKey = Utilities.formatDate(new Date(), KS_LINE_ALERTS_CFG.TZ, "yyyy-MM-dd");

  // ลบเฉพาะคีย์ dedupe ของวันนี้ทั้งหมด
  const all = props.getProperties();
  const keys = Object.keys(all);

  let cleared = 0;
  keys.forEach(k => {
    if (k.endsWith(`__${todayKey}`)) {
      props.deleteProperty(k);
      cleared++;
    }
  });

  console.log(`[LINEALERTS][OK] RESET dedupe for ${todayKey}, cleared=${cleared}`);
}


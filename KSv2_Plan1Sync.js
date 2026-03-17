/**
 * KSv2_Plan1Sync.gs (SAFE REPLACE — FULL FILE)
 * Version: KSv2_PLAN1SYNC_2026-02-08C__FLEX_HEADERS__PASTEL__SCHEMA_WATCH__TOOLTIP_EXT
 *
 * GOAL:
 * - Plan1: Sync room cell background color from DB column "สถานะ"
 * - Plan1: Tooltip includes core fields + optional fields (ส่วนกลาง, Agent) if present in DB
 * - Schema Watch: detect DB header changes and log to PLAN1_SCHEMA_ALERTS + toast (manual run)
 *
 * NOTE:
 * - NO menus here, NO triggers here (per your structure)
 * - Touch ONLY Plan1 room cells: background + note
 */

var KSv2 = KSv2 || {};

var KSv2_PLAN1_CFG = {
  DB_SHEET: "DB",
  PLAN_SHEET: "Plan1",

  ROOM_REGEX: /^M\d+$/i,

  CONFIG_SHEET: "KS_CONFIG",
  KEY_FLOOR2_START: "FLOOR2_START",
  DEFAULT_FLOOR2_START: 74,

  // Schema watch keys
  KEY_DB_HEADERS_LAST: "PLAN1_DB_HEADERS_LAST",
  ALERTS_SHEET: "PLAN1_SCHEMA_ALERTS",

  TOOLTIP_ENABLED: true
};

// ==============================
// PUBLIC (called by Sync menu)
// ==============================
function KSv2_PLAN1_syncNow() {
  return _KSv2_PLAN1_syncCore_("MANUAL");
}
function KSv2_PLAN1_refresh() {
  return KSv2_PLAN1_syncNow();
}

// ==============================
// CORE
// ==============================
function _KSv2_PLAN1_syncCore_(mode) {
  var ss = SpreadsheetApp.getActive();
  var db = ss.getSheetByName(KSv2_PLAN1_CFG.DB_SHEET);
  var plan = ss.getSheetByName(KSv2_PLAN1_CFG.PLAN_SHEET);

  if (!db) throw new Error("ไม่พบชีท DB");
  if (!plan) throw new Error("ไม่พบชีท Plan1");

  var floor2Start = _KSv2_PLAN1_getFloor2Start_();

  // --- Read DB headers ---
  var dbLastRow = db.getLastRow();
  var dbLastCol = db.getLastColumn();
  if (dbLastRow < 2) return { ok: true, touched: 0, reason: "DB empty" };

  var headers = db.getRange(1, 1, 1, dbLastCol).getDisplayValues()[0].map(function (x) {
    return String(x || "").trim();
  });

  // Schema watch (manual mode only): detect header changes
  if (mode === "MANUAL") {
    _KSv2_PLAN1_schemaWatch_(headers);
  }

  // Flexible header map
  var H = _KSv2_PLAN1_buildHeaderMapFlexible_(headers);

  // Required columns
  var req = ["ROOM", "SQM", "TENANT", "PAY_CYCLE", "DUE_DATE", "STATUS_V"];
  var missing = [];
  req.forEach(function (k) { if (!H[k]) missing.push(k); });
  if (missing.length) {
    throw new Error(
      "Plan1Sync: ไม่พบหัวคอลัมน์ที่จำเป็น: " + missing.join(", ") + "\n" +
      "HEADERS=" + headers.join(" | ")
    );
  }

  // Optional columns (auto if present)
  // - CENTRAL (สถานะส่วนกลาง/ค่าส่วนกลาง)
  // - AGENT (Agent Name)
  // - RENT (ค่าเช่า) ถ้ามี
  // - PHONE/CONTACT ถ้ามี (กันอนาคต)
  // (ไม่พบก็ข้าม ไม่พัง)
  var opt = {
    CENTRAL: _KSv2_PLAN1_findCol_(headers, [
      "ค่าส่วนกลาง", "สถานะค่าส่วนกลาง", "สถานะส่วนกลาง", "ส่วนกลาง", "ค่าส่วนกลางปี", "ค่าส่วนกลาง(ปี)"
    ]),
    AGENT: _KSv2_PLAN1_findCol_(headers, [
      "agent", "agentname", "agent name", "ชื่อagent", "ชื่อเอเย่นต์", "เอเย่นต์", "ผู้ดูแล"
    ]),
    RENT: _KSv2_PLAN1_findCol_(headers, [
      "ค่าเช่า", "ค่าเช่าเดิม", "ค่าเช่าต่อเดือน", "rent"
    ]),
    CONTACT: _KSv2_PLAN1_findCol_(headers, [
      "ผู้ติดต่อ", "ชื่อผู้ติดต่อ", "contact", "contactname"
    ]),
    PHONE: _KSv2_PLAN1_findCol_(headers, [
      "โทรศัพท์", "เบอร์โทร", "phone", "mobile"
    ])
  };

  // --- Read DB rows ---
  var n = dbLastRow - 1;
  var disp = db.getRange(2, 1, n, dbLastCol).getDisplayValues();

  var roomInfo = {};
  for (var i = 0; i < n; i++) {
    var room = String(disp[i][H.ROOM - 1] || "").trim().toUpperCase();
    if (!room) continue;

    var roomNo = _KSv2_PLAN1_roomNo_(room);
    var floor = (roomNo >= floor2Start) ? 2 : 1;

    roomInfo[room] = {
      room: room,
      roomNo: roomNo,
      floor: floor,
      sqm: String(disp[i][H.SQM - 1] || "").trim(),
      tenant: String(disp[i][H.TENANT - 1] || "").trim(),
      payCycle: String(disp[i][H.PAY_CYCLE - 1] || "").trim(),
      dueDate: String(disp[i][H.DUE_DATE - 1] || "").trim(),
      status: String(disp[i][H.STATUS_V - 1] || "").trim(),

      // Optional (auto)
      central: opt.CENTRAL ? String(disp[i][opt.CENTRAL - 1] || "").trim() : "",
      agent: opt.AGENT ? String(disp[i][opt.AGENT - 1] || "").trim() : "",
      rent: opt.RENT ? String(disp[i][opt.RENT - 1] || "").trim() : "",
      contact: opt.CONTACT ? String(disp[i][opt.CONTACT - 1] || "").trim() : "",
      phone: opt.PHONE ? String(disp[i][opt.PHONE - 1] || "").trim() : ""
    };
  }

  // --- Update Plan1 map (ONLY room cells bg + note) ---
  var rng = plan.getDataRange();
  var planVals = rng.getDisplayValues();
  var bgs = rng.getBackgrounds();
  var notes = KSv2_PLAN1_CFG.TOOLTIP_ENABLED ? rng.getNotes() : null;

  var touched = 0;

  for (var r = 0; r < planVals.length; r++) {
    for (var c = 0; c < planVals[0].length; c++) {
      var txt = String(planVals[r][c] || "").trim();
      if (!txt) continue;
      if (!KSv2_PLAN1_CFG.ROOM_REGEX.test(txt)) continue;

      var key = txt.toUpperCase();
      var info = roomInfo[key];

      if (!info) {
        bgs[r][c] = "#FFFFFF";
        if (notes) notes[r][c] = "ไม่พบใน DB\nห้อง: " + key;
        touched++;
        continue;
      }

      bgs[r][c] = _KSv2_PLAN1_colorByStatus_(info.status);

      if (notes) {
        var lines = [];
        lines.push("ห้อง: " + info.room);
        lines.push("ชั้น: " + info.floor);
        lines.push("ตร.ม.: " + (info.sqm || "-"));
        lines.push("ผู้เช่า: " + (info.tenant || "(ไม่มีผู้เช่า)"));
        lines.push("แพ็กเกจ: " + (info.payCycle || "-"));
        if (info.rent) lines.push("ค่าเช่า: " + info.rent);
        lines.push("เก็บค่าเช่า: " + (info.dueDate || "-"));
        lines.push("สถานะ: " + (info.status || "-"));

        // NEW: ส่วนกลาง + Agent (auto if present)
        if (info.central) lines.push("ส่วนกลาง: " + info.central);
        if (info.agent) lines.push("Agent: " + info.agent);

        // Optional future-proof
        if (info.contact) lines.push("ผู้ติดต่อ: " + info.contact);
        if (info.phone) lines.push("โทร: " + info.phone);

        notes[r][c] = lines.join("\n");
      }

      touched++;
    }
  }

  rng.setBackgrounds(bgs);
  if (notes) rng.setNotes(notes);

  if (mode === "MANUAL") {
    ss.toast("อัพเดท Plan1 สำเร็จ ✅ (rooms touched: " + touched + ")", "KeepStock", 4);
  }

  return { ok: true, touched: touched, floor2Start: floor2Start, ver: "KSv2_PLAN1SYNC_2026-02-08C" };
}

// ==============================
// SCHEMA WATCH (แจ้งเตือนเมื่อหัวตาราง DB เปลี่ยน)
// ==============================
function _KSv2_PLAN1_schemaWatch_(headers) {
  var ss = SpreadsheetApp.getActive();
  var last = _KSv2_PLAN1_cfgGet_(KSv2_PLAN1_CFG.KEY_DB_HEADERS_LAST);
  var now = (headers || []).join(" | ");

  if (String(last || "") === String(now || "")) return;

  // Save new snapshot
  _KSv2_PLAN1_cfgSet_(KSv2_PLAN1_CFG.KEY_DB_HEADERS_LAST, now);

  // Log to ALERTS sheet
  var sh = ss.getSheetByName(KSv2_PLAN1_CFG.ALERTS_SHEET);
  if (!sh) sh = ss.insertSheet(KSv2_PLAN1_CFG.ALERTS_SHEET);

  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, 4).setValues([["เวลา", "เหตุการณ์", "หัวตาราง (ใหม่)", "หมายเหตุ"]]);
  }

  sh.appendRow([
    Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss"),
    "DB_HEADERS_CHANGED",
    now,
    "ตรวจพบการเพิ่ม/แก้ชื่อคอลัมน์ใน DB — ถ้าต้องการให้แสดงใน Plan1 เพิ่มเติม ให้บอกชื่อคอลัมน์/หัวข้อที่อยากโชว์"
  ]);

  ss.toast("พบการเปลี่ยนหัวตาราง DB → บันทึกไว้ที่ PLAN1_SCHEMA_ALERTS", "KeepStock", 6);
}

// ==============================
// FLEX HEADER FINDER
// ==============================
function _KSv2_PLAN1_norm_(x) {
  return String(x || "")
    .replace(/\s+/g, "")
    .replace(/[()（）]/g, "")
    .replace(/[\.]/g, "")
    .trim()
    .toLowerCase();
}

function _KSv2_PLAN1_findCol_(headers, candidates) {
  var H = (headers || []).map(_KSv2_PLAN1_norm_);
  var C = (candidates || []).map(_KSv2_PLAN1_norm_);

  // exact
  for (var i = 0; i < H.length; i++) {
    for (var j = 0; j < C.length; j++) {
      if (H[i] === C[j]) return i + 1;
    }
  }
  // contains
  for (var i2 = 0; i2 < H.length; i2++) {
    for (var j2 = 0; j2 < C.length; j2++) {
      if (C[j2] && H[i2].indexOf(C[j2]) >= 0) return i2 + 1;
    }
  }
  return null;
}

function _KSv2_PLAN1_buildHeaderMapFlexible_(headers) {
  var map = {};
  map.ROOM = _KSv2_PLAN1_findCol_(headers, ["ห้อง"]);
  map.SQM = _KSv2_PLAN1_findCol_(headers, [
    "ตร.ม.", "ตรม", "ตร.ม", "ขนาด", "ขนาดตร.ม", "พื้นที่", "พื้นที่ตร.ม", "sqm", "size"
  ]);
  map.TENANT = _KSv2_PLAN1_findCol_(headers, ["ชื่อผู้เช่า", "ผู้เช่า"]);
  map.PAY_CYCLE = _KSv2_PLAN1_findCol_(headers, ["การจ่ายค่าเช่า", "รอบการจ่ายค่าเช่า", "แพ็กเกจ"]);
  map.DUE_DATE = _KSv2_PLAN1_findCol_(headers, ["วันที่เก็บค่าเช่า", "วันเก็บค่าเช่า", "due"]);
  map.STATUS_V = _KSv2_PLAN1_findCol_(headers, ["สถานะ"]);
  return map;
}

// ==============================
// CONFIG get/set in KS_CONFIG
// ==============================
function _KSv2_PLAN1_getFloor2Start_() {
  var v = _KSv2_PLAN1_cfgGet_(KSv2_PLAN1_CFG.KEY_FLOOR2_START);
  var n = Number(v);
  if (!isNaN(n) && n > 0) return n;
  return KSv2_PLAN1_CFG.DEFAULT_FLOOR2_START;
}

function _KSv2_PLAN1_cfgGet_(key) {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(KSv2_PLAN1_CFG.CONFIG_SHEET);
  if (!sh) return "";

  var last = sh.getLastRow();
  if (last < 2) return "";

  var vals = sh.getRange(2, 1, last - 1, 2).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || "").trim() === String(key || "").trim()) {
      return String(vals[i][1] || "").trim();
    }
  }
  return "";
}

function _KSv2_PLAN1_cfgSet_(key, value) {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(KSv2_PLAN1_CFG.CONFIG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(KSv2_PLAN1_CFG.CONFIG_SHEET);
    sh.getRange(1, 1, 1, 2).setValues([["KEY", "VALUE"]]);
  }

  var last = sh.getLastRow();
  if (last < 2) {
    sh.getRange(2, 1, 1, 2).setValues([[key, value]]);
    return;
  }

  var vals = sh.getRange(2, 1, last - 1, 2).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || "").trim() === String(key || "").trim()) {
      sh.getRange(2 + i, 2, 1, 1).setValue(value);
      return;
    }
  }
  sh.getRange(last + 1, 1, 1, 2).setValues([[key, value]]);
}

// ==============================
// Helpers
// ==============================
function _KSv2_PLAN1_roomNo_(roomCode) {
  var m = String(roomCode || "").toUpperCase().match(/^M0*(\d+)$/);
  return m ? parseInt(m[1], 10) : 999999;
}

// ==============================
// Color map (PASTEL)
// ==============================
function _KSv2_PLAN1_colorByStatus_(statusText) {
  var s = String(statusText || "").trim();

  if (s === "ว่าง") return "#EEF1F4";
  if (s === "ยังไม่จ่าย") return "#FBE4EA";
  if (s === "ค้างชำระ") return "#F6B3B8";

  if (s === "จ่ายแล้ว-เดือนนี้") return "#DDF5E3";
  if (s === "จ่ายแล้ว-2เดือน") return "#CFF0D9";
  if (s === "จ่ายแล้ว-3เดือน") return "#BFEACF";
  if (s === "จ่ายแล้ว-6เดือน") return "#ADE3C3";
  if (s === "จ่ายแล้ว-รายปี") return "#9CDBB7";
  if (s === "จ่ายแล้ว-2ปี") return "#8AD3AA";
  if (s === "จ่ายแล้ว-3ปี") return "#78CB9E";

  return "#FFFFFF";
}

// ==============================
// COMPAT Adapter
// ==============================
KSv2.Plan1 = KSv2.Plan1 || {};
KSv2.Plan1.plan1_applyAll = function () {
  return KSv2_PLAN1_syncNow();
};

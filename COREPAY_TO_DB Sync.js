/**
 * COREPAY_TO_DB Sync.js
 * Version: COREPAY_TO_DB_2026-03-13G
 *
 * FLOW
 * 1) อ่าน CORE_PAYMENTS
 * 2) แยกสถานะการจ่าย: ปัจจุบัน / ล่วงหน้า / ย้อนหลัง
 * 3) เขียน O / V / W จาก CORE_PAYMENTS ลง DB
 * 4) ถ้ารายการเป็น "ย้อนหลัง" ให้บันทึกลงชีท "จ่ายล่าช้า (AUTO)" อัตโนมัติ
 *
 * RULE
 * - O:
 *   - รายเดือน: แสดงวันที่จ่ายล่าสุดของ "สถานะที่สำคัญที่สุด" ในเดือนปัจจุบัน
 *     ลำดับความสำคัญ = ล่วงหน้า > ย้อนหลัง > จ่ายงวดปัจจุบัน
 *   - ถ้าไม่มีรายการจ่ายของเดือนปัจจุบัน => ล้าง O
 *
 * - V:
 *   - จ่ายล่วงหน้า
 *   - จ่ายย้อนหลัง
 *   - จ่ายแล้ว-เดือนนี้
 *   - ค้างชำระ / ยังไม่จ่าย / ว่าง / สถานะระยะยาว
 *
 * - W:
 *   - จ่ายล่วงหน้า => "จ่ายแล้วล่วงหน้า" หรือ "จ่ายแล้วล่วงหน้า งวด YYYY-MM"
 *   - จ่ายย้อนหลัง => "ย้อนหลังเดือนที่ผ่านมา" หรือ "ย้อนหลังงวด YYYY-MM"
 *   - จ่ายแล้ว-เดือนนี้ => "จ่ายแล้วงวดปัจจุบัน"
 *   - สถานะระยะยาว => ใช้ชื่อสถานะนั้น
 */

function KSv2_DB_syncFromCorePayments(options) {
  if (typeof KSv2_PAYMENT_syncCorePaymentsToDb_ === "function") {
    return KSv2_PAYMENT_syncCorePaymentsToDb_(options || {});
  }

  throw new Error("KSv2_PAYMENT_syncCorePaymentsToDb_ is missing");
}

function KSv2_syncBackpayToAutoArrearsSheet_(ss, arrearsEvents, dbByRoom, tz) {
  var sheetName = "จ่ายล่าช้า (AUTO)";
  var sh = ss.getSheetByName(sheetName);
  if (!sh) throw new Error("ไม่พบชีท " + sheetName);

  var HEADER_ROW = 5;
  var DATA_START_ROW = 6;

  var lastCol = Math.max(sh.getLastColumn(), 11);
  var head = sh.getRange(HEADER_ROW, 1, 1, lastCol).getDisplayValues()[0].map(_norm_);
  var a = _mapArrearsCols_(head);

  var lastRow = sh.getLastRow();
  var dataRows = Math.max(0, lastRow - DATA_START_ROW + 1);
  var vals = dataRows > 0 ? sh.getRange(DATA_START_ROW, 1, dataRows, lastCol).getValues() : [];

  // key = room|periodYM
  var rowByKey = new Map();
  for (var i = 0; i < vals.length; i++) {
    var room = String(_getCellSafe_(vals[i], a.room) || "").trim().toUpperCase();
    var period = String(_getCellSafe_(vals[i], a.period_ym) || "").trim();
    if (!room || !period) continue;
    rowByKey.set(room + "|" + period, i);
  }

  var upsertCount = 0;

  for (var j = 0; j < arrearsEvents.length; j++) {
    var ev = arrearsEvents[j];
    var key = ev.unitId + "|" + ev.periodYM;
    var dbInfo = dbByRoom.get(ev.unitId) || null;

    var tenant = dbInfo ? dbInfo.tenant : "";
    var dueDate = dbInfo ? _deriveDueDateForPeriod_(dbInfo.dueDate, ev.periodYM) : null;

    var rowObj = new Array(lastCol).fill("");
    rowObj[a.room] = ev.unitId;
    rowObj[a.tenant] = tenant;
    rowObj[a.due_date] = dueDate || "";
    rowObj[a.period_ym] = ev.periodYM;
    rowObj[a.type] = "ย้อนหลัง";
    rowObj[a.status_open] = "จ่ายแล้ว";
    rowObj[a.receive_date] = ev.paidDate || "";
    rowObj[a.unlock_date] = "";
    rowObj[a.amount] = ev.amountPaid !== "" ? ev.amountPaid : "";
    rowObj[a.owner] = "จัมโบ้";
    rowObj[a.follow_status] = "ปิดเคส (จ่ายแล้ว)";

    if (rowByKey.has(key)) {
      var idx0 = rowByKey.get(key);
      var oldRow = vals[idx0];
      if (a.unlock_date >= 0 && oldRow[a.unlock_date]) rowObj[a.unlock_date] = oldRow[a.unlock_date];
      vals[idx0] = rowObj;
    } else {
      vals.push(rowObj);
      rowByKey.set(key, vals.length - 1);
    }
    upsertCount++;
  }

  if (vals.length > 0) {
    sh.getRange(DATA_START_ROW, 1, vals.length, lastCol).setValues(vals);
  }

  return upsertCount;
}

// =====================================================
// RULES
// =====================================================

function _isVacantRow_(payCycle, tenant, statusV) {
  var pc = String(payCycle || "").trim().toLowerCase();
  var tn = String(tenant || "").trim().toLowerCase();
  var sv = String(statusV || "").trim().toLowerCase();

  if (pc === "ห้องว่าง" || pc === "ว่าง") return true;
  if (sv === "ว่าง" || sv === "ห้องว่าง") return true;
  if ((tn === "ว่าง" || tn === "vacant" || tn === "-") && (pc === "ห้องว่าง" || pc === "ว่าง")) return true;

  return false;
}

function _isMonthlyCycle_(payCycle) {
  var s = String(payCycle || "").trim();
  if (!s) return false;
  var compact = s.replace(/\s+/g, "");

  if (s.indexOf("รายเดือน") !== -1) return true;
  if (s.indexOf("เดือนต่อเดือน") !== -1) return true;
  if (s.indexOf("ทุกเดือน") !== -1) return true;
  if (s.indexOf("ทุก 1 เดือน") !== -1) return true;
  if (compact === "ทุก1เดือน" || compact === "ทุก1เดือน") return true;
  if (s === "รายเดือน") return true;

  if (s.indexOf("2 เดือน") !== -1) return false;
  if (s.indexOf("3 เดือน") !== -1) return false;
  if (s.indexOf("6 เดือน") !== -1) return false;
  if (s.indexOf("รายปี") !== -1) return false;
  if (s.indexOf("1 ปี") !== -1) return false;
  if (s.indexOf("12 เดือน") !== -1) return false;
  if (s.indexOf("2 ปี") !== -1) return false;
  if (s.indexOf("24 เดือน") !== -1) return false;
  if (s.indexOf("3 ปี") !== -1) return false;
  if (s.indexOf("36 เดือน") !== -1) return false;

  return false;
}

function _deriveLongTermStatusFromPayCycle_(payCycle, oldV) {
  var s = String(payCycle || "").trim();

  if (!s) return _isKnownLongTermStatus_(oldV) ? oldV : "";

  if (s.indexOf("2 เดือน") !== -1) return "จ่ายแล้ว-2เดือน";
  if (s.indexOf("3 เดือน") !== -1) return "จ่ายแล้ว-3เดือน";
  if (s.indexOf("6 เดือน") !== -1) return "จ่ายแล้ว-6เดือน";
  if (s.indexOf("รายปี") !== -1 || s.indexOf("1 ปี") !== -1 || s.indexOf("12 เดือน") !== -1) return "จ่ายแล้ว-รายปี";
  if (s.indexOf("2 ปี") !== -1 || s.indexOf("24 เดือน") !== -1) return "จ่ายแล้ว-2ปี";
  if (s.indexOf("3 ปี") !== -1 || s.indexOf("36 เดือน") !== -1) return "จ่ายแล้ว-3ปี";

  return _isKnownLongTermStatus_(oldV) ? oldV : "";
}

function _isKnownLongTermStatus_(v) {
  var s = String(v || "").trim();
  return (
    s === "จ่ายแล้ว-2เดือน" ||
    s === "จ่ายแล้ว-3เดือน" ||
    s === "จ่ายแล้ว-6เดือน" ||
    s === "จ่ายแล้ว-รายปี" ||
    s === "จ่ายแล้ว-2ปี" ||
    s === "จ่ายแล้ว-3ปี"
  );
}

function _isBackpayNote_(note) {
  var s = String(note || "").trim();
  return /ย้อนหลัง|จ่ายย้อนหลัง|จ่ายล่าช้า|ค้างงวด/i.test(s);
}

function _isPrepayNote_(note) {
  var s = String(note || "").trim();
  return /จ่ายล่วงหน้า|ล่วงหน้า|ชำระล่วงหน้า/i.test(s);
}

// =====================================================
// COLOR
// =====================================================

function _applyStatusColors_(shDB, d, dbVals) {
  if (d.status === null || !dbVals || !dbVals.length) return;

  var statusColors = [];
  for (var i = 0; i < dbVals.length; i++) {
    var st = String(_getCellSafe_(dbVals[i], d.status) || "").trim();
    statusColors.push([_statusColor_(st)]);
  }

  shDB.getRange(2, d.status + 1, statusColors.length, 1).setBackgrounds(statusColors);
}

function _statusColor_(statusText) {
  var s = String(statusText || "").trim();

  if (s === "ว่าง") return "#D9E1F2";
  if (s === "ยังไม่จ่าย") return "#F4CCCC";
  if (s === "ค้างชำระ") return "#EA9999";
  if (s === "จ่ายแล้ว-เดือนนี้") return "#D9EAD3";
  if (s === "จ่ายล่วงหน้า") return "#B6D7A8";
  if (s === "จ่ายย้อนหลัง") return "#FCE5CD";
  if (s === "จ่ายแล้ว-2เดือน") return "#B6D7A8";
  if (s === "จ่ายแล้ว-3เดือน") return "#A2C4C9";
  if (s === "จ่ายแล้ว-6เดือน") return "#C9DAF8";
  if (s === "จ่ายแล้ว-รายปี") return "#FFE599";
  if (s === "จ่ายแล้ว-2ปี") return "#D9D2E9";
  if (s === "จ่ายแล้ว-3ปี") return "#F9CB9C";

  return "#FFFFFF";
}

// =====================================================
// MAP / DIAG / HELPERS
// =====================================================

function _mapPayCols_(head) {
  function idx(name) { return head.indexOf(_norm_(name)); }

  var unit = idx("unit_id");
  var period = idx("period_ym");
  var paid = idx("paid_date");
  var type = idx("payment_type");
  var note = idx("note");
  var amount = idx("amount_paid");

  if (unit === -1 || period === -1 || paid === -1) {
    throw new Error("CORE_PAYMENTS ต้องมีอย่างน้อย: unit_id, period_ym, paid_date");
  }

  return {
    unit_id: unit,
    period_ym: period,
    paid_date: paid,
    payment_type: (type === -1 ? null : type),
    note: (note === -1 ? null : note),
    amount_paid: (amount === -1 ? null : amount)
  };
}

function _mapDBCols_(head) {
  function findContains(cands) {
    for (var i = 0; i < head.length; i++) {
      var h = String(head[i] || "");
      for (var j = 0; j < cands.length; j++) {
        var kw = _norm_(cands[j]);
        if (kw && h.indexOf(kw) !== -1) return i;
      }
    }
    return null;
  }

  var room = findContains(["ห้อง"]);
  if (room === null) throw new Error('DB ต้องมีคอลัมน์ "ห้อง"');

  return {
    room: room,
    tenant: findContains(["ชื่อผู้เช่า"]),
    pay_cycle: findContains(["การจ่ายค่าเช่า"]),
    due_date: findContains(["วันที่เก็บค่าเช่า", "วันเก็บค่าเช่า"]),
    paid_auto: findContains(["วันที่ชำระเงิน (ออโต้)", "วันที่ชำระเงิน(ออโต้)", "ชำระเงิน (ออโต้)", "ชำระเงินออโต้"]),
    status: findContains(["สถานะ"]),
    note: findContains(["หมายเหตุ"])
  };
}

function _mapArrearsCols_(head) {
  function findContains(cands) {
    for (var i = 0; i < head.length; i++) {
      var h = String(head[i] || "");
      for (var j = 0; j < cands.length; j++) {
        var kw = _norm_(cands[j]);
        if (kw && h.indexOf(kw) !== -1) return i;
      }
    }
    return -1;
  }

  var out = {
    room: findContains(["ห้อง"]),
    tenant: findContains(["ผู้เช่า"]),
    due_date: findContains(["วันที่ที่ต้องชำระค่าเช่า", "วันที่ต้องชำระค่าเช่า"]),
    period_ym: findContains(["เดือนที่ค้าง", "เดือนที่ค้างชำระ"]),
    type: findContains(["ประเภท"]),
    status_open: findContains(["สถานะคงค้าง"]),
    receive_date: findContains(["วันที่รับเงินจริง"]),
    unlock_date: findContains(["วันที่ปิดล็อก"]),
    amount: findContains(["จำนวนเงิน"]),
    owner: findContains(["ผู้รับผิดชอบ"]),
    follow_status: findContains(["สถานะติดตาม"])
  };

  if (out.room < 0 || out.period_ym < 0) {
    throw new Error('ชีท "จ่ายล่าช้า (AUTO)" หัวคอลัมน์ไม่ครบ');
  }

  return out;
}

function _ensureDbDiagSheet_(ss) {
  var sh = ss.getSheetByName("SYS_COREPAY_DB_DIAG");
  if (!sh) sh = ss.insertSheet("SYS_COREPAY_DB_DIAG");

  var headers = ["ts","code","current_ym","source_row","unit_id","period_ym","payment_type","note","detail"];
  var cur = sh.getRange(1, 1, 1, headers.length).getValues()[0];
  var need = false;

  for (var i = 0; i < headers.length; i++) {
    if (String(cur[i] || "").trim() !== headers[i]) {
      need = true;
      break;
    }
  }

  if (need) sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#f4cccc");
  return sh;
}

function _appendDbDiag_(rows, o) {
  rows.push([
    new Date().toISOString(),
    o.code || "",
    o.currentYM || "",
    o.sourceRow || "",
    o.unitId || "",
    o.periodYM || "",
    o.paymentType || "",
    o.note || "",
    o.detail || ""
  ]);
}

function _flushDbDiag_(ss, rows) {
  if (!rows || !rows.length) return;
  var sh = _ensureDbDiagSheet_(ss);
  var start = sh.getLastRow() + 1;
  sh.getRange(start, 1, rows.length, rows[0].length).setValues(rows);
}

function _getCellSafe_(row, idx) {
  if (idx === null || idx === undefined || idx < 0) return "";
  return row[idx];
}

function _norm_(s) {
  return String(s || "")
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function _toNumber_(v) {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "number") return v;
  var s = String(v).replace(/,/g, "").trim();
  var n = Number(s);
  return isNaN(n) ? "" : n;
}

function _KS_DB_startOfDay_(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function _sameDate_(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  var aa = _KS_DB_startOfDay_(a);
  var bb = _KS_DB_startOfDay_(b);
  return aa.getTime() === bb.getTime();
}

function _fmtDateDiag_(d, tz) {
  if (!d) return "";
  return Utilities.formatDate(d, tz || Session.getScriptTimeZone() || "Asia/Vientiane", "yyyy-MM-dd");
}

function _toYM_(v, tz) {
  if (!v) return "";

  if (Object.prototype.toString.call(v) === "[object Date]" && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, tz || Session.getScriptTimeZone() || "Asia/Vientiane", "yyyy-MM");
  }

  var s = String(v).trim();
  if (!s) return "";

  var m1 = s.match(/^(20\d{2})-(\d{1,2})$/);
  if (m1) return m1[1] + "-" + ("0" + parseInt(m1[2], 10)).slice(-2);

  var m2 = s.match(/^(20\d{2})-(\d{2})-(\d{2})$/);
  if (m2) return m2[1] + "-" + m2[2];

  var d = new Date(s);
  if (!isNaN(d.getTime())) {
    return Utilities.formatDate(d, tz || Session.getScriptTimeZone() || "Asia/Vientiane", "yyyy-MM");
  }

  return "";
}

function _toDate_(v) {
  if (v === null || v === undefined || v === "") return null;

  if (Object.prototype.toString.call(v) === "[object Date]" && !isNaN(v.getTime())) {
    return v;
  }

  if (typeof v === "number" && isFinite(v)) {
    var epoch = new Date(1899, 11, 30);
    var dNum = new Date(epoch.getTime() + v * 24 * 3600 * 1000);
    return isNaN(dNum.getTime()) ? null : dNum;
  }

  var s = String(v).trim();
  if (!s) return null;

  var m1 = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m1) {
    var y1 = parseInt(m1[1], 10);
    var mo1 = parseInt(m1[2], 10) - 1;
    var d1 = parseInt(m1[3], 10);
    var dt1 = new Date(y1, mo1, d1);
    return isNaN(dt1.getTime()) ? null : dt1;
  }

  var m2 = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m2) {
    var dd2 = parseInt(m2[1], 10);
    var mm2 = parseInt(m2[2], 10) - 1;
    var yy2 = parseInt(m2[3], 10);
    var dt2 = new Date(yy2, mm2, dd2);
    return isNaN(dt2.getTime()) ? null : dt2;
  }

  var m3 = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  if (m3) {
    var dd3 = parseInt(m3[1], 10);
    var mm3 = parseInt(m3[2], 10) - 1;
    var yy3 = parseInt(m3[3], 10);
    yy3 = (yy3 <= 69) ? (2000 + yy3) : (1900 + yy3);
    var dt3 = new Date(yy3, mm3, dd3);
    return isNaN(dt3.getTime()) ? null : dt3;
  }

  var dt4 = new Date(s);
  return isNaN(dt4.getTime()) ? null : dt4;
}

function _deriveDueDateForPeriod_(baseDueDate, periodYM) {
  if (!baseDueDate || !periodYM) return null;
  var m = String(periodYM).match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;

  var y = parseInt(m[1], 10);
  var mo = parseInt(m[2], 10) - 1;
  var dueDay = baseDueDate.getDate();
  var lastDay = new Date(y, mo + 1, 0).getDate();
  if (dueDay > lastDay) dueDay = lastDay;

  return new Date(y, mo, dueDay);
}

function KSv2_DEBUG_checkUnit_M110() {
  var ss = SpreadsheetApp.getActive();
  var shPay = ss.getSheetByName("CORE_PAYMENTS");
  var shDB = ss.getSheetByName("DB");
  var tz = Session.getScriptTimeZone() || "Asia/Vientiane";

  if (!shPay) throw new Error("ไม่พบชีท CORE_PAYMENTS");
  if (!shDB) throw new Error("ไม่พบชีท DB");

  var payLastRow = shPay.getLastRow();
  var payLastCol = shPay.getLastColumn();
  var payHead = shPay.getRange(1, 1, 1, payLastCol).getValues()[0].map(_norm_);
  var p = _mapPayCols_(payHead);
  var payVals = shPay.getRange(2, 1, payLastRow - 1, payLastCol).getValues();

  Logger.log("=== CORE_PAYMENTS : M110 ===");
  for (var i = 0; i < payVals.length; i++) {
    var row = payVals[i];
    var unitId = String(row[p.unit_id] || "").trim().toUpperCase();
    if (unitId !== "M110") continue;

    var periodYM = _toYM_(row[p.period_ym], tz);
    var paidDate = _toDate_(row[p.paid_date]);
    var note = (p.note !== null ? String(row[p.note] || "").trim() : "");
    var paidYM = _toYM_(paidDate, tz);
    var isPrepay = _isPrepayNote_(note) || (periodYM && periodYM > Utilities.formatDate(new Date(), tz, "yyyy-MM") && paidYM === Utilities.formatDate(new Date(), tz, "yyyy-MM"));
    var isBackpay = _isBackpayNote_(note) || (periodYM && periodYM < Utilities.formatDate(new Date(), tz, "yyyy-MM") && paidYM === Utilities.formatDate(new Date(), tz, "yyyy-MM"));
    var typeTag = isPrepay ? "PREPAY" : (isBackpay ? "BACKPAY" : "CURRENT");

    Logger.log(
      "row=%s | unit=%s | period=%s | paid=%s | type=%s | note=%s | tag=%s",
      i + 2,
      unitId,
      periodYM,
      _fmtDateDiag_(paidDate, tz),
      (p.payment_type !== null ? String(row[p.payment_type] || "").trim().toUpperCase() : ""),
      note,
      typeTag
    );
  }

  var dbLastRow = shDB.getLastRow();
  var dbLastCol = shDB.getLastColumn();
  var dbHead = shDB.getRange(1, 1, 1, dbLastCol).getValues()[0].map(_norm_);
  var d = _mapDBCols_(dbHead);
  var dbVals = shDB.getRange(2, 1, dbLastRow - 1, dbLastCol).getValues();

  Logger.log("=== DB : M110 ===");
  for (var r = 0; r < dbVals.length; r++) {
    var room = String(_getCellSafe_(dbVals[r], d.room) || "").trim().toUpperCase();
    if (room !== "M110") continue;

    Logger.log(
      "row=%s | room=%s | payCycle=%s | O=%s | V=%s | W=%s",
      r + 2,
      room,
      String(_getCellSafe_(dbVals[r], d.pay_cycle) || "").trim(),
      _fmtDateDiag_(_toDate_(_getCellSafe_(dbVals[r], d.paid_auto)), tz),
      String(_getCellSafe_(dbVals[r], d.status) || "").trim(),
      String(_getCellSafe_(dbVals[r], d.note) || "").trim()
    );
  }
}

function KSv2_DEBUG_detectWrongPayCycleAllRooms() {
  var ss = SpreadsheetApp.getActive();
  var shPay = ss.getSheetByName("CORE_PAYMENTS");
  var shDB = ss.getSheetByName("DB");
  var tz = Session.getScriptTimeZone() || "Asia/Vientiane";
  var currentYM = Utilities.formatDate(new Date(), tz, "yyyy-MM");

  if (!shPay) throw new Error("ไม่พบชีท CORE_PAYMENTS");
  if (!shDB) throw new Error("ไม่พบชีท DB");

  // ===== READ CORE_PAYMENTS =====
  var payLastRow = shPay.getLastRow();
  var payLastCol = shPay.getLastColumn();
  if (payLastRow < 2) {
    Logger.log("CORE_PAYMENTS ไม่มีข้อมูล");
    return;
  }

  var payHead = shPay.getRange(1, 1, 1, payLastCol).getValues()[0].map(_norm_);
  var p = _mapPayCols_(payHead);
  var payVals = shPay.getRange(2, 1, payLastRow - 1, payLastCol).getValues();

  // ห้องที่มีค่าเช่า RENT ของงวดปัจจุบัน
  var currentRentRooms = new Map();

  for (var i = 0; i < payVals.length; i++) {
    var row = payVals[i];
    var unitId = String(row[p.unit_id] || "").trim().toUpperCase();
    var periodYM = _toYM_(row[p.period_ym], tz);
    var paidDate = _toDate_(row[p.paid_date]);
    var payType = (p.payment_type !== null) ? String(row[p.payment_type] || "").trim().toUpperCase() : "";
    var note = (p.note !== null) ? String(row[p.note] || "").trim() : "";

    if (!unitId) continue;
    if (payType !== "RENT") continue;
    if (!paidDate) continue;

    var paidYM = _toYM_(paidDate, tz);
    if (paidYM !== currentYM) continue;

    if (!currentRentRooms.has(unitId)) {
      currentRentRooms.set(unitId, []);
    }
    currentRentRooms.get(unitId).push({
      periodYM: periodYM,
      paidDate: paidDate,
      note: note
    });
  }

  // ===== READ DB =====
  var dbLastRow = shDB.getLastRow();
  var dbLastCol = shDB.getLastColumn();
  if (dbLastRow < 2) {
    Logger.log("DB ไม่มีข้อมูล");
    return;
  }

  var dbHead = shDB.getRange(1, 1, 1, dbLastCol).getValues()[0].map(_norm_);
  var d = _mapDBCols_(dbHead);
  var dbVals = shDB.getRange(2, 1, dbLastRow - 1, dbLastCol).getValues();

  Logger.log("=== ห้องที่ CORE_PAYMENTS เป็นงวดปัจจุบัน แต่ DB payCycle น่าจะผิด ===");

  var found = 0;

  for (var r = 0; r < dbVals.length; r++) {
    var rowDB = dbVals[r];
    var room = String(_getCellSafe_(rowDB, d.room) || "").trim().toUpperCase();
    if (!room) continue;

    if (!currentRentRooms.has(room)) continue;

    var payCycle = String(_getCellSafe_(rowDB, d.pay_cycle) || "").trim();
    var statusV = String(_getCellSafe_(rowDB, d.status) || "").trim();
    var paidAuto = _toDate_(_getCellSafe_(rowDB, d.paid_auto));
    var tenant = String(_getCellSafe_(rowDB, d.tenant) || "").trim();

    var isMonthly = _isMonthlyCycle_(payCycle);
    var isLongTerm = _deriveLongTermStatusFromPayCycle_(payCycle, "");

    if (!isMonthly) {
      var items = currentRentRooms.get(room);
      var paidDates = items.map(function(x) { return _fmtDateDiag_(x.paidDate, tz); }).join(", ");
      var notes = items.map(function(x) { return x.note || ""; }).join(" | ");

      Logger.log(
        "DB row=%s | room=%s | tenant=%s | DB payCycle=%s | DB status=%s | O=%s | CORE paid=%s | CORE note=%s | longTermDetected=%s",
        r + 2,
        room,
        tenant,
        payCycle,
        statusV,
        _fmtDateDiag_(paidAuto, tz),
        paidDates,
        notes,
        isLongTerm || ""
      );
      found++;
    }
  }

  if (found === 0) {
    Logger.log("ไม่พบห้องที่ payCycle น่าจะผิด");
  } else {
    Logger.log("รวมทั้งหมด %s ห้อง", found);
  }
}

function KSv2_FIX_autoCorrectWrongPayCycleToMonthly() {
  var ss = SpreadsheetApp.getActive();
  var shPay = ss.getSheetByName("CORE_PAYMENTS");
  var shDB = ss.getSheetByName("DB");
  var tz = Session.getScriptTimeZone() || "Asia/Vientiane";
  var currentYM = Utilities.formatDate(new Date(), tz, "yyyy-MM");

  if (!shPay) throw new Error("ไม่พบชีท CORE_PAYMENTS");
  if (!shDB) throw new Error("ไม่พบชีท DB");

  // ===== READ CORE_PAYMENTS =====
  var payLastRow = shPay.getLastRow();
  var payLastCol = shPay.getLastColumn();
  if (payLastRow < 2) throw new Error("CORE_PAYMENTS ไม่มีข้อมูล");

  var payHead = shPay.getRange(1, 1, 1, payLastCol).getValues()[0].map(_norm_);
  var p = _mapPayCols_(payHead);
  var payVals = shPay.getRange(2, 1, payLastRow - 1, payLastCol).getValues();

  // ห้องที่ควรเป็นรายเดือน
  var shouldBeMonthly = new Map();

  for (var i = 0; i < payVals.length; i++) {
    var row = payVals[i];
    var unitId = String(row[p.unit_id] || "").trim().toUpperCase();
    var periodYM = _toYM_(row[p.period_ym], tz);
    var paidDate = _toDate_(row[p.paid_date]);
    var payType = (p.payment_type !== null) ? String(row[p.payment_type] || "").trim().toUpperCase() : "";
    var note = (p.note !== null) ? String(row[p.note] || "").trim() : "";

    if (!unitId) continue;
    if (payType !== "RENT") continue;
    if (periodYM !== currentYM) continue;
    if (!paidDate) continue;

    if (!/งวดปัจจุบัน|จ่ายงวดนี้/i.test(note)) continue;

    shouldBeMonthly.set(unitId, {
      paidDate: paidDate,
      note: note
    });
  }

  // ===== READ DB =====
  var dbLastRow = shDB.getLastRow();
  var dbLastCol = shDB.getLastColumn();
  if (dbLastRow < 2) throw new Error("DB ไม่มีข้อมูล");

  var dbHead = shDB.getRange(1, 1, 1, dbLastCol).getValues()[0].map(_norm_);
  var d = _mapDBCols_(dbHead);
  if (d.pay_cycle === null) throw new Error('DB ต้องมีคอลัมน์ "การจ่ายค่าเช่า"');

  var dbRange = shDB.getRange(2, 1, dbLastRow - 1, dbLastCol);
  var dbVals = dbRange.getValues();

  var changed = 0;

  for (var r = 0; r < dbVals.length; r++) {
    var rowDB = dbVals[r];
    var room = String(_getCellSafe_(rowDB, d.room) || "").trim().toUpperCase();
    if (!room) continue;
    if (!shouldBeMonthly.has(room)) continue;

    var oldPayCycle = String(_getCellSafe_(rowDB, d.pay_cycle) || "").trim();
    var isMonthly = _isMonthlyCycle_(oldPayCycle);

    if (!isMonthly) {
      rowDB[d.pay_cycle] = "ทุก 1 เดือน";
      dbVals[r] = rowDB;
      changed++;

      Logger.log(
        "FIXED | room=%s | old=%s | new=%s",
        room,
        oldPayCycle,
        "ทุก 1 เดือน"
      );
    }
  }

  dbRange.setValues(dbVals);

  SpreadsheetApp.getActive().toast(
    "แก้ payCycle อัตโนมัติสำเร็จ ✅\nจำนวน: " + changed + " ห้อง",
    "KeepStock",
    8
  );

  Logger.log("รวมแก้ทั้งหมด %s ห้อง", changed);
}

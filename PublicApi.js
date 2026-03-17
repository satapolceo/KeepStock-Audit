/** PublicApi.gs — KeepStock Public API (CLEAN) */

function KSv2_Public_doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : "";

  // default: all
  if (action === "status") return KSv2_Public_getUnitStatusAPI_();
  return KSv2_Public_getAllAPI_();
}

/** ===== API: /exec?action=status ===== */
function KSv2_Public_getUnitStatusAPI_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName("DB");
  if (!sh) return KSv2_Public_json_({ error: "Sheet 'DB' not found" });

  // ✅ ใช้ header map แบบ KSv2 เพื่อไม่ผูกกับ index ตายตัว
  // ต้องมี Config/Utils/DbRules อยู่แล้วในโปรเจกต์บอส
  var U = (typeof KSv2 !== "undefined" && KSv2.Util) ? KSv2.Util : null;
  var CFG = (typeof KSv2 !== "undefined" && KSv2.CFG) ? KSv2.CFG : null;

  // fallback (ถ้า KSv2 ยังไม่โหลด) จะใช้ index แบบเดิม
  if (!U || !CFG) return KSv2_Public_getUnitStatusAPI_FallbackIndex_();

  var headerRow = U.findHeaderRow_(sh, [CFG.DB_HEADERS.ROOM, CFG.DB_HEADERS.STATUS]);
  var h = U.buildHeaderMap_(sh, headerRow, CFG.DB_HEADERS);

  var lastRow = sh.getLastRow();
  var lastCol = sh.getLastColumn();
  if (lastRow <= headerRow) return KSv2_Public_json_([]);

  var nRows = lastRow - headerRow;
  var values = sh.getRange(headerRow + 1, 1, nRows, lastCol).getDisplayValues();

  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var room = String(row[(h.ROOM > 0 ? h.ROOM : 1) - 1] || "").trim();
    if (!room) continue;

    var area = (h.AREA > 0) ? row[h.AREA - 1] : "";
    var tenant = (h.TENANT > 0) ? String(row[h.TENANT - 1] || "").trim() : "";
    var payCycle = (h.PAY_CYCLE > 0) ? String(row[h.PAY_CYCLE - 1] || "").trim() : "";
    var statusText = (h.STATUS > 0) ? String(row[h.STATUS - 1] || "").trim() : "";

    // price: ใช้ "ค่าเช่าเต็ม" ถ้ามี ไม่งั้น 0
    var price = 0;
    if (h.RENT_FULL > 0) {
      var p = String(row[h.RENT_FULL - 1] || "").replace(/,/g, "");
      price = Number(p) || 0;
    }

    var isAvailable = false;
    // ✅ สรุปว่างให้ยึดกติกา DbRules ถ้ามี
    if (typeof KSv2 !== "undefined" && KSv2.DbRules && typeof KSv2.DbRules.isVacant === "function") {
      isAvailable = KSv2.DbRules.isVacant(payCycle, tenant);
    } else {
      // fallback logic
      isAvailable = /ว่าง|ห้องว่าง/.test(tenant) || /ว่าง|ห้องว่าง/.test(payCycle) || /ว่าง|ห้องว่าง/.test(statusText);
    }

    var num = parseInt(String(room).replace(/[^\d]/g, ""), 10) || 0;

    out.push({
      id: room,
      name: room,
      price: price,
      area: area,
      status: isAvailable ? "AVAILABLE" : "OCCUPIED",
      number: num
    });
  }

  return KSv2_Public_json_(out);
}

/** fallback เดิม: ใช้ index ตายตัว (กันพังถ้า KSv2 ไม่อยู่) */
function KSv2_Public_getUnitStatusAPI_FallbackIndex_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("DB");
  if (!sh) return KSv2_Public_json_({ error: "Sheet 'DB' not found" });

  var data = sh.getDataRange().getValues();
  var units = [];

  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var id = row[0];
    if (!id) continue;

    var colC = String(row[2]).trim();
    var colG = String(row[6]).trim();
    var colV = String(row[21]).trim();

    var isAvailable = (colC === "ว่าง" || colG === "ห้องว่าง" || colV === "ว่าง");

    units.push({
      id: id,
      name: id,
      price: row[7] || 0,
      area: row[1] || 0,
      status: isAvailable ? "AVAILABLE" : "OCCUPIED",
      number: parseInt(String(id).replace(/[^\d]/g, ""), 10) || 0
    });
  }

  return KSv2_Public_json_(units);
}

/** ===== API: /exec?action=all ===== */
function KSv2_Public_getAllAPI_() {
  // ✅ คืนค่าที่นิ่งกว่า: status + plan1 snapshot (ถ้ามี)
  var payload = {
    generatedAtISO: new Date().toISOString(),
    units: null,
    plan1: null
  };

  // units
  try {
    // เรียก internal function ตรง ๆ เพื่อไม่ต้อง serialize 2 รอบ
    var textOut = KSv2_Public_getUnitStatusAPI_();
    payload.units = JSON.parse(textOut.getContent());
  } catch (err) {
    payload.units = { error: String(err) };
  }

  // plan1 snapshot (ถ้า KSv2.Plan1 มี)
  try {
    if (typeof KSv2 !== "undefined" && KSv2.Plan1 && typeof KSv2.Plan1.plan1_exportSnapshotJson === "function") {
      payload.plan1 = KSv2.Plan1.plan1_exportSnapshotJson();
    }
  } catch (err2) {
    payload.plan1 = { error: String(err2) };
  }

  return KSv2_Public_json_(payload);
}

/** JSON helper */
function KSv2_Public_json_(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

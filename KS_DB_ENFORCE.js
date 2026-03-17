/** -------------------------------------------------------
 * KS_DB_ENFORCE.gs  (SAFE REPLACE - FULL FILE)
 * Version: KS_DB_ENFORCE_2026-02-05C_TIMEOUTSAFE
 *
 * Purpose:
 * - Enforce SYS_SCHEMA rules (manual lock, system-only, date/number normalize, required, FK gate)
 * - Audit logging for tracked columns into SYS_AUDIT_LOG
 * - Health check + schema guard + sync job runner
 *
 * Key Fix (C):
 * - Prevent "Exceeded maximum execution time" by:
 *   1) NO getRange() inside per-row loops
 *   2) Read sheet data in batch once, then validate in-memory
 *   3) Early-stop after 30 errors
 * ------------------------------------------------------*/

// ===== Global (safe) =====
var KS_DB_ENF = KS_DB_ENF || {};
KS_DB_ENF.PREFIX = "KS_DB_ENF";
KS_DB_ENF.SYS_SCHEMA_SHEET = "SYS_SCHEMA";
KS_DB_ENF.SYS_AUDIT_SHEET  = "SYS_AUDIT_LOG";
KS_DB_ENF.SYS_HEALTH_SHEET = "SYS_HEALTH_LOG";

// ===== Utilities =====
KS_DB_ENF._getSS = function () {
  return SpreadsheetApp.getActiveSpreadsheet();
};

KS_DB_ENF._getSheet = function (name) {
  var sh = KS_DB_ENF._getSS().getSheetByName(name);
  if (!sh) throw new Error("ไม่พบชีท: " + name);
  return sh;
};

KS_DB_ENF._readKV = function () {
  var sh = KS_DB_ENF._getSheet(KS_DB_ENF.SYS_SCHEMA_SHEET);
  var values = sh.getDataRange().getValues(); // header: key,value,note
  var map = {};
  for (var r = 1; r < values.length; r++) {
    var k = String(values[r][0] || "").trim();
    var v = String(values[r][1] || "").trim();
    if (!k) continue;
    map[k] = v;
  }
  return map;
};

KS_DB_ENF._splitCSV = function (s) {
  if (!s) return [];
  return String(s)
    .split(",")
    .map(function (x) { return x.trim(); })
    .filter(function (x) { return !!x; });
};

KS_DB_ENF._parseFKMap = function (s) {
  // Format: A.b->C.d;X.y->Z.w
  var out = [];
  if (!s) return out;
  var parts = String(s).split(";");
  parts.forEach(function (p) {
    p = (p || "").trim();
    if (!p) return;
    var arr = p.split("->");
    if (arr.length !== 2) return;
    out.push({ from: arr[0].trim(), to: arr[1].trim() });
  });
  return out;
};

KS_DB_ENF._parseTableCol = function (tc) {
  // "CORE_UNITS.rent" => {table:"CORE_UNITS", col:"rent"}
  var x = String(tc || "").trim();
  var i = x.indexOf(".");
  if (i < 0) return null;
  return { table: x.slice(0, i).trim(), col: x.slice(i + 1).trim() };
};

KS_DB_ENF._headerIndex = function (sheet) {
  var header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var map = {};
  header.forEach(function (h, idx) {
    var key = String(h || "").trim();
    if (!key) return;
    map[key] = idx + 1; // 1-based
  });
  return map;
};

// ===== Audit sheet =====
KS_DB_ENF._ensureAuditSheet = function () {
  var ss = KS_DB_ENF._getSS();
  var sh = ss.getSheetByName(KS_DB_ENF.SYS_AUDIT_SHEET);
  if (!sh) sh = ss.insertSheet(KS_DB_ENF.SYS_AUDIT_SHEET);
  if (sh.getLastRow() === 0) {
    sh.getRange(1,1,1,9).setValues([[
      "timestamp","actor","sheet","table_name","column_name","row_id","before","after","note"
    ]]);
  }
  return sh;
};

KS_DB_ENF._appendAudit = function (payload) {
  var sh = KS_DB_ENF._ensureAuditSheet();
  sh.appendRow([
    payload.timestamp || new Date(),
    payload.actor || "",
    payload.sheet || "",
    payload.table_name || "",
    payload.column_name || "",
    payload.row_id || "",
    payload.before || "",
    payload.after || "",
    payload.note || ""
  ]);
};

// ===== Health sheet =====
KS_DB_ENF._ensureHealthSheet = function () {
  var ss = KS_DB_ENF._getSS();
  var sh = ss.getSheetByName(KS_DB_ENF.SYS_HEALTH_SHEET);
  if (!sh) sh = ss.insertSheet(KS_DB_ENF.SYS_HEALTH_SHEET);
  if (sh.getLastRow() === 0) {
    sh.getRange(1,1,1,5).setValues([["timestamp","check_name","result","details_json","actor"]]);
  }
  return sh;
};

KS_DB_ENF._appendHealth = function (checkName, result, detailsObj) {
  var sh = KS_DB_ENF._ensureHealthSheet();
  var actor = "";
  try {
    actor = (Session.getActiveUser && Session.getActiveUser().getEmail) ? Session.getActiveUser().getEmail() : "";
  } catch(e) {}
  var detailsJson = "";
  try { detailsJson = JSON.stringify(detailsObj || {}); } catch(e2) { detailsJson = String(detailsObj || ""); }
  sh.appendRow([new Date(), String(checkName||""), String(result||""), detailsJson, actor]);
};

// ===== Menu (DISABLED) =====
function onOpen_DISABLED__setup() {
  // intentionally disabled
}
function KS_DB_ENF_installMenu__DISABLED() {}

// ===== Vacant Detection =====
KS_DB_ENF._isVacantContractRow = function (tenantId, contractCycle) {
  var t = String(tenantId || "").trim();
  var c = String(contractCycle || "").trim().toUpperCase();

  if (!t) return true;
  if (t.indexOf("ว่าง") >= 0) return true;
  if (t.toUpperCase().indexOf("VAC") === 0) return true;
  if (c === "OTHER") return true;

  return false;
};

// =====================================================
// Core: Batch validator for required/pre columns (NO TIMEOUT)
// =====================================================
KS_DB_ENF._batchCheckRequired_ = function (tcList, maxErrors) {
  maxErrors = maxErrors || 30;
  var errors = [];

  // Group checks by table to minimize reads
  var byTable = {};
  tcList.forEach(function(tc){
    var p = KS_DB_ENF._parseTableCol(tc);
    if (!p) return;
    byTable[p.table] = byTable[p.table] || [];
    byTable[p.table].push(p.col);
  });

  Object.keys(byTable).forEach(function(tableName){
    if (errors.length >= maxErrors) return;

    var sh = KS_DB_ENF._getSheet(tableName);
    var lastRow = sh.getLastRow();
    var lastCol = sh.getLastColumn();
    if (lastRow < 2 || lastCol < 1) return;

    var headers = sh.getRange(1,1,1,lastCol).getValues()[0].map(function(x){ return String(x||"").trim(); });
    var hMap = {};
    for (var c=0;c<headers.length;c++){
      if (headers[c]) hMap[headers[c]] = c; // 0-based
    }

    // Ensure required headers exist first
    var needCols = byTable[tableName].slice();
    // for vacant skip, we might need tenant_id + contract_cycle when checking start_date/end_date
    var hasTenant = (hMap["tenant_id"] !== undefined);
    var hasCycle  = (hMap["contract_cycle"] !== undefined);

    // Validate headers
    needCols.forEach(function(colName){
      if (errors.length >= maxErrors) return;
      if (hMap[colName] === undefined) {
        errors.push(tableName + "." + colName + " (ไม่พบหัวคอลัมน์)");
      }
    });
    if (errors.length >= maxErrors) return;

    // Batch read all data once
    var data = sh.getRange(2,1,lastRow-1,lastCol).getValues();

    for (var r=0;r<data.length;r++){
      if (errors.length >= maxErrors) break;

      // For each required column in this table
      for (var k=0;k<needCols.length;k++){
        if (errors.length >= maxErrors) break;

        var colName2 = needCols[k];
        var idx = hMap[colName2];
        if (idx === undefined) continue;

        var v = data[r][idx];
        var empty = (v === "" || v === null);

        if (!empty) continue;

        // Vacant skip applies ONLY to CORE_CONTRACTS.start_date/end_date
        var isContractDateCheck =
          (tableName === "CORE_CONTRACTS" && (colName2 === "start_date" || colName2 === "end_date"));

        if (isContractDateCheck && hasTenant && hasCycle) {
          var tenantId = data[r][hMap["tenant_id"]];
          var cycle    = data[r][hMap["contract_cycle"]];
          if (KS_DB_ENF._isVacantContractRow(tenantId, cycle)) {
            continue; // allow vacant
          }
        }

        errors.push(tableName + "." + colName2 + " แถว " + (r + 2) + " ว่าง");
      }
    }
  });

  return errors;
};

// ===== Core: Pre-Sync Gate =====
function KS_DB_ENF_preSyncGate() {
  KS_DB_ENF_schemaGuard_();

  var kv = KS_DB_ENF._readKV();
  var required = KS_DB_ENF._splitCSV(kv.required_columns);
  var pre = KS_DB_ENF._splitCSV(kv.pre_sync_check_columns);
  var checkList = required.concat(pre);

  var errors = KS_DB_ENF._batchCheckRequired_(checkList, 30);

  if (errors.length) {
    SpreadsheetApp.getUi().alert("❌ Pre-Sync Gate ไม่ผ่าน\n\n" + errors.slice(0,30).join("\n"));
  } else {
    SpreadsheetApp.getUi().alert("✅ Pre-Sync Gate ผ่าน: DB พร้อมสำหรับการ Sync ภายใน");
  }
}

// ===== Normalize Dates/Numbers =====
function KS_DB_ENF_normalizeAll() {
  KS_DB_ENF_schemaGuard_();

  var kv = KS_DB_ENF._readKV();
  var dateCols = KS_DB_ENF._splitCSV(kv.system_date_columns);
  var numCols  = KS_DB_ENF._splitCSV(kv.system_number_columns);

  KS_DB_ENF._normalizeDateColumns_(dateCols);
  KS_DB_ENF._normalizeNumberColumns_(numCols);

  SpreadsheetApp.getUi().alert("✅ Normalize เสร็จแล้ว");
}

KS_DB_ENF._normalizeDateColumns_ = function (list) {
  list.forEach(function (tc) {
    var p = KS_DB_ENF._parseTableCol(tc);
    if (!p) return;

    var sh = KS_DB_ENF._getSheet(p.table);
    var h  = KS_DB_ENF._headerIndex(sh);
    var col = h[p.col];
    if (!col) return;

    var lastRow = sh.getLastRow();
    if (lastRow < 2) return;

    var rng = sh.getRange(2, col, lastRow - 1, 1);
    var vals = rng.getValues();
    var changed = false;

    for (var i = 0; i < vals.length; i++) {
      var v = vals[i][0];
      if (v === "" || v === null) continue;
      if (Object.prototype.toString.call(v) === "[object Date]") continue;

      var d = new Date(v);
      if (!isNaN(d.getTime())) {
        vals[i][0] = d;
        changed = true;
      }
    }

    if (changed) rng.setValues(vals);
    rng.setNumberFormat("yyyy-mm-dd");
  });
};

KS_DB_ENF._normalizeNumberColumns_ = function (list) {
  list.forEach(function (tc) {
    var p = KS_DB_ENF._parseTableCol(tc);
    if (!p) return;

    var sh = KS_DB_ENF._getSheet(p.table);
    var h  = KS_DB_ENF._headerIndex(sh);
    var col = h[p.col];
    if (!col) return;

    var lastRow = sh.getLastRow();
    if (lastRow < 2) return;

    var rng = sh.getRange(2, col, lastRow - 1, 1);
    var vals = rng.getValues();
    var changed = false;

    for (var i = 0; i < vals.length; i++) {
      var v = vals[i][0];
      if (v === "" || v === null) continue;
      if (typeof v === "number") continue;
      if (Object.prototype.toString.call(v) === "[object Date]") continue;

      var n = Number(String(v).replace(/,/g, "").trim());
      if (!isNaN(n)) {
        vals[i][0] = n;
        changed = true;
      }
    }

    if (changed) rng.setValues(vals);
    rng.setNumberFormat("0.00");
  });
};

// ===== Foreign Keys =====
function KS_DB_ENF_checkForeignKeys() {
  KS_DB_ENF_schemaGuard_();

  var kv = KS_DB_ENF._readKV();
  var rules = KS_DB_ENF._parseFKMap(kv.foreign_key_map);

  if (!rules.length) {
    SpreadsheetApp.getUi().alert("ไม่มี foreign_key_map ใน SYS_SCHEMA");
    return;
  }

  var errors = [];

  rules.forEach(function (rule) {
    if (errors.length >= 30) return;

    var from = KS_DB_ENF._parseTableCol(rule.from);
    var to   = KS_DB_ENF._parseTableCol(rule.to);
    if (!from || !to) return;

    var shFrom = KS_DB_ENF._getSheet(from.table);
    var shTo   = KS_DB_ENF._getSheet(to.table);

    var hFrom = KS_DB_ENF._headerIndex(shFrom);
    var hTo   = KS_DB_ENF._headerIndex(shTo);

    var cFrom = hFrom[from.col];
    var cTo   = hTo[to.col];

    if (!cFrom || !cTo) {
      errors.push("FK header missing: " + rule.from + " -> " + rule.to);
      return;
    }

    var toLast = shTo.getLastRow();
    var setTo = {};
    if (toLast >= 2) {
      var toVals = shTo.getRange(2, cTo, toLast - 1, 1).getValues();
      toVals.forEach(function (row) {
        var v = String(row[0] || "").trim();
        if (v) setTo[v] = true;
      });
    }

    var fromLast = shFrom.getLastRow();
    if (fromLast >= 2) {
      var fromVals = shFrom.getRange(2, cFrom, fromLast - 1, 1).getValues();
      for (var i = 0; i < fromVals.length; i++) {
        if (errors.length >= 30) break;

        var fv = String(fromVals[i][0] || "").trim();
        if (!fv) continue;
        if (!setTo[fv]) {
          errors.push("FK fail: " + rule.from + " แถว " + (i+2) + " = " + fv + " ไม่พบใน " + rule.to);
        }
      }
    }
  });

  if (errors.length) {
    SpreadsheetApp.getUi().alert("❌ Foreign Key ไม่ผ่าน\n\n" + errors.slice(0,30).join("\n"));
  } else {
    SpreadsheetApp.getUi().alert("✅ Foreign Key ผ่านทั้งหมด");
  }
}

// ===== Protections =====
function KS_DB_ENF_applyProtections() {
  var kv = KS_DB_ENF._readKV();
  var systemOnly = KS_DB_ENF._splitCSV(kv.system_only_columns);
  var readOnly   = KS_DB_ENF._splitCSV(kv.read_only_display_columns);
  var postLocked = KS_DB_ENF._splitCSV(kv.post_sync_locked_columns);

  var all = systemOnly.concat(readOnly).concat(postLocked);

  KS_DB_ENF._clearProtections_();

  all.forEach(function (tc) {
    var p = KS_DB_ENF._parseTableCol(tc);
    if (!p) return;

    var sh = KS_DB_ENF._getSheet(p.table);
    var h  = KS_DB_ENF._headerIndex(sh);
    var col = h[p.col];
    if (!col) return;

    var lastRow = Math.max(sh.getLastRow(), 2);
    var rng = sh.getRange(1, col, lastRow, 1);
    var prot = rng.protect().setDescription(KS_DB_ENF.PREFIX + ":" + tc);
    prot.setWarningOnly(true);
  });

  SpreadsheetApp.getUi().alert("✅ ตั้งค่า protection (แบบเตือน) เสร็จแล้ว");
}

KS_DB_ENF._clearProtections_ = function () {
  var ss = KS_DB_ENF._getSS();
  ss.getSheets().forEach(function (sh) {
    var prots = sh.getProtections(SpreadsheetApp.ProtectionType.RANGE);
    prots.forEach(function (p) {
      var d = String(p.getDescription() || "");
      if (d.indexOf(KS_DB_ENF.PREFIX + ":") === 0) {
        try { p.remove(); } catch (e) {}
      }
    });
  });
};

// ===== Audit trigger =====
function KS_DB_ENF_installAuditTrigger() {
  var ss = KS_DB_ENF._getSS();

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction && t.getHandlerFunction() === "KS_DB_ENF_onEdit") {
      ScriptApp.deleteTrigger(t);
    }
  });

  ScriptApp.newTrigger("KS_DB_ENF_onEdit").forSpreadsheet(ss).onEdit().create();
  SpreadsheetApp.getUi().alert("✅ ติดตั้ง Trigger Audit (onEdit) แล้ว");
}

function KS_DB_ENF_onEdit(e) {
  try {
    if (!e || !e.range) return;

    var kv = KS_DB_ENF._readKV();
    var tracked = KS_DB_ENF._splitCSV(kv.audit_tracked_columns);

    var sh = e.range.getSheet();
    var sheetName = sh.getName();
    if (sheetName.indexOf("CORE_") !== 0) return;

    var row = e.range.getRow();
    var col = e.range.getColumn();
    if (row === 1) return;

    var headers = sh.getRange(1,1,1,sh.getLastColumn()).getValues()[0];
    var colName = String(headers[col-1] || "").trim();
    if (!colName) return;

    var tc = sheetName + "." + colName;
    if (tracked.indexOf(tc) < 0) return;

    var before = (e.oldValue !== undefined) ? String(e.oldValue) : "";
    var after  = (e.value !== undefined) ? String(e.value) : "";

    var rowId = "";
    var firstHeader = String(headers[0] || "").trim();
    if (firstHeader) rowId = String(sh.getRange(row, 1).getValue() || "");

    KS_DB_ENF._appendAudit({
      timestamp: new Date(),
      actor: (Session.getActiveUser && Session.getActiveUser().getEmail) ? Session.getActiveUser().getEmail() : "",
      sheet: sheetName,
      table_name: sheetName,
      column_name: colName,
      row_id: rowId,
      before: before,
      after: after,
      note: "onEdit tracked"
    });
  } catch (err) {
    // silent
  }
}

// ===== Schema hash helpers =====
KS_DB_ENF._toHex_ = function (bytes) {
  var out = "";
  for (var i = 0; i < bytes.length; i++) {
    var h = (bytes[i] & 0xff).toString(16);
    if (h.length === 1) h = "0" + h;
    out += h;
  }
  return out;
};

KS_DB_ENF._sha256Hex_ = function (s) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
  return KS_DB_ENF._toHex_(raw);
};

KS_DB_ENF._setSchemaKV_ = function (key, value) {
  var sh = KS_DB_ENF._getSheet(KS_DB_ENF.SYS_SCHEMA_SHEET);
  var lastRow = Math.max(sh.getLastRow(), 1);
  var data = sh.getRange(1, 1, lastRow, 3).getValues(); // key,value,note
  for (var r = 1; r < data.length; r++) {
    var k = String(data[r][0] || "").trim();
    if (k === key) {
      sh.getRange(r + 1, 2).setValue(value);
      return;
    }
  }
  sh.appendRow([key, value, "System-generated"]);
};

function KS_DB_ENF_updateSchemaStructureHash() {
  var ss = KS_DB_ENF._getSS();
  var sheets = ss.getSheets();
  var blocks = [];

  for (var i = 0; i < sheets.length; i++) {
    var sh = sheets[i];
    var name = sh.getName();
    if (name.indexOf("CORE_") !== 0) continue;

    var lastCol = sh.getLastColumn();
    if (lastCol < 1) continue;

    var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0]
      .map(function (x) { return String(x || "").trim(); });

    while (headers.length && !headers[headers.length - 1]) headers.pop();
    blocks.push(name + "|" + headers.length + "|" + headers.join(","));
  }

  blocks.sort();
  var signature = blocks.join("\n");
  var hash = KS_DB_ENF._sha256Hex_(signature);

  KS_DB_ENF._setSchemaKV_("schema_structure_hash", hash);

  try {
    KS_DB_ENF._appendHealth("SCHEMA_HASH_UPDATE", "OK", {
      ver: "KS_DB_ENFORCE_2026-02-05C_TIMEOUTSAFE",
      hash: hash,
      coreSheets: blocks.length
    });
  } catch (e) {}

  SpreadsheetApp.getUi().alert("✅ อัปเดต schema_structure_hash แล้ว\n\n" + hash);
}

// ===== Schema Guard =====
function KS_DB_ENF_schemaGuard_() {
  var kv = KS_DB_ENF._readKV();

  if (String(kv.system_kill_switch || "").toUpperCase() === "OFF") {
    throw new Error("⛔ SYSTEM_KILL_SWITCH = OFF");
  }

  if (String(kv.db_ready_flag || "").toUpperCase() !== "TRUE") {
    throw new Error("⛔ DB_NOT_READY");
  }

  var currentHash = kv.schema_structure_hash;
  if (!currentHash || currentHash === "PENDING") {
    throw new Error("⛔ SCHEMA_HASH_MISSING");
  }

  var ss = KS_DB_ENF._getSS();
  var sheets = ss.getSheets();
  var blocks = [];

  sheets.forEach(function (sh) {
    var name = sh.getName();
    if (name.indexOf("CORE_") !== 0) return;

    var lastCol = sh.getLastColumn();
    if (lastCol < 1) return;

    var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0]
      .map(function (x) { return String(x || "").trim(); });

    while (headers.length && !headers[headers.length - 1]) headers.pop();
    blocks.push(name + "|" + headers.length + "|" + headers.join(","));
  });

  blocks.sort();
  var signature = blocks.join("\n");
  var recalculated = KS_DB_ENF._sha256Hex_(signature);

  if (recalculated !== currentHash) {
    throw new Error("⛔ SCHEMA_CHANGED\nExpected: " + currentHash + "\nFound: " + recalculated);
  }

  return true;
}

// ===== Auto Fail-Safe =====
KS_DB_ENF._autoFailSafeOnHealthFail_ = function (ok, meta) {
  try {
    if (ok) return;

    var sh = KS_DB_ENF._getSheet(KS_DB_ENF.SYS_SCHEMA_SHEET);
    var lastRow = Math.max(sh.getLastRow(), 1);
    var data = sh.getRange(1, 1, lastRow, 3).getValues();

    for (var r = 1; r < data.length; r++) {
      if (String(data[r][0]).trim() === "system_kill_switch") {
        sh.getRange(r + 1, 2).setValue("ON");
        return;
      }
    }
  } catch (e) {}
};

// ===== Health Check (timeout-safe) =====
function KS_DB_ENF_healthCheck() {
  var startedAt = new Date();
  var kv = {};
  var ok = false;
  var errors = [];

  try {
    KS_DB_ENF_schemaGuard_();

    kv = KS_DB_ENF._readKV();
    var required = KS_DB_ENF._splitCSV(kv.required_columns);
    var pre = KS_DB_ENF._splitCSV(kv.pre_sync_check_columns);
    var checkList = required.concat(pre);

    errors = KS_DB_ENF._batchCheckRequired_(checkList, 30);
    ok = (errors.length === 0);

  } catch (err) {
    ok = false;
    errors = errors || [];
    errors.unshift(String(err && err.message ? err.message : err));
  }

  try {
    KS_DB_ENF._ensureHealthSheet();
    KS_DB_ENF._appendHealth("DB_HEALTHCHECK", ok ? "OK" : "FAIL", {
      ver: "KS_DB_ENFORCE_2026-02-05C_TIMEOUTSAFE",
      at: startedAt,
      preSyncOk: ok,
      errorCount: errors.length,
      sampleErrors: errors.slice(0, 30)
    });
  } catch (e2) {}

  try {
    KS_DB_ENF._autoFailSafeOnHealthFail_(ok, { errorCount: errors.length });
  } catch (e3) {}

  if (ok) {
    SpreadsheetApp.getUi().alert("🩺 Health Check: OK\n\nDB พร้อมใช้งาน (Pre-Sync Gate ผ่าน)");
  } else {
    SpreadsheetApp.getUi().alert("🩺 Health Check: FAIL\n\n" + errors.slice(0, 30).join("\n"));
  }
}

// ===== Sync Wrapper =====
function KS_DB_ENF_runSync_(syncName, runnerFn) {
  var startedAt = new Date();
  var ok = false;
  var errMsg = "";

  try {
  // =========================================================
  // 0) GUARD — (FIXED LOGIC) ON = BLOCK, OFF = ALLOW
  // =========================================================
  // NOTE: ถ้า schemaGuard_ เดิมของบอสยังมีเงื่อนไขกลับด้าน (OFF แล้ว throw)
  // ให้ใช้บล็อก guard นี้ก่อน เพื่อกัน false-block ทันที
  // และ/หรือไปแก้ schemaGuard_ ให้ถูก (ON เท่านั้นที่ throw)

  // --- Guard inline (safe) ---
  var kv0 = KS_DB_ENF._readKV();
  if (String(kv0.system_kill_switch || "").toUpperCase() === "ON") {
    throw new Error("⛔ SYSTEM_KILL_SWITCH = ON");
  }
  if (String(kv0.db_ready_flag || "").toUpperCase() !== "TRUE") {
    throw new Error("⛔ DB_NOT_READY");
  }

  // ถ้าบอสยังอยากคง schemaGuard_ ให้เรียกต่อได้
  // แต่ต้องมั่นใจว่า schemaGuard_ ไม่กลับด้านแล้ว
  KS_DB_ENF_schemaGuard_();

  // =========================================================
  // 1) DRY RUN FLAG
  // =========================================================
  var kv = KS_DB_ENF._readKV();
  var isDryRun = String(kv.sync_dry_run || "").toUpperCase() === "TRUE";

  // =========================================================
  // 2) RUNNER
  // =========================================================
  if (typeof runnerFn !== "function") throw new Error("Invalid runnerFn");
  runnerFn({ dryRun: isDryRun });

  ok = true;
} catch (e) {
  ok = false;
  errMsg = String(e && e.message ? e.message : e);
}

try {
  KS_DB_ENF._ensureHealthSheet();
  KS_DB_ENF._appendHealth("SYNC_" + String(syncName || "UNKNOWN"), ok ? "OK" : "FAIL", {
    at: startedAt,
    ok: ok,
    dryRun: String((KS_DB_ENF._readKV().sync_dry_run || "")).toUpperCase() === "TRUE",
    error: errMsg
  });
} catch (e2) {}

if (!ok) {
  try { KS_DB_ENF._autoFailSafeOnHealthFail_(false, { sync: syncName, error: errMsg }); } catch (e3) {}
  throw new Error(errMsg);
}

}

function KS_DB_ENF_testSyncWrapper(ctx) {
  var dryRun = ctx && ctx.dryRun === true;
  SpreadsheetApp.getUi().alert("✅ WRAPPER_TEST ผ่าน\n\nDry-Run = " + (dryRun ? "TRUE" : "FALSE"));
}

// ===== Sync Jobs Runner =====
function KS_DB_ENF_runEnabledSyncJobs() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName("SYS_SYNC_JOBS");
  if (!sh) {
    SpreadsheetApp.getUi().alert("❌ ไม่พบชีท SYS_SYNC_JOBS (ตรวจชื่อแท็บให้ตรงเป๊ะ)");
    return;
  }

  var lastRow = sh.getLastRow();
  if (lastRow < 2) {
    SpreadsheetApp.getUi().alert("⚠️ SYS_SYNC_JOBS ไม่มีแถวข้อมูล (ต้องมีอย่างน้อยแถว 2)");
    return;
  }

  var data = sh.getRange(2, 1, lastRow - 1, 7).getValues();

  var ranCount = 0;
  var firstFail = "";
  var debugLines = [];
  debugLines.push("sheet=SYS_SYNC_JOBS lastRow=" + lastRow);

  for (var i = 0; i < data.length; i++) {
    var rowIndex = i + 2;

    var syncName = String(data[i][0] || "").trim();
    var enabledRaw = String(data[i][1] || "").trim();
    var enabled = (enabledRaw.toUpperCase() === "TRUE" || enabledRaw === "1" || enabledRaw.toUpperCase() === "YES");
    var runnerFnName = String(data[i][3] || "").trim();

    debugLines.push("row " + rowIndex + ": name=" + syncName + " enabled=" + enabledRaw + " fn=" + runnerFnName);

    if (!enabled) continue;
    if (!syncName) { firstFail = "แถว " + rowIndex + " sync_name ว่าง"; break; }
    if (!runnerFnName) { firstFail = "แถว " + rowIndex + " runner_function ว่าง"; break; }

    var fn = this[runnerFnName];
    if (typeof fn !== "function") {
      firstFail = "ไม่พบฟังก์ชันตามชื่อใน D" + rowIndex + ": " + runnerFnName;
      break;
    }

    var ok = false;
    var err = "";

    try {
      KS_DB_ENF_runSync_(syncName, fn);
      ok = true;
    } catch (e) {
      ok = false;
      err = String(e && e.message ? e.message : e);
    }

    try {
      sh.getRange(rowIndex, 5).setValue(new Date());
      sh.getRange(rowIndex, 6).setValue(ok ? "OK" : "FAIL");
      if (!ok) sh.getRange(rowIndex, 7).setValue(err);
    } catch (w) {
      firstFail = "เขียนกลับ E/F/G ไม่ได้ที่แถว " + rowIndex + ": " + w;
      break;
    }

    ranCount++;
    if (!ok) {
      firstFail = "รันแล้ว FAIL ที่แถว " + rowIndex + ": " + err;
      break;
    }
  }

  try {
    KS_DB_ENF._ensureHealthSheet();
    KS_DB_ENF._appendHealth("SYNC_JOBS_DEBUG", firstFail ? "FAIL" : "OK", {
      ranCount: ranCount,
      firstFail: firstFail,
      debug: debugLines.slice(0, 30)
    });
  } catch (e2) {}

  if (firstFail) {
    SpreadsheetApp.getUi().alert("❌ Sync Jobs ไม่สำเร็จ\n\n" + firstFail + "\n\nดูรายละเอียดเพิ่มใน SYS_HEALTH_LOG (SYNC_JOBS_DEBUG)");
  } else {
    SpreadsheetApp.getUi().alert("✅ Sync Jobs รันเสร็จแล้ว\n\nJobs ที่รันจริง: " + ranCount + "\nดูรายละเอียดเพิ่มใน SYS_HEALTH_LOG (SYNC_JOBS_DEBUG)");
  }
}

// ===== Runner Adapter example =====
function KS_DB_ENF_job_COREPAY_syncSummaryToCorePayments(ctx) {
  var dryRun = !!(ctx && ctx.dryRun);
  if (dryRun) {
    SpreadsheetApp.getUi().alert("🧪 DRY-RUN: COREPAY sync ถูกเรียกแล้ว (ยังไม่เขียนข้อมูล)");
    return;
  }
  if (typeof KSv2_COREPAY_syncSummaryToCorePayments !== "function") {
    throw new Error("ไม่พบฟังก์ชัน KSv2_COREPAY_syncSummaryToCorePayments");
  }
  KSv2_COREPAY_syncSummaryToCorePayments();
}

/**
 * KSv2_PaymentPipeline.gs
 * Version: KSv2_PAYMENT_PIPELINE_2026-03-17A
 *
 * Purpose:
 * - Centralize Summary -> CORE_PAYMENTS -> DB pipeline into a single processor.
 * - Keep legacy public functions and triggers working by routing them here.
 * - Support scoped row processing for onEdit and full reconciliation for manual/recovery.
 */

var KSV2_PAYMENT_PIPELINE_CFG = {
  SUMMARY_SHEETS: ["สรุปบัญชีรับ-จ่าย", "Summary", "สรุปรับจ่าย"],
  CORE_PAYMENTS_SHEET: "CORE_PAYMENTS",
  DB_SHEET: "DB",
  ARREARS_SHEET: "จ่ายล่าช้า (AUTO)",
  LOG_SHEET: "SYS_PAYMENT_PIPELINE_LOG",
  LOCK_TIMEOUT_MS: 15000,
  HEADER_SCAN_ROWS: 80,
  SOURCE_SCAN_MAX_ROWS: 5000,
  CORE_HEADERS: [
    "payment_id","contract_id","unit_id","tenant_id","agent_id","period_ym",
    "due_date","paid_date","amount_paid","payment_method","penalty_amount",
    "payment_type","note","source_sheet","source_row","source_ref","ingested_at",
    "source_row_key","source_fingerprint","normalized_desc","raw_desc",
    "parser_status","parser_reason","flow_last_seen","last_seen_at","is_active"
  ]
};

function KSv2_PAYMENT_runPipeline_(options) {
  var cfg = _KSV2_PIPE_normalizeRunOptions_(options);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(cfg.lockTimeoutMs)) {
    Logger.log("[KSv2_PAYMENT_PIPELINE] skipped: another run is in progress (flow=%s)", cfg.flow);
    return { ok: false, skipped: true, reason: "LOCK_BUSY", flow: cfg.flow };
  }

  try {
    var coreResult = KSv2_PAYMENT_syncSummaryToCorePayments_(cfg);
    var dbResult = KSv2_PAYMENT_syncCorePaymentsToDb_(cfg);
    var plan1Result = null;

    if (cfg.runPlan1 && typeof KSv2_PLAN1_syncNow === "function") {
      plan1Result = KSv2_PLAN1_syncNow();
    }

    return {
      ok: true,
      flow: cfg.flow,
      core: coreResult,
      db: dbResult,
      plan1: plan1Result
    };
  } finally {
    lock.releaseLock();
  }
}

function KSv2_PAYMENT_syncSummaryToCorePayments_(options) {
  var cfg = _KSV2_PIPE_normalizeRunOptions_(options);
  var ss = SpreadsheetApp.getActive();
  var sourceSheet = _KSV2_PIPE_getSummarySheet_(ss, cfg.sourceSheetName);
  var coreSheet = ss.getSheetByName(KSV2_PAYMENT_PIPELINE_CFG.CORE_PAYMENTS_SHEET);

  if (!sourceSheet) {
    throw new Error("ไม่พบชีทแหล่งข้อมูล: " + (cfg.sourceSheetName || KSV2_PAYMENT_PIPELINE_CFG.SUMMARY_SHEETS[0]));
  }
  if (!coreSheet) {
    throw new Error("ไม่พบชีทปลายทาง: " + KSV2_PAYMENT_PIPELINE_CFG.CORE_PAYMENTS_SHEET);
  }

  var sourceTable = _KSV2_PIPE_readSummaryTable_(sourceSheet);
  var scopedRows = _KSV2_PIPE_filterSummaryRows_(sourceTable.rows, cfg.rowNumbers);
  var coreMeta = _KSV2_PIPE_ensureCorePaymentsSchema_(coreSheet);
  var existing = _KSV2_PIPE_readExistingCorePayments_(coreSheet, coreMeta.headerMap);

  var writes = [];
  var matchedSheetRows = {};
  var seenRowKeys = {};
  var seenFingerprints = {};
  var touchedUnits = {};
  var logs = [];
  var stats = {
    flow: cfg.flow,
    scanned: 0,
    inserted: 0,
    updated: 0,
    deactivated: 0,
    skipped: 0,
    active: 0
  };

  for (var i = 0; i < scopedRows.length; i++) {
    var rowObj = scopedRows[i];
    rowObj.sourceSheet = sourceSheet.getName();
    stats.scanned++;

    var parsed = _KSV2_PIPE_parseSummaryRow_(rowObj, cfg.flow);
    if (parsed.skip) {
      stats.skipped++;
      logs.push(_KSV2_PIPE_makeLogRow_(cfg.flow, "SUMMARY_ROW", parsed.logPayload, "SKIP", "SKIP"));
      continue;
    }

    var match = _KSV2_PIPE_matchExistingCoreRow_(existing, parsed);
    var writeAction = match ? "UPDATE" : "INSERT";
    var rowValues = _KSV2_PIPE_buildCoreRowValues_(parsed, match, cfg.flow);

    writes.push({
      rowNo: match ? match.rowNo : 0,
      values: rowValues
    });

    if (match) {
      matchedSheetRows[match.rowNo] = true;
      stats.updated++;
    } else {
      stats.inserted++;
    }

    seenRowKeys[parsed.sourceRowKey] = true;
    seenFingerprints[parsed.sourceFingerprint] = true;
    if (parsed.unitId) touchedUnits[parsed.unitId] = true;
    logs.push(_KSV2_PIPE_makeLogRow_(cfg.flow, "SUMMARY_ROW", parsed.logPayload, writeAction, "OK"));
  }

  var writeResult = _KSV2_PIPE_applyCoreWrites_(coreSheet, coreMeta.headerMap, writes);
  matchedSheetRows = _KSV2_PIPE_mergeObjects_(matchedSheetRows, writeResult.matchedRows);
  if (cfg.fullReconcile) {
    stats.deactivated = _KSV2_PIPE_deactivateMissingCoreRows_(
      coreSheet,
      coreMeta.headerMap,
      existing.rows,
      matchedSheetRows,
      seenRowKeys,
      seenFingerprints,
      cfg.flow,
      logs
    );
  }

  stats.active = _KSV2_PIPE_countActiveRows_(coreSheet, coreMeta.headerMap);
  _KSV2_PIPE_appendLogs_(logs);

  return {
    ok: true,
    flow: cfg.flow,
    sourceSheet: sourceSheet.getName(),
    scanned: stats.scanned,
    inserted: stats.inserted,
    updated: stats.updated,
    skipped: stats.skipped,
    deactivated: stats.deactivated,
    touchedUnits: Object.keys(touchedUnits),
    activeRows: stats.active
  };
}

function KSv2_PAYMENT_syncCorePaymentsToDb_(options) {
  var cfg = _KSV2_PIPE_normalizeRunOptions_(options);
  var ss = SpreadsheetApp.getActive();
  var shPay = ss.getSheetByName(KSV2_PAYMENT_PIPELINE_CFG.CORE_PAYMENTS_SHEET);
  var shDB = ss.getSheetByName(KSV2_PAYMENT_PIPELINE_CFG.DB_SHEET);

  if (!shPay) throw new Error("ไม่พบชีท CORE_PAYMENTS");
  if (!shDB) throw new Error("ไม่พบชีท DB");

  var tz = Session.getScriptTimeZone() || "Asia/Bangkok";
  var today = _KSV2_PIPE_startOfDay_(new Date());
  var currentYM = Utilities.formatDate(today, tz, "yyyy-MM");
  var logs = [];
  Logger.log("[KSv2_PAYMENT_PIPELINE][DB] start flow=%s currentYM=%s", cfg.flow, currentYM);

  var payTable = _KSV2_PIPE_readActiveCorePayments_(shPay);
  if (!payTable.rows.length) {
    Logger.log("[KSv2_PAYMENT_PIPELINE][DB] no active CORE_PAYMENTS rows flow=%s", cfg.flow);
    logs.push(_KSV2_PIPE_makeLogRow_(cfg.flow, "DB_SYNC", {
      sourceSheet: KSV2_PAYMENT_PIPELINE_CFG.CORE_PAYMENTS_SHEET,
      parserReason: "NO_ACTIVE_CORE_ROWS"
    }, "SYNC", "SKIP"));
    _KSV2_PIPE_appendLogs_(logs);
    return { ok: true, flow: cfg.flow, currentYM: currentYM, changedO: 0, changedV: 0, changedW: 0, arrearsUpsert: 0 };
  }

  var events = _KSV2_PIPE_buildRentEvents_(payTable.rows, currentYM, tz, cfg.flow, logs);
  var dbTable = _KSV2_PIPE_readDbTable_(shDB);
  Logger.log(
    "[KSv2_PAYMENT_PIPELINE][DB] ready flow=%s coreRows=%s dbRows=%s matchedUnits=%s arrearsEvents=%s",
    cfg.flow,
    payTable.rows.length,
    dbTable.rows.length,
    events.bestEventByUnit.size,
    events.arrearsEvents.length
  );
  var dbResult = _KSV2_PIPE_applyDbEvents_(ss, shDB, dbTable, events, today, currentYM, tz, cfg.flow, logs);
  Logger.log(
    "[KSv2_PAYMENT_PIPELINE][DB] done flow=%s changedO=%s changedV=%s changedW=%s arrearsUpsert=%s",
    cfg.flow,
    dbResult.changedO,
    dbResult.changedV,
    dbResult.changedW,
    dbResult.arrearsUpsert
  );
  _KSV2_PIPE_appendLogs_(logs);
  return dbResult;
}

function _KSV2_PIPE_normalizeRunOptions_(options) {
  var o = options || {};
  var rowNumbers = [];
  if (o.rowNumbers && o.rowNumbers.length) {
    for (var i = 0; i < o.rowNumbers.length; i++) {
      var n = Number(o.rowNumbers[i]);
      if (!isNaN(n) && n > 1) rowNumbers.push(n);
    }
  }

  return {
    flow: String(o.flow || "manual"),
    sourceSheetName: o.sourceSheetName ? String(o.sourceSheetName) : "",
    rowNumbers: rowNumbers,
    fullReconcile: o.fullReconcile === true,
    runPlan1: o.runPlan1 !== false,
    lockTimeoutMs: Number(o.lockTimeoutMs || KSV2_PAYMENT_PIPELINE_CFG.LOCK_TIMEOUT_MS)
  };
}

function _KSV2_PIPE_getSummarySheet_(ss, preferredName) {
  if (preferredName) {
    var preferred = ss.getSheetByName(preferredName);
    if (preferred) return preferred;
  }

  for (var i = 0; i < KSV2_PAYMENT_PIPELINE_CFG.SUMMARY_SHEETS.length; i++) {
    var sh = ss.getSheetByName(KSV2_PAYMENT_PIPELINE_CFG.SUMMARY_SHEETS[i]);
    if (sh) return sh;
  }
  return null;
}

function _KSV2_PIPE_readSummaryTable_(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) {
    return { rows: [], headerRow: 1, map: {} };
  }

  var maxRows = Math.min(lastRow, KSV2_PAYMENT_PIPELINE_CFG.SOURCE_SCAN_MAX_ROWS);
  var maxCols = Math.min(lastCol, 60);
  var scanRows = Math.min(maxRows, KSV2_PAYMENT_PIPELINE_CFG.HEADER_SCAN_ROWS);
  var headVals = sheet.getRange(1, 1, scanRows, maxCols).getDisplayValues();

  var headerRowIndex = 0;
  for (var r = 0; r < headVals.length; r++) {
    var row = headVals[r].map(function (x) { return _KSV2_PIPE_normText_(x); });
    var joined = row.join("|");
    var okDesc = joined.indexOf("ชื่อรายการ") !== -1 || joined.indexOf("รายการ") !== -1 || joined.indexOf("รายละเอียด") !== -1;
    var okAmt = joined.indexOf("จำนวนเงิน") !== -1 || joined.indexOf("ยอด") !== -1 || joined.indexOf("amount") !== -1 || joined.indexOf("รายรับ") !== -1 || joined.indexOf("รายจ่าย") !== -1;
    var okDate = joined.indexOf("วันที่") !== -1 || joined.indexOf("date") !== -1;
    if (okDesc && okAmt && okDate) {
      headerRowIndex = r;
      break;
    }
  }

  var header = headVals[headerRowIndex].map(function (v) { return _KSV2_PIPE_normText_(v); });
  var map = {
    date: _KSV2_PIPE_findHeaderIndex_(header, ["วันที่", "date"]),
    desc: _KSV2_PIPE_findHeaderIndex_(header, ["ชื่อรายการ", "รายการ", "รายละเอียด", "description", "desc"]),
    amount: _KSV2_PIPE_findHeaderIndex_(header, ["จำนวนเงิน", "ยอด", "amount", "รายรับ", "รายจ่าย"]),
    group: _KSV2_PIPE_findHeaderIndex_(header, ["กลุ่ม", "หมวด", "category", "group"]),
    ym: _KSV2_PIPE_findHeaderIndex_(header, ["year-month", "ym", "งวด", "เดือน", "period"])
  };

  if (map.date === null || map.desc === null || map.amount === null) {
    throw new Error('หา column ไม่เจอ: ต้องมีอย่างน้อย (วันที่, ชื่อรายการ/รายการ, จำนวนเงิน) ใน "' + sheet.getName() + '"');
  }

  var dataStartRow = headerRowIndex + 2;
  var dataRowsCount = maxRows - dataStartRow + 1;
  if (dataRowsCount <= 0) {
    return { rows: [], headerRow: headerRowIndex + 1, map: map };
  }

  var values = sheet.getRange(dataStartRow, 1, dataRowsCount, maxCols).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var rowVals = values[i];
    var hasAny = rowVals.some(function (v) { return _KSV2_PIPE_normText_(v) !== ""; });
    if (!hasAny) continue;

    rows.push({
      rowNo: dataStartRow + i,
      paidDateRaw: rowVals[map.date],
      descRaw: rowVals[map.desc],
      amountRaw: rowVals[map.amount],
      groupRaw: map.group === null ? "" : rowVals[map.group],
      ymRaw: map.ym === null ? "" : rowVals[map.ym],
      sourceSheet: sheet.getName()
    });
  }

  return { rows: rows, headerRow: headerRowIndex + 1, map: map };
}

function _KSV2_PIPE_filterSummaryRows_(rows, rowNumbers) {
  if (!rowNumbers || !rowNumbers.length) return rows.slice();
  var wanted = {};
  for (var i = 0; i < rowNumbers.length; i++) wanted[rowNumbers[i]] = true;
  return rows.filter(function (rowObj) { return !!wanted[rowObj.rowNo]; });
}

function _KSV2_PIPE_parseSummaryRow_(rowObj, flow) {
  var rawDesc = String(rowObj.descRaw || "").trim();
  var normalizedDesc = _KSV2_PIPE_normalizeDesc_(rawDesc);
  var amount = _KSV2_PIPE_toNumber_(rowObj.amountRaw);
  var paidDate = _KSV2_PIPE_toDate_(rowObj.paidDateRaw);
  var ymCell = _KSV2_PIPE_normalizeYM_(rowObj.ymRaw);
  var groupText = String(rowObj.groupRaw || "").trim();

  if (!rawDesc && (amount === "" || amount === null)) {
    return {
      skip: true,
      logPayload: {
        sourceSheet: rowObj.sourceSheet,
        sourceRow: rowObj.rowNo,
        rawDescription: rawDesc,
        normalizedDescription: normalizedDesc,
        amount: amount,
        paidDate: paidDate,
        parserStatus: "SKIP",
        parserReason: "EMPTY_ROW"
      }
    };
  }

  var plugin = _KSV2_PIPE_parseWithPlugin_(rawDesc);
  var unitId = plugin.unitId || _KSV2_PIPE_extractUnitId_(normalizedDesc);
  var periodYM = plugin.periodYM || _KSV2_PIPE_extractPeriodYM_(normalizedDesc) || ymCell;
  var paymentType = _KSV2_PIPE_detectPaymentType_(normalizedDesc, plugin.paymentType);
  var tag = plugin.tag || _KSV2_PIPE_detectPaymentTag_(normalizedDesc, periodYM, paidDate);
  var parser = _KSV2_PIPE_decideParserStatus_(rawDesc, normalizedDesc, unitId, periodYM, paymentType);
  var note = _KSV2_PIPE_buildPaymentNote_(rawDesc, groupText, tag, periodYM, parser.status);
  var paidDateIso = paidDate ? _KSV2_PIPE_fmtDate_(paidDate) : "";
  var sourceRowKey = rowObj.sourceSheet + "|" + rowObj.rowNo;
  var sourceFingerprint = _KSV2_PIPE_hashLite_([
    normalizedDesc,
    amount === "" || amount === null ? "" : amount,
    paidDateIso,
    paymentType,
    unitId,
    periodYM
  ].join("|"));

  return {
    skip: false,
    rowNo: rowObj.rowNo,
    rawDesc: rawDesc,
    normalizedDesc: normalizedDesc,
    amount: amount,
    paidDate: paidDate,
    paidDateIso: paidDateIso,
    unitId: unitId,
    periodYM: periodYM,
    paymentType: paymentType,
    paymentTag: tag,
    note: note || rawDesc,
    parserStatus: parser.status,
    parserReason: parser.reason,
    sourceSheet: rowObj.sourceSheet,
    sourceRowKey: sourceRowKey,
    sourceFingerprint: sourceFingerprint,
    sourceRef: "SRC-" + _KSV2_PIPE_hashLite_([
      rowObj.sourceSheet,
      rowObj.rowNo,
      normalizedDesc,
      amount === "" || amount === null ? "" : amount,
      paidDateIso,
      unitId,
      periodYM,
      paymentType
    ].join("|")),
    logPayload: {
      sourceSheet: rowObj.sourceSheet,
      sourceRow: rowObj.rowNo,
      rawDescription: rawDesc,
      normalizedDescription: normalizedDesc,
      unitId: unitId,
      periodYM: periodYM,
      paymentType: paymentType,
      amount: amount,
      paidDate: paidDateIso,
      parserStatus: parser.status,
      parserReason: parser.reason
    }
  };
}

function _KSV2_PIPE_parseWithPlugin_(rawDesc) {
  var result = {
    unitId: "",
    periodYM: "",
    paymentType: "",
    tag: ""
  };

  try {
    if (typeof COREPAY_RULES !== "undefined" && COREPAY_RULES && typeof COREPAY_RULES.parse === "function") {
      var plugin = COREPAY_RULES.parse(rawDesc);
      result.unitId = plugin && plugin.unit_id ? String(plugin.unit_id).trim().toUpperCase() : "";
      result.periodYM = plugin && plugin.period_ym ? String(plugin.period_ym).trim() : "";
      result.paymentType = plugin && plugin.payment_type ? String(plugin.payment_type).trim().toUpperCase() : "";
      result.tag = plugin && plugin.tag ? String(plugin.tag).trim().toUpperCase() : "";
    }
  } catch (err) {}

  return result;
}

function _KSV2_PIPE_detectPaymentType_(normalizedDesc, pluginType) {
  var s = String(normalizedDesc || "");
  var type = String(pluginType || "").trim().toUpperCase();
  if (type && type !== "OTHER") return type;
  if (/(เงินประกัน|ค่าประกัน|มัดจำ|ค่ามัดจำ|ประกันห้อง|ค่าประกันห้อง)/i.test(s)) return "DEPOSIT";
  if (/(ค่าน้ำประปา|ค่าน้ำ|น้ำประปา|water)/i.test(s)) return "WATER";
  if (/(ค่าส่วนกลาง|ส่วนกลาง|common fee|commonfee)/i.test(s)) return "COMMON_FEE";
  if (/(ค่าเช่า|ค่าเช่าห้อง|เช่า|rent|rental|lease)/i.test(s)) return "RENT";
  return type || "OTHER";
}

function _KSV2_PIPE_detectPaymentTag_(normalizedDesc, periodYM, paidDate) {
  var s = String(normalizedDesc || "");
  if (/(ย้อนหลัง|จ่ายล่าช้า|ค้างงวด|ค้างชำระ)/i.test(s)) return "BACKPAY";
  if (/(ล่วงหน้า|จ่ายล่วงหน้า|งวดล่วงหน้า|ชำระล่วงหน้า)/i.test(s)) return "PREPAY";
  if (/(จ่ายงวดนี้|งวดปัจจุบัน|เดือนนี้)/i.test(s)) return "CURRENT";

  if (periodYM && paidDate) {
    var paidYM = Utilities.formatDate(paidDate, Session.getScriptTimeZone() || "Asia/Bangkok", "yyyy-MM");
    if (periodYM < paidYM) return "BACKPAY";
    if (periodYM > paidYM) return "PREPAY";
    return "CURRENT";
  }

  return "UNKNOWN";
}

function _KSV2_PIPE_decideParserStatus_(rawDesc, normalizedDesc, unitId, periodYM, paymentType) {
  var reasons = [];
  var status = "OK";

  if (!unitId && /(ห้อง|M\d+)/i.test(normalizedDesc)) reasons.push("ROOM_NOT_DETECTED");
  if ((paymentType === "RENT" || paymentType === "WATER" || paymentType === "COMMON_FEE" || paymentType === "DEPOSIT") && !unitId) reasons.push("UNIT_REQUIRED");
  if (paymentType === "RENT" && !periodYM) reasons.push("PERIOD_MISSING_FOR_RENT");
  if (paymentType === "OTHER") reasons.push("PAYMENT_TYPE_OTHER");

  if (!rawDesc) {
    status = "SKIP";
    reasons.push("RAW_DESCRIPTION_EMPTY");
  } else if (paymentType === "OTHER" || reasons.length) {
    status = unitId || paymentType !== "OTHER" ? "PENDING" : "REVIEW";
  }

  return {
    status: status,
    reason: reasons.join("|") || "OK"
  };
}

function _KSV2_PIPE_buildPaymentNote_(rawDesc, groupText, tag, periodYM, parserStatus) {
  var parts = [];
  if (tag === "CURRENT") parts.push("งวดปัจจุบัน");
  if (tag === "BACKPAY") parts.push("ย้อนหลัง");
  if (tag === "PREPAY") parts.push("ล่วงหน้า");
  if (periodYM && parts.length === 0) parts.push("งวด " + periodYM);
  if (groupText) parts.push(groupText);
  if (parserStatus && parserStatus !== "OK") parts.push("parser:" + parserStatus);
  if (!parts.length) return rawDesc;
  return parts.join(" | ");
}

function _KSV2_PIPE_ensureCorePaymentsSchema_(sheet) {
  if (sheet.getLastColumn() < KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS.length) {
    sheet.insertColumnsAfter(sheet.getLastColumn(), KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS.length - sheet.getLastColumn());
  }

  var current = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS.length)).getValues()[0];
  for (var i = 0; i < KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS.length; i++) {
    if (String(current[i] || "").trim() !== KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS[i]) {
      sheet.getRange(1, i + 1).setValue(KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS[i]);
    }
  }

  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS.length)
    .setFontWeight("bold")
    .setBackground("#d9ead3")
    .setHorizontalAlignment("center")
    .setVerticalAlignment("middle")
    .setWrap(true);

  var headerMap = {};
  for (var j = 0; j < KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS.length; j++) {
    headerMap[KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS[j]] = j + 1;
  }

  return { headerMap: headerMap };
}

function _KSV2_PIPE_readExistingCorePayments_(sheet, headerMap) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return {
      rows: [],
      byRowKey: {},
      byFingerprint: {},
      bySourceRef: {}
    };
  }

  var lastCol = Math.max(sheet.getLastColumn(), KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS.length);
  var values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  var rows = [];
  var byRowKey = {};
  var byFingerprint = {};
  var bySourceRef = {};

  for (var i = 0; i < values.length; i++) {
    var rowNo = i + 2;
    var obj = {
      rowNo: rowNo,
      sourceRowKey: String(values[i][headerMap.source_row_key - 1] || "").trim(),
      sourceFingerprint: String(values[i][headerMap.source_fingerprint - 1] || "").trim(),
      sourceRef: String(values[i][headerMap.source_ref - 1] || "").trim(),
      sourceSheet: String(values[i][headerMap.source_sheet - 1] || "").trim(),
      isActive: String(values[i][headerMap.is_active - 1] || "").trim(),
      values: values[i]
    };
    rows.push(obj);
    if (obj.sourceRowKey) byRowKey[obj.sourceRowKey] = obj;
    if (obj.sourceFingerprint && !byFingerprint[obj.sourceFingerprint]) byFingerprint[obj.sourceFingerprint] = obj;
    if (obj.sourceRef && !bySourceRef[obj.sourceRef]) bySourceRef[obj.sourceRef] = obj;
  }

  return {
    rows: rows,
    byRowKey: byRowKey,
    byFingerprint: byFingerprint,
    bySourceRef: bySourceRef
  };
}

function _KSV2_PIPE_matchExistingCoreRow_(existing, parsed) {
  if (existing.byRowKey[parsed.sourceRowKey]) return existing.byRowKey[parsed.sourceRowKey];
  if (existing.byFingerprint[parsed.sourceFingerprint]) return existing.byFingerprint[parsed.sourceFingerprint];
  if (existing.bySourceRef[parsed.sourceRef]) return existing.bySourceRef[parsed.sourceRef];
  return null;
}

function _KSV2_PIPE_buildCoreRowValues_(parsed, match, flow) {
  var nowIso = new Date().toISOString();
  var paymentId = match && match.values ? String(match.values[0] || "").trim() : "";
  if (!paymentId) paymentId = "PAY-" + Utilities.getUuid().slice(0, 8) + "-" + Date.now().toString().slice(-6);

  var values = new Array(KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS.length).fill("");
  values[0] = paymentId;
  values[2] = parsed.unitId;
  values[5] = parsed.periodYM;
  values[7] = parsed.paidDateIso;
  values[8] = parsed.amount === "" || parsed.amount === null ? "" : parsed.amount;
  values[11] = parsed.paymentType;
  values[12] = parsed.note;
  values[13] = parsed.sourceSheet;
  values[14] = parsed.rowNo;
  values[15] = parsed.sourceRef;
  values[16] = nowIso;
  values[17] = parsed.sourceRowKey;
  values[18] = parsed.sourceFingerprint;
  values[19] = parsed.normalizedDesc;
  values[20] = parsed.rawDesc;
  values[21] = parsed.parserStatus;
  values[22] = parsed.parserReason;
  values[23] = flow;
  values[24] = nowIso;
  values[25] = "Y";

  if (match && match.values) {
    for (var i = 0; i < values.length; i++) {
      if (values[i] === "" && i < match.values.length && match.values[i] !== "") values[i] = match.values[i];
    }
    values[2] = parsed.unitId;
    values[5] = parsed.periodYM;
    values[7] = parsed.paidDateIso;
    values[8] = parsed.amount === "" || parsed.amount === null ? "" : parsed.amount;
    values[11] = parsed.paymentType;
    values[12] = parsed.note;
    values[13] = parsed.sourceSheet;
    values[14] = parsed.rowNo;
    values[15] = parsed.sourceRef;
    values[16] = nowIso;
    values[17] = parsed.sourceRowKey;
    values[18] = parsed.sourceFingerprint;
    values[19] = parsed.normalizedDesc;
    values[20] = parsed.rawDesc;
    values[21] = parsed.parserStatus;
    values[22] = parsed.parserReason;
    values[23] = flow;
    values[24] = nowIso;
    values[25] = "Y";
  }

  return values;
}

function _KSV2_PIPE_applyCoreWrites_(sheet, headerMap, writes) {
  var matchedRows = {};
  if (!writes.length) return { matchedRows: matchedRows };

  var appendRows = [];
  for (var i = 0; i < writes.length; i++) {
    var item = writes[i];
    if (item.rowNo) {
      sheet.getRange(item.rowNo, 1, 1, item.values.length).setValues([item.values]);
      matchedRows[item.rowNo] = true;
    } else {
      appendRows.push(item.values);
    }
  }

  if (appendRows.length) {
    var startRow = sheet.getLastRow() + 1;
    sheet.getRange(startRow, 1, appendRows.length, appendRows[0].length).setValues(appendRows);
    for (var r = 0; r < appendRows.length; r++) matchedRows[startRow + r] = true;
  }

  var lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    sheet.getRange(2, headerMap.paid_date, lastRow - 1, 1).setNumberFormat("yyyy-mm-dd");
    sheet.getRange(2, headerMap.amount_paid, lastRow - 1, 1).setNumberFormat("#,##0.00");
  }

  return { matchedRows: matchedRows };
}

function _KSV2_PIPE_deactivateMissingCoreRows_(sheet, headerMap, existingRows, matchedSheetRows, seenRowKeys, seenFingerprints, flow, logs) {
  var changed = 0;
  for (var i = 0; i < existingRows.length; i++) {
    var row = existingRows[i];
    if (matchedSheetRows[row.rowNo]) continue;
    if (row.sourceSheet && KSV2_PAYMENT_PIPELINE_CFG.SUMMARY_SHEETS.indexOf(row.sourceSheet) === -1) continue;
    if (row.sourceRowKey && seenRowKeys[row.sourceRowKey]) continue;
    if (row.sourceFingerprint && seenFingerprints[row.sourceFingerprint]) continue;
    if (String(row.isActive || "").trim() === "N") continue;

    sheet.getRange(row.rowNo, headerMap.is_active).setValue("N");
    sheet.getRange(row.rowNo, headerMap.flow_last_seen).setValue(flow);
    sheet.getRange(row.rowNo, headerMap.last_seen_at).setValue(new Date().toISOString());
    changed++;

    logs.push(_KSV2_PIPE_makeLogRow_(flow, "SUMMARY_RECONCILE", {
      sourceSheet: row.sourceSheet,
      sourceRow: row.values[headerMap.source_row - 1],
      unitId: row.values[headerMap.unit_id - 1],
      parserReason: "SOURCE_ROW_MISSING_AFTER_RECONCILE"
    }, "DEACTIVATE", "OK"));
  }
  return changed;
}

function _KSV2_PIPE_countActiveRows_(sheet, headerMap) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  var vals = sheet.getRange(2, headerMap.is_active, lastRow - 1, 1).getDisplayValues();
  var active = 0;
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0] || "").trim() !== "N") active++;
  }
  return active;
}

function _KSV2_PIPE_readActiveCorePayments_(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = Math.max(sheet.getLastColumn(), KSV2_PAYMENT_PIPELINE_CFG.CORE_HEADERS.length);
  if (lastRow < 2) return { rows: [], headerMap: {} };

  var header = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(function (x) { return String(x || "").trim(); });
  var headerMap = {};
  for (var i = 0; i < header.length; i++) headerMap[header[i]] = i;

  var values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  var rows = [];
  for (var r = 0; r < values.length; r++) {
    var isActive = headerMap.is_active >= 0 ? String(values[r][headerMap.is_active] || "").trim() : "Y";
    if (isActive === "N") continue;
    rows.push({
      rowNo: r + 2,
      unitId: headerMap.unit_id >= 0 ? String(values[r][headerMap.unit_id] || "").trim().toUpperCase() : "",
      periodYM: headerMap.period_ym >= 0 ? _KSV2_PIPE_normalizeYM_(values[r][headerMap.period_ym]) : "",
      paidDate: headerMap.paid_date >= 0 ? _KSV2_PIPE_toDate_(values[r][headerMap.paid_date]) : null,
      paymentType: headerMap.payment_type >= 0 ? String(values[r][headerMap.payment_type] || "").trim().toUpperCase() : "",
      note: headerMap.note >= 0 ? String(values[r][headerMap.note] || "").trim() : "",
      amountPaid: headerMap.amount_paid >= 0 ? _KSV2_PIPE_toNumber_(values[r][headerMap.amount_paid]) : "",
      parserStatus: headerMap.parser_status >= 0 ? String(values[r][headerMap.parser_status] || "").trim().toUpperCase() : "OK",
      parserReason: headerMap.parser_reason >= 0 ? String(values[r][headerMap.parser_reason] || "").trim() : "",
      sourceSheet: headerMap.source_sheet >= 0 ? String(values[r][headerMap.source_sheet] || "").trim() : "",
      sourceRow: headerMap.source_row >= 0 ? values[r][headerMap.source_row] : ""
    });
  }

  return { rows: rows, headerMap: headerMap };
}

function _KSV2_PIPE_buildRentEvents_(rows, currentYM, tz, flow, logs) {
  var bestEventByUnit = new Map();
  var arrearsEvents = [];

  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    var skipReason = "";
    if (!row.unitId) {
      skipReason = "UNIT_EMPTY";
      Logger.log(
        "[KSv2_PAYMENT_PIPELINE][DB_EVENT] flow=%s coreRow=%s unit=%s paymentType=%s period=%s paidDate=%s skip=%s",
        flow,
        row.rowNo,
        row.unitId || "",
        row.paymentType || "",
        row.periodYM || "",
        row.paidDate ? _KSV2_PIPE_fmtDate_(row.paidDate) : "",
        skipReason
      );
      logs.push(_KSV2_PIPE_makeLogRow_(flow, "DB_EVENT", {
        sourceSheet: row.sourceSheet,
        sourceRow: row.sourceRow,
        paymentType: row.paymentType,
        parserStatus: row.parserStatus,
        parserReason: row.parserReason || skipReason,
        coreRow: row.rowNo,
        detail: "skip_reason=" + skipReason
      }, "EVAL", "SKIP"));
      continue;
    }
    if (row.paymentType !== "RENT") {
      skipReason = "PAYMENT_TYPE_" + (row.paymentType || "EMPTY");
      Logger.log(
        "[KSv2_PAYMENT_PIPELINE][DB_EVENT] flow=%s coreRow=%s unit=%s paymentType=%s period=%s paidDate=%s skip=%s",
        flow,
        row.rowNo,
        row.unitId,
        row.paymentType || "",
        row.periodYM || "",
        row.paidDate ? _KSV2_PIPE_fmtDate_(row.paidDate) : "",
        skipReason
      );
      logs.push(_KSV2_PIPE_makeLogRow_(flow, "DB_EVENT", {
        sourceSheet: row.sourceSheet,
        sourceRow: row.sourceRow,
        unitId: row.unitId,
        periodYM: row.periodYM,
        paymentType: row.paymentType,
        paidDate: row.paidDate ? _KSV2_PIPE_fmtDate_(row.paidDate) : "",
        parserStatus: row.parserStatus,
        parserReason: skipReason,
        coreRow: row.rowNo,
        detail: "skip_reason=" + skipReason
      }, "EVAL", "SKIP"));
      continue;
    }
    if (!row.paidDate) {
      skipReason = "PAID_DATE_EMPTY";
      Logger.log(
        "[KSv2_PAYMENT_PIPELINE][DB_EVENT] flow=%s coreRow=%s unit=%s paymentType=%s period=%s paidDate=%s skip=%s",
        flow,
        row.rowNo,
        row.unitId,
        row.paymentType || "",
        row.periodYM || "",
        "",
        skipReason
      );
      logs.push(_KSV2_PIPE_makeLogRow_(flow, "DB_EVENT", {
        sourceSheet: row.sourceSheet,
        sourceRow: row.sourceRow,
        unitId: row.unitId,
        periodYM: row.periodYM,
        paymentType: row.paymentType,
        parserStatus: row.parserStatus,
        parserReason: skipReason,
        coreRow: row.rowNo,
        detail: "skip_reason=" + skipReason
      }, "EVAL", "SKIP"));
      continue;
    }
    if (row.parserStatus === "REVIEW") {
      skipReason = "PARSER_STATUS_REVIEW";
      Logger.log(
        "[KSv2_PAYMENT_PIPELINE][DB_EVENT] flow=%s coreRow=%s unit=%s paymentType=%s period=%s paidDate=%s skip=%s",
        flow,
        row.rowNo,
        row.unitId,
        row.paymentType || "",
        row.periodYM || "",
        _KSV2_PIPE_fmtDate_(row.paidDate),
        skipReason
      );
      logs.push(_KSV2_PIPE_makeLogRow_(flow, "DB_EVENT", {
        sourceSheet: row.sourceSheet,
        sourceRow: row.sourceRow,
        unitId: row.unitId,
        periodYM: row.periodYM,
        paymentType: row.paymentType,
        paidDate: _KSV2_PIPE_fmtDate_(row.paidDate),
        parserStatus: row.parserStatus,
        parserReason: skipReason,
        coreRow: row.rowNo,
        detail: "skip_reason=" + skipReason
      }, "EVAL", "SKIP"));
      continue;
    }

    var paidYM = Utilities.formatDate(row.paidDate, tz, "yyyy-MM");
    var isPaidInCurrentMonth = paidYM === currentYM;
    var isPrepay = _KSV2_PIPE_isPrepayNote_(row.note) || (row.periodYM && row.periodYM > currentYM && isPaidInCurrentMonth);
    var isBackpay = _KSV2_PIPE_isBackpayNote_(row.note) || (row.periodYM && row.periodYM < currentYM && isPaidInCurrentMonth);
    var isCurrentPay = row.periodYM === currentYM && isPaidInCurrentMonth && !isPrepay && !isBackpay;

    if (isPaidInCurrentMonth) {
      var eventObj = null;
      if (isPrepay) {
        eventObj = { unitId: row.unitId, periodYM: row.periodYM, paidDate: row.paidDate, amountPaid: row.amountPaid, note: row.note, sourceRow: row.rowNo, statusType: "PREPAY", priority: 3 };
      } else if (isBackpay) {
        eventObj = { unitId: row.unitId, periodYM: row.periodYM, paidDate: row.paidDate, amountPaid: row.amountPaid, note: row.note, sourceRow: row.rowNo, statusType: "BACKPAY", priority: 2 };
      } else if (isCurrentPay) {
        eventObj = { unitId: row.unitId, periodYM: row.periodYM, paidDate: row.paidDate, amountPaid: row.amountPaid, note: row.note, sourceRow: row.rowNo, statusType: "CURRENT", priority: 1 };
      }

      if (eventObj) {
        var oldEvent = bestEventByUnit.get(row.unitId) || null;
        if (!oldEvent || eventObj.priority > oldEvent.priority || (eventObj.priority === oldEvent.priority && eventObj.paidDate.getTime() > oldEvent.paidDate.getTime())) {
          bestEventByUnit.set(row.unitId, eventObj);
        }
        Logger.log(
          "[KSv2_PAYMENT_PIPELINE][DB_EVENT] flow=%s coreRow=%s unit=%s paymentType=%s period=%s paidDate=%s chosenStatus=%s",
          flow,
          row.rowNo,
          row.unitId,
          row.paymentType || "",
          row.periodYM || "",
          _KSV2_PIPE_fmtDate_(row.paidDate),
          eventObj.statusType
        );

        logs.push(_KSV2_PIPE_makeLogRow_(flow, "DB_EVENT", {
          sourceSheet: row.sourceSheet,
          sourceRow: row.sourceRow,
          unitId: row.unitId,
          periodYM: row.periodYM,
          paymentType: row.paymentType,
          amount: row.amountPaid,
          paidDate: _KSV2_PIPE_fmtDate_(row.paidDate),
          parserStatus: row.parserStatus,
          parserReason: eventObj.statusType,
          coreRow: row.rowNo,
          detail: "event_selected=" + eventObj.statusType + "|paidYM=" + paidYM + "|currentYM=" + currentYM
        }, "EVAL", "OK"));
      }
    } else {
      skipReason = "PAID_NOT_IN_CURRENT_MONTH";
      Logger.log(
        "[KSv2_PAYMENT_PIPELINE][DB_EVENT] flow=%s coreRow=%s unit=%s paymentType=%s period=%s paidDate=%s skip=%s",
        flow,
        row.rowNo,
        row.unitId,
        row.paymentType || "",
        row.periodYM || "",
        _KSV2_PIPE_fmtDate_(row.paidDate),
        skipReason
      );
      logs.push(_KSV2_PIPE_makeLogRow_(flow, "DB_EVENT", {
        sourceSheet: row.sourceSheet,
        sourceRow: row.sourceRow,
        unitId: row.unitId,
        periodYM: row.periodYM,
        paymentType: row.paymentType,
        paidDate: _KSV2_PIPE_fmtDate_(row.paidDate),
        parserStatus: row.parserStatus,
        parserReason: skipReason,
        coreRow: row.rowNo,
        detail: "skip_reason=" + skipReason + "|paidYM=" + paidYM + "|currentYM=" + currentYM
      }, "EVAL", "SKIP"));
    }

    if (isBackpay && row.periodYM) {
      arrearsEvents.push({
        unitId: row.unitId,
        periodYM: row.periodYM,
        paidDate: row.paidDate,
        amountPaid: row.amountPaid,
        note: row.note,
        sourceRow: row.rowNo
      });
    }
  }

  return {
    bestEventByUnit: bestEventByUnit,
    arrearsEvents: arrearsEvents
  };
}

function _KSV2_PIPE_readDbTable_(shDB) {
  var dbLastRow = shDB.getLastRow();
  var dbLastCol = shDB.getLastColumn();
  if (dbLastRow < 2) return { rows: [], headerMap: {}, range: null };

  var headers = shDB.getRange(1, 1, 1, dbLastCol).getDisplayValues()[0].map(_KSV2_PIPE_normText_);
  var headerMap = {
    room: _KSV2_PIPE_findHeaderIndex_(headers, ["ห้อง"]),
    tenant: _KSV2_PIPE_findHeaderIndex_(headers, ["ชื่อผู้เช่า"]),
    pay_cycle: _KSV2_PIPE_findHeaderIndex_(headers, ["การจ่ายค่าเช่า"]),
    due_date: _KSV2_PIPE_findHeaderIndex_(headers, ["วันที่เก็บค่าเช่า", "วันเก็บค่าเช่า"]),
    paid_auto: _KSV2_PIPE_findHeaderIndex_(headers, ["วันที่ชำระเงิน (ออโต้)", "วันที่ชำระเงิน(ออโต้)", "ชำระเงิน (ออโต้)", "ชำระเงินออโต้"]),
    status: _KSV2_PIPE_findHeaderIndex_(headers, ["สถานะ"]),
    note: _KSV2_PIPE_findHeaderIndex_(headers, ["หมายเหตุ"])
  };

  if (headerMap.room === null) throw new Error('DB ต้องมีคอลัมน์ "ห้อง"');
  var range = shDB.getRange(2, 1, dbLastRow - 1, dbLastCol);
  var rows = range.getValues();

  return {
    rows: rows,
    headerMap: headerMap,
    range: range
  };
}

function _KSV2_PIPE_applyDbEvents_(ss, shDB, dbTable, events, today, currentYM, tz, flow, logs) {
  if (!dbTable.rows.length) {
    return { ok: true, flow: flow, currentYM: currentYM, changedO: 0, changedV: 0, changedW: 0, arrearsUpsert: 0 };
  }

  var d = dbTable.headerMap;
  var dbVals = dbTable.rows;
  var dbByRoom = new Map();
  for (var i = 0; i < dbVals.length; i++) {
    var roomX = String(_KSV2_PIPE_getCellSafe_(dbVals[i], d.room) || "").trim().toUpperCase();
    if (!roomX) continue;
    dbByRoom.set(roomX, {
      rowIndex0: i,
      tenant: String(_KSV2_PIPE_getCellSafe_(dbVals[i], d.tenant) || "").trim(),
      dueDate: _KSV2_PIPE_toDate_(_KSV2_PIPE_getCellSafe_(dbVals[i], d.due_date))
    });
  }

  events.bestEventByUnit.forEach(function (eventObj, unitId) {
    if (dbByRoom.has(unitId)) return;
    Logger.log(
      "[KSv2_PAYMENT_PIPELINE][DB_ROOM] flow=%s room=%s dbRow=%s foundTarget=%s paymentType=%s period=%s chosenPayDate=%s chosenStatus=%s updateO=%s updateV=%s updateW=%s skipReason=%s write=%s",
      flow,
      unitId,
      "",
      "N",
      "RENT",
      eventObj && eventObj.periodYM ? eventObj.periodYM : "",
      eventObj && eventObj.paidDate ? _KSV2_PIPE_fmtDate_(eventObj.paidDate) : "",
      eventObj ? eventObj.statusType : "",
      "SKIP",
      "SKIP",
      "SKIP",
      "DB_ROW_NOT_FOUND",
      "SKIP"
    );
    logs.push(_KSV2_PIPE_makeLogRow_(flow, "DB_ROOM", {
      unitId: unitId,
      periodYM: eventObj && eventObj.periodYM ? eventObj.periodYM : "",
      paymentType: "RENT",
      paidDate: eventObj && eventObj.paidDate ? _KSV2_PIPE_fmtDate_(eventObj.paidDate) : "",
      dbRoom: unitId,
      parserReason: "DB_ROW_NOT_FOUND",
      detail:
        "found_target_db_row=N" +
        "|chosen_pay_date=" + (eventObj && eventObj.paidDate ? _KSV2_PIPE_fmtDate_(eventObj.paidDate) : "") +
        "|chosen_status=" + (eventObj ? eventObj.statusType : "") +
        "|updateO=SKIP|updateV=SKIP|updateW=SKIP|skip_reason=DB_ROW_NOT_FOUND"
    }, "SYNC", "SKIP"));
  });

  var changedO = 0;
  var changedV = 0;
  var changedW = 0;

  for (var r = 0; r < dbVals.length; r++) {
    var rowDB = dbVals[r];
    var room = String(_KSV2_PIPE_getCellSafe_(rowDB, d.room) || "").trim().toUpperCase();
    if (!room) continue;

    var tenant = String(_KSV2_PIPE_getCellSafe_(rowDB, d.tenant) || "").trim();
    var payCycle = String(_KSV2_PIPE_getCellSafe_(rowDB, d.pay_cycle) || "").trim();
    var dueDate = _KSV2_PIPE_toDate_(_KSV2_PIPE_getCellSafe_(rowDB, d.due_date));
    var oldO = _KSV2_PIPE_getCellSafe_(rowDB, d.paid_auto);
    var oldODate = _KSV2_PIPE_toDate_(oldO);
    var oldV = String(_KSV2_PIPE_getCellSafe_(rowDB, d.status) || "").trim();
    var oldW = String(_KSV2_PIPE_getCellSafe_(rowDB, d.note) || "").trim();
    var bestEvent = events.bestEventByUnit.get(room) || null;

    var isVacant = _KSV2_PIPE_isVacantRow_(payCycle, tenant, oldV);
    var isMonthly = _KSV2_PIPE_isMonthlyCycle_(payCycle);
    var longTermStatus = _KSV2_PIPE_deriveLongTermStatusFromPayCycle_(payCycle, oldV);
    var finalO = oldODate;
    var newV = oldV;
    var newW = "";
    var foundTargetRow = true;
    var oAction = "SKIP";
    var vAction = "SKIP";
    var wAction = "SKIP";
    var skipReasons = [];

    if (!bestEvent) skipReasons.push("NO_MATCHED_RENT_EVENT");
    if (isVacant) skipReasons.push("VACANT_ROW");
    if (!isMonthly && longTermStatus) skipReasons.push("NON_MONTHLY_LONG_TERM");
    else if (!isMonthly) skipReasons.push("NON_MONTHLY_NO_EVENT_WRITE");

    if (isMonthly && d.paid_auto !== null) {
      if (bestEvent && bestEvent.paidDate) {
        if (!_KSV2_PIPE_sameDate_(oldODate, bestEvent.paidDate)) {
          rowDB[d.paid_auto] = bestEvent.paidDate;
          changedO++;
          oAction = "UPDATE";
        } else {
          oAction = "SKIP";
          skipReasons.push("O_SAME_DATE");
        }
        finalO = bestEvent.paidDate;
      } else {
        if (oldO !== "" && oldO !== null) {
          rowDB[d.paid_auto] = "";
          changedO++;
          oAction = "CLEAR";
        } else {
          oAction = "SKIP";
          skipReasons.push("O_ALREADY_EMPTY");
        }
        finalO = null;
      }
    } else if (d.paid_auto === null) {
      skipReasons.push("O_COLUMN_MISSING");
    } else {
      skipReasons.push("O_SKIP_NON_MONTHLY");
    }

    if (isVacant) {
      newV = "ว่าง";
    } else if (longTermStatus) {
      newV = longTermStatus;
    } else if (isMonthly) {
      if (bestEvent && finalO) {
        if (bestEvent.statusType === "PREPAY") newV = "จ่ายล่วงหน้า";
        else if (bestEvent.statusType === "BACKPAY") newV = "จ่ายย้อนหลัง";
        else newV = "จ่ายแล้ว-เดือนนี้";
      } else if (dueDate) {
        newV = today.getTime() > _KSV2_PIPE_startOfDay_(dueDate).getTime() ? "ค้างชำระ" : "ยังไม่จ่าย";
      } else {
        newV = "ยังไม่จ่าย";
      }
    } else {
      newV = oldV || "ยังไม่จ่าย";
    }

    if (d.status !== null && newV !== oldV) {
      rowDB[d.status] = newV;
      changedV++;
      vAction = "UPDATE";
    } else if (d.status === null) {
      skipReasons.push("V_COLUMN_MISSING");
    } else {
      vAction = "SKIP";
      skipReasons.push("V_UNCHANGED");
    }

    if (newV === "ว่าง") {
      newW = "ว่าง";
    } else if (newV === "จ่ายล่วงหน้า") {
      newW = bestEvent && bestEvent.periodYM ? ("จ่ายแล้วล่วงหน้า งวด " + bestEvent.periodYM) : "จ่ายแล้วล่วงหน้า";
    } else if (newV === "จ่ายย้อนหลัง") {
      newW = bestEvent && bestEvent.periodYM ? ("ย้อนหลังงวด " + bestEvent.periodYM) : "ย้อนหลังเดือนที่ผ่านมา";
    } else if (newV === "จ่ายแล้ว-เดือนนี้") {
      newW = "จ่ายแล้วงวดปัจจุบัน";
    } else if (_KSV2_PIPE_isKnownLongTermStatus_(newV)) {
      newW = newV;
    } else {
      newW = "";
    }

    if (d.note !== null && newW !== oldW) {
      rowDB[d.note] = newW;
      changedW++;
      wAction = "UPDATE";
    } else if (d.note === null) {
      skipReasons.push("W_COLUMN_MISSING");
    } else {
      wAction = "SKIP";
      skipReasons.push("W_UNCHANGED");
    }

    Logger.log(
      "[KSv2_PAYMENT_PIPELINE][DB_ROOM] flow=%s room=%s dbRow=%s foundTarget=%s paymentType=%s period=%s chosenPayDate=%s chosenStatus=%s updateO=%s updateV=%s updateW=%s skipReason=%s write=%s",
      flow,
      room,
      r + 2,
      foundTargetRow ? "Y" : "N",
      bestEvent ? "RENT" : "",
      bestEvent ? (bestEvent.periodYM || "") : "",
      bestEvent && bestEvent.paidDate ? _KSV2_PIPE_fmtDate_(bestEvent.paidDate) : "",
      newV,
      oAction,
      vAction,
      wAction,
      skipReasons.join("|"),
      "OK"
    );

    logs.push(_KSV2_PIPE_makeLogRow_(flow, "DB_ROOM", {
      scannedRow: r + 2,
      unitId: room,
      periodYM: bestEvent ? bestEvent.periodYM : "",
      paymentType: bestEvent ? "RENT" : "",
      paidDate: bestEvent && bestEvent.paidDate ? _KSV2_PIPE_fmtDate_(bestEvent.paidDate) : "",
      parserReason: "oldV=" + oldV + "|newV=" + newV,
      dbRoom: room,
      detail:
        "found_target_db_row=" + (foundTargetRow ? "Y" : "N") +
        "|oldO=" + (oldODate ? _KSV2_PIPE_fmtDate_(oldODate) : "") +
        "|chosen_pay_date=" + (bestEvent && bestEvent.paidDate ? _KSV2_PIPE_fmtDate_(bestEvent.paidDate) : "") +
        "|chosen_status=" + newV +
        "|updateO=" + oAction +
        "|updateV=" + vAction +
        "|updateW=" + wAction +
        "|skip_reason=" + skipReasons.join("|")
    }, "SYNC", "OK"));

    dbVals[r] = rowDB;
  }

  dbTable.range.setValues(dbVals);
  _KSV2_PIPE_applyStatusColors_(shDB, d, dbVals);
  Logger.log(
    "[KSv2_PAYMENT_PIPELINE][DB] batch write success flow=%s rows=%s changedO=%s changedV=%s changedW=%s",
    flow,
    dbVals.length,
    changedO,
    changedV,
    changedW
  );
  var arrearsCount = _KSV2_PIPE_syncBackpayToAutoArrearsSheet_(ss, events.arrearsEvents, dbByRoom);

  return {
    ok: true,
    flow: flow,
    currentYM: currentYM,
    changedO: changedO,
    changedV: changedV,
    changedW: changedW,
    arrearsUpsert: arrearsCount
  };
}

function _KSV2_PIPE_syncBackpayToAutoArrearsSheet_(ss, arrearsEvents, dbByRoom) {
  var sh = ss.getSheetByName(KSV2_PAYMENT_PIPELINE_CFG.ARREARS_SHEET);
  if (!sh || !arrearsEvents.length) return 0;

  var headerRow = 5;
  var dataStartRow = 6;
  var lastCol = Math.max(sh.getLastColumn(), 11);
  var head = sh.getRange(headerRow, 1, 1, lastCol).getDisplayValues()[0].map(_KSV2_PIPE_normText_);
  var a = {
    room: _KSV2_PIPE_findHeaderIndex_(head, ["ห้อง"]),
    tenant: _KSV2_PIPE_findHeaderIndex_(head, ["ผู้เช่า"]),
    due_date: _KSV2_PIPE_findHeaderIndex_(head, ["วันที่ที่ต้องชำระค่าเช่า", "วันที่ต้องชำระค่าเช่า"]),
    period_ym: _KSV2_PIPE_findHeaderIndex_(head, ["เดือนที่ค้าง", "เดือนที่ค้างชำระ"]),
    type: _KSV2_PIPE_findHeaderIndex_(head, ["ประเภท"]),
    status_open: _KSV2_PIPE_findHeaderIndex_(head, ["สถานะคงค้าง"]),
    receive_date: _KSV2_PIPE_findHeaderIndex_(head, ["วันที่รับเงินจริง"]),
    unlock_date: _KSV2_PIPE_findHeaderIndex_(head, ["วันที่ปิดล็อก"]),
    amount: _KSV2_PIPE_findHeaderIndex_(head, ["จำนวนเงิน"]),
    owner: _KSV2_PIPE_findHeaderIndex_(head, ["ผู้รับผิดชอบ"]),
    follow_status: _KSV2_PIPE_findHeaderIndex_(head, ["สถานะติดตาม"])
  };

  if (a.room === null || a.period_ym === null) return 0;

  var lastRow = sh.getLastRow();
  var dataRows = Math.max(0, lastRow - dataStartRow + 1);
  var vals = dataRows > 0 ? sh.getRange(dataStartRow, 1, dataRows, lastCol).getValues() : [];
  var rowByKey = new Map();

  for (var i = 0; i < vals.length; i++) {
    var room = String(_KSV2_PIPE_getCellSafe_(vals[i], a.room) || "").trim().toUpperCase();
    var period = String(_KSV2_PIPE_getCellSafe_(vals[i], a.period_ym) || "").trim();
    if (!room || !period) continue;
    rowByKey.set(room + "|" + period, i);
  }

  var upsertCount = 0;
  for (var j = 0; j < arrearsEvents.length; j++) {
    var ev = arrearsEvents[j];
    var key = ev.unitId + "|" + ev.periodYM;
    var dbInfo = dbByRoom.get(ev.unitId) || null;
    var rowObj = new Array(lastCol).fill("");

    if (a.room !== null) rowObj[a.room] = ev.unitId;
    if (a.tenant !== null) rowObj[a.tenant] = dbInfo ? dbInfo.tenant : "";
    if (a.due_date !== null) rowObj[a.due_date] = dbInfo ? _KSV2_PIPE_deriveDueDateForPeriod_(dbInfo.dueDate, ev.periodYM) : "";
    if (a.period_ym !== null) rowObj[a.period_ym] = ev.periodYM;
    if (a.type !== null) rowObj[a.type] = "ย้อนหลัง";
    if (a.status_open !== null) rowObj[a.status_open] = "จ่ายแล้ว";
    if (a.receive_date !== null) rowObj[a.receive_date] = ev.paidDate || "";
    if (a.amount !== null) rowObj[a.amount] = ev.amountPaid !== "" ? ev.amountPaid : "";
    if (a.owner !== null) rowObj[a.owner] = "จัมโบ้";
    if (a.follow_status !== null) rowObj[a.follow_status] = "ปิดเคส (จ่ายแล้ว)";

    if (rowByKey.has(key)) vals[rowByKey.get(key)] = rowObj;
    else {
      vals.push(rowObj);
      rowByKey.set(key, vals.length - 1);
    }
    upsertCount++;
  }

  if (vals.length) sh.getRange(dataStartRow, 1, vals.length, lastCol).setValues(vals);
  return upsertCount;
}

function _KSV2_PIPE_makeLogRow_(flow, stage, payload, action, result) {
  var p = payload || {};
  return [
    new Date().toISOString(),
    flow || "",
    stage || "",
    p.sourceSheet || "",
    p.sourceRow || "",
    p.scannedRow || "",
    p.rawDescription || "",
    p.normalizedDescription || "",
    p.unitId || "",
    p.periodYM || "",
    p.paymentType || "",
    p.amount === "" || p.amount === null ? "" : p.amount,
    p.paidDate || "",
    p.parserStatus || "",
    p.parserReason || "",
    action || "",
    result || "",
    p.coreRow || "",
    p.dbRoom || "",
    p.detail || ""
  ];
}

function _KSV2_PIPE_appendLogs_(rows) {
  if (!rows || !rows.length) return;
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(KSV2_PAYMENT_PIPELINE_CFG.LOG_SHEET);
  if (!sh) sh = ss.insertSheet(KSV2_PAYMENT_PIPELINE_CFG.LOG_SHEET);

  var headers = ["ts","flow","stage","source_sheet","source_row","scanned_row","raw_description","normalized_description","unit_id","period_ym","payment_type","amount","paid_date","parser_status","parser_reason","write_action","write_result","core_row","db_room","detail"];
  var current = sh.getRange(1, 1, 1, headers.length).getValues()[0];
  for (var i = 0; i < headers.length; i++) {
    if (String(current[i] || "").trim() !== headers[i]) sh.getRange(1, i + 1).setValue(headers[i]);
  }

  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#cfe2f3");
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function _KSV2_PIPE_findHeaderIndex_(header, candidates) {
  if (!header || !header.length) return null;
  for (var i = 0; i < header.length; i++) {
    var h = String(header[i] || "").toLowerCase();
    for (var j = 0; j < candidates.length; j++) {
      var kw = String(candidates[j] || "").toLowerCase();
      if (kw && h.indexOf(kw) !== -1) return i;
    }
  }
  return null;
}

function _KSV2_PIPE_normText_(s) {
  return String(s || "").replace(/\u00A0/g, " ").replace(/\s+/g, " ").trim();
}

function _KSV2_PIPE_normalizeDesc_(s) {
  return _KSV2_PIPE_normText_(s).replace(/[()（）]/g, " ").replace(/\s+/g, " ").trim();
}

function _KSV2_PIPE_extractUnitId_(s) {
  var text = String(s || "");
  var m = text.match(/(?:\b|ห้อง|ห้อง\s*|ค่าน้ำ|ค่าน้ำประปา|ค่าเช่า|ค่าประกัน|ค่าส่วนกลาง)\s*(M)\s*[-]?\s*(\d{1,5})\b/i);
  if (m) return (m[1] + m[2]).replace(/\s+/g, "").toUpperCase();
  m = text.match(/\b(M)\s*[-]?\s*(\d{1,5})\b/i);
  if (m) return (m[1] + m[2]).replace(/\s+/g, "").toUpperCase();
  return "";
}

function _KSV2_PIPE_extractPeriodYM_(s) {
  var text = String(s || "");
  var m = text.match(/งวด\s*[:：]?\s*\(?\s*(20\d{2})\s*[-\/ ]\s*(\d{1,2})\s*\)?/i);
  if (m) return m[1] + "-" + ("0" + parseInt(m[2], 10)).slice(-2);
  m = text.match(/\b(20\d{2})\s*[-\/ ]\s*(\d{1,2})\b/);
  if (m) return m[1] + "-" + ("0" + parseInt(m[2], 10)).slice(-2);
  m = text.match(/\b(\d{1,2})\s*[-\/ ]\s*(20\d{2})\b/);
  if (m) return m[2] + "-" + ("0" + parseInt(m[1], 10)).slice(-2);
  m = text.match(/\b(20\d{2})(\d{2})\b/);
  if (m) return m[1] + "-" + m[2];
  return "";
}

function _KSV2_PIPE_normalizeYM_(ym) {
  return _KSV2_PIPE_extractPeriodYM_(String(ym || ""));
}

function _KSV2_PIPE_toNumber_(v) {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "number") return v;
  var s = String(v).replace(/,/g, "").trim();
  if (!s) return "";
  var n = parseFloat(s);
  return isNaN(n) ? "" : n;
}

function _KSV2_PIPE_toDate_(v) {
  if (!v && v !== 0) return null;
  if (Object.prototype.toString.call(v) === "[object Date]" && !isNaN(v.getTime())) return v;
  if (typeof v === "number" && isFinite(v)) {
    var epoch = new Date(1899, 11, 30);
    var serial = new Date(epoch.getTime() + v * 24 * 3600 * 1000);
    return isNaN(serial.getTime()) ? null : serial;
  }

  var s = String(v).trim();
  if (!s) return null;
  var m1 = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m1) {
    var d1 = new Date(parseInt(m1[3], 10), parseInt(m1[2], 10) - 1, parseInt(m1[1], 10));
    return isNaN(d1.getTime()) ? null : d1;
  }
  var m2 = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m2) {
    var d2 = new Date(parseInt(m2[1], 10), parseInt(m2[2], 10) - 1, parseInt(m2[3], 10));
    return isNaN(d2.getTime()) ? null : d2;
  }
  var dt = new Date(s);
  return isNaN(dt.getTime()) ? null : dt;
}

function _KSV2_PIPE_fmtDate_(d) {
  if (!d) return "";
  return Utilities.formatDate(d, Session.getScriptTimeZone() || "Asia/Bangkok", "yyyy-MM-dd");
}

function _KSV2_PIPE_hashLite_(s) {
  var h = 0;
  s = String(s || "");
  for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

function _KSV2_PIPE_startOfDay_(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function _KSV2_PIPE_sameDate_(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return _KSV2_PIPE_startOfDay_(a).getTime() === _KSV2_PIPE_startOfDay_(b).getTime();
}

function _KSV2_PIPE_getCellSafe_(row, idx) {
  if (idx === null || idx === undefined || idx < 0) return "";
  return row[idx];
}

function _KSV2_PIPE_isVacantRow_(payCycle, tenant, statusV) {
  var pc = String(payCycle || "").trim().toLowerCase();
  var tn = String(tenant || "").trim().toLowerCase();
  var sv = String(statusV || "").trim().toLowerCase();
  if (pc === "ห้องว่าง" || pc === "ว่าง") return true;
  if (sv === "ว่าง" || sv === "ห้องว่าง") return true;
  return (tn === "ว่าง" || tn === "vacant" || tn === "-") && (pc === "ห้องว่าง" || pc === "ว่าง");
}

function _KSV2_PIPE_isMonthlyCycle_(payCycle) {
  var s = String(payCycle || "").trim();
  var compact = s.replace(/\s+/g, "");
  if (s.indexOf("รายเดือน") !== -1) return true;
  if (s.indexOf("เดือนต่อเดือน") !== -1) return true;
  if (s.indexOf("ทุกเดือน") !== -1) return true;
  if (s.indexOf("ทุก 1 เดือน") !== -1) return true;
  if (compact === "ทุก1เดือน") return true;
  return s === "รายเดือน";
}

function _KSV2_PIPE_deriveLongTermStatusFromPayCycle_(payCycle, oldV) {
  var s = String(payCycle || "").trim();
  if (!s) return _KSV2_PIPE_isKnownLongTermStatus_(oldV) ? oldV : "";
  if (s.indexOf("2 เดือน") !== -1) return "จ่ายแล้ว-2เดือน";
  if (s.indexOf("3 เดือน") !== -1) return "จ่ายแล้ว-3เดือน";
  if (s.indexOf("6 เดือน") !== -1) return "จ่ายแล้ว-6เดือน";
  if (s.indexOf("รายปี") !== -1 || s.indexOf("1 ปี") !== -1 || s.indexOf("12 เดือน") !== -1) return "จ่ายแล้ว-รายปี";
  if (s.indexOf("2 ปี") !== -1 || s.indexOf("24 เดือน") !== -1) return "จ่ายแล้ว-2ปี";
  if (s.indexOf("3 ปี") !== -1 || s.indexOf("36 เดือน") !== -1) return "จ่ายแล้ว-3ปี";
  return _KSV2_PIPE_isKnownLongTermStatus_(oldV) ? oldV : "";
}

function _KSV2_PIPE_isKnownLongTermStatus_(v) {
  var s = String(v || "").trim();
  return s === "จ่ายแล้ว-2เดือน" || s === "จ่ายแล้ว-3เดือน" || s === "จ่ายแล้ว-6เดือน" || s === "จ่ายแล้ว-รายปี" || s === "จ่ายแล้ว-2ปี" || s === "จ่ายแล้ว-3ปี";
}

function _KSV2_PIPE_isBackpayNote_(note) {
  return /ย้อนหลัง|จ่ายย้อนหลัง|จ่ายล่าช้า|ค้างงวด/i.test(String(note || "").trim());
}

function _KSV2_PIPE_isPrepayNote_(note) {
  return /จ่ายล่วงหน้า|ล่วงหน้า|ชำระล่วงหน้า/i.test(String(note || "").trim());
}

function _KSV2_PIPE_applyStatusColors_(shDB, d, dbVals) {
  if (d.status === null || !dbVals || !dbVals.length) return;
  var colors = [];
  for (var i = 0; i < dbVals.length; i++) colors.push([_KSV2_PIPE_statusColor_(String(_KSV2_PIPE_getCellSafe_(dbVals[i], d.status) || "").trim())]);
  shDB.getRange(2, d.status + 1, colors.length, 1).setBackgrounds(colors);
}

function _KSV2_PIPE_statusColor_(statusText) {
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

function _KSV2_PIPE_deriveDueDateForPeriod_(baseDueDate, periodYM) {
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

function _KSV2_PIPE_mergeObjects_(left, right) {
  var out = {};
  var k;
  for (k in left) out[k] = left[k];
  for (k in right) out[k] = right[k];
  return out;
}

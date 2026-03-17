/**
 * CORE_PAYMENTS Sync.gs (SAFE REPLACE - SINGLE FILE)
 * Version: COREPAY_SYNC_CLEAN_2026-03-07A
 *
 * Purpose:
 * - Sync from "สรุปบัญชีรับ-จ่าย" -> "CORE_PAYMENTS"
 * - Flexible header detection + column mapping
 * - Plugin-first parsing (COREPAY_RULES.parse OR COREPAY_RULES_apply) then fallback parser
 * - Warnings/Issues log to SYS_COREPAY_WARNINGS (non-blocking)
 * - Ensure schema + readable formatting
 * - IMPORTANT FIX:
 *   1) If source_ref already exists -> UPDATE existing row instead of skip
 *   2) Allow source with only 1 data row
 *   3) Broaden period/unit parsing
 *
 * Public functions:
 * - KSv2_COREPAY_syncSummaryToCorePayments()
 * - KSv2_COREPAY_forceRebuildIndex()
 */

// ------------------------------
// CONFIG (NO CONFLICT)
// ------------------------------
var KS_COREPAY_CFG = (typeof KS_COREPAY_CFG !== 'undefined' && KS_COREPAY_CFG)
  ? KS_COREPAY_CFG
  : {
      SHEET_SOURCE: 'สรุปบัญชีรับ-จ่าย',
      SHEET_TARGET: 'CORE_PAYMENTS',
      SHEET_WARNINGS: 'SYS_COREPAY_WARNINGS',

      SOURCE_SCAN_MAX_ROWS: 5000,
      HEADER_SCAN_ROWS: 80,

      TARGET_HEADERS: [
        'payment_id','contract_id','unit_id','tenant_id','agent_id','period_ym',
        'due_date','paid_date','amount_paid','payment_method','penalty_amount',
        'payment_type','note','source_sheet','source_row','source_ref','ingested_at'
      ]
    };

// =====================================================
// PUBLIC: MAIN SYNC
// =====================================================
function KSv2_COREPAY_syncSummaryToCorePayments(options) {
  if (typeof KSv2_PAYMENT_syncSummaryToCorePayments_ === "function") {
    return KSv2_PAYMENT_syncSummaryToCorePayments_(options || {});
  }

  throw new Error("KSv2_PAYMENT_syncSummaryToCorePayments_ is missing");
}

// =====================================================
// PUBLIC: FORCE REBUILD (CLEAR DATA ROWS THEN RESYNC)
// =====================================================
function KSv2_COREPAY_forceRebuildIndex() {
  var ss = SpreadsheetApp.getActive();
  var tgt = ss.getSheetByName(KS_COREPAY_CFG.SHEET_TARGET);
  if (!tgt) throw new Error('ไม่พบชีทปลายทาง: ' + KS_COREPAY_CFG.SHEET_TARGET);

  _KSv2_COREPAY_ensureTargetSchemaAndFormat_(tgt);

  var lastRow = tgt.getLastRow();
  if (lastRow >= 2) {
    tgt.getRange(2, 1, lastRow - 1, tgt.getLastColumn()).clearContent();
  }

  KSv2_COREPAY_syncSummaryToCorePayments();
}

// =====================================================
// PARSER: plugin-first then fallback
// =====================================================
function _KSv2_COREPAY_parseWithPluginOrFallback_(descRaw, ymCell, group, ctx) {
  try {
    if (typeof COREPAY_RULES !== 'undefined' && COREPAY_RULES && typeof COREPAY_RULES.parse === 'function') {
      var r1 = COREPAY_RULES.parse(descRaw);

      var note1 = '';
      var tag = (r1 && r1.tag) ? String(r1.tag).toUpperCase() : '';
      if (tag === 'CURRENT') note1 = 'งวดปัจจุบัน';
      else if (tag === 'BACKPAY') note1 = 'ย้อนหลัง';
      else if (tag === 'PREPAY') note1 = 'ล่วงหน้า';

      if (group && note1) note1 = note1 + ' | ' + group;
      else if (group && !note1) note1 = group;

      _KSv2_COREPAY_logIssuesFromPlugin_(ctx, descRaw, r1);

      var pluginParsed = {
        unit_id: (r1 && r1.unit_id) ? String(r1.unit_id).trim() : '',
        period_ym: (r1 && r1.period_ym) ? String(r1.period_ym).trim() : '',
        payment_type: (r1 && r1.payment_type) ? String(r1.payment_type).trim() : 'OTHER',
        note: note1
      };

      var needUnitFill = !pluginParsed.unit_id;
      var needPeriodFill = !pluginParsed.period_ym;
      if (needUnitFill || needPeriodFill) {
        var fallbackParsed = _KSv2_COREPAY_parseFallback_(descRaw, ymCell, group);
        if (needUnitFill && fallbackParsed.unit_id) {
          pluginParsed.unit_id = fallbackParsed.unit_id;
        }
        if (needPeriodFill && fallbackParsed.period_ym) {
          pluginParsed.period_ym = fallbackParsed.period_ym;
        }
      }

      return pluginParsed;
    }
  } catch (e1) {}

  try {
    if (typeof COREPAY_RULES_apply === 'function') {
      var r2 = COREPAY_RULES_apply(descRaw, ctx || {});
      return {
        unit_id: (r2 && r2.unit) ? String(r2.unit).trim() : '',
        period_ym: (r2 && r2.period) ? String(r2.period).trim() : '',
        payment_type: (r2 && r2.type) ? String(r2.type).trim() : 'OTHER',
        note: (r2 && r2.noteNormalized) ? String(r2.noteNormalized).trim() : ''
      };
    }
  } catch (e2) {}

  return _KSv2_COREPAY_parseFallback_(descRaw, ymCell, group);
}

// ------------------------------
// FALLBACK PARSER (flexible)
// ------------------------------
function _KSv2_COREPAY_parseFallback_(descRaw, ymCell, group) {
  var s = _KSv2_COREPAY_normText_(descRaw);

  var unit = _KSv2_COREPAY_extractUnitId_(s);
  var period = _KSv2_COREPAY_extractPeriodYM_(s) || _KSv2_COREPAY_normalizeYM_(ymCell) || '';

  var isRent = /(ค่าเช่า|ค่าเช่าห้อง|เช่า|rent|rental|lease)/i.test(s);
  var isDeposit = /(เงินประกัน|ค่าประกัน|มัดจำ|ค่ามัดจำ|เงินมัดจำ|ประกันห้อง|ค่าประกันห้อง)/i.test(s);

  var type = 'OTHER';
  if (isDeposit) type = 'DEPOSIT';
  else if (isRent) type = 'RENT';

  var tagCurrent = /(จ่ายงวดนี้|งวดนี้|งวดปัจจุบัน|จ่ายงวดปัจจุบัน)/i.test(s);
  var tagBack = /(ย้อนหลัง|จ่ายล่าช้า|ค้างงวด)/i.test(s);
  var tagPre = /(ล่วงหน้า|จ่ายล่วงหน้า|งวดล่วงหน้า|จ่ายงวดล่วงหน้า|จ่ายงล่วงหน้า)/i.test(s);

  var note = '';
  if (tagCurrent) note = ('งวดปัจจุบัน ' + period).trim();
  else if (tagBack) note = ('ย้อนหลัง ' + period).trim();
  else if (tagPre) note = ('ล่วงหน้า ' + period).trim();
  else if (period) note = ('งวด ' + period).trim();

  if (group && note) note = note + ' | ' + group;
  else if (group && !note) note = group;

  return {
    unit_id: unit,
    period_ym: period,
    payment_type: type,
    note: note
  };
}

// =====================================================
// SOURCE TABLE READER
// =====================================================
function _KSv2_COREPAY_readSourceTable_(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2) {
    return { rows: [], map: { date: 0, desc: 1, amount: 2, group: null, ym: null, rowNo: 0 } };
  }

  var maxRows = Math.min(lastRow, KS_COREPAY_CFG.SOURCE_SCAN_MAX_ROWS);
  var maxCols = Math.min(lastCol, 60);

  var scanRows = Math.min(maxRows, KS_COREPAY_CFG.HEADER_SCAN_ROWS);
  var headVals = sheet.getRange(1, 1, scanRows, maxCols).getValues();

  var headerRowIndex = -1;
  for (var r = 0; r < headVals.length; r++) {
    var row = headVals[r].map(function(x){ return _KSv2_COREPAY_normText_(String(x || '')); });
    var joined = row.join('|');
    var okDesc = (joined.indexOf('ชื่อรายการ') !== -1) || (joined.indexOf('รายการ') !== -1) || (joined.indexOf('รายละเอียด') !== -1);
    var okAmt  = (joined.indexOf('จำนวนเงิน') !== -1) || (joined.indexOf('ยอด') !== -1) || (joined.indexOf('amount') !== -1) || (joined.indexOf('รายรับ') !== -1) || (joined.indexOf('รายจ่าย') !== -1);
    var okDate = (joined.indexOf('วันที่') !== -1) || (joined.indexOf('date') !== -1);

    if (okDesc && okAmt && okDate) {
      headerRowIndex = r;
      break;
    }
  }

  if (headerRowIndex === -1) headerRowIndex = 0;

  var header = headVals[headerRowIndex].map(function(v){ return _KSv2_COREPAY_normText_(String(v || '')); });

  var idxDate = _KSv2_COREPAY_findColContains_(header, ['วันที่', 'date']);
  var idxDesc = _KSv2_COREPAY_findColContains_(header, ['ชื่อรายการ', 'รายการ', 'รายละเอียด', 'description', 'desc']);
  var idxAmount = _KSv2_COREPAY_findColContains_(header, ['จำนวนเงิน', 'ยอด', 'amount', 'รายรับ', 'รายจ่าย']);
  var idxGroup = _KSv2_COREPAY_findColContains_(header, ['กลุ่ม', 'หมวด', 'category', 'group'], true);
  var idxYM = _KSv2_COREPAY_findColContains_(header, ['year-month', 'ym', 'งวด', 'เดือน', 'period'], true);

  if (idxDate === null || idxDesc === null || idxAmount === null) {
    throw new Error('หา column ไม่เจอ: ต้องมีอย่างน้อย (วันที่, ชื่อรายการ/รายการ, จำนวนเงิน) ใน "' + KS_COREPAY_CFG.SHEET_SOURCE + '"');
  }

  var dataStartRow = headerRowIndex + 1; // 0-based header idx -> 1-based row
  var dataRowsCount = maxRows - dataStartRow;
  if (dataRowsCount <= 0) {
    return {
      rows: [],
      map: { date: idxDate, desc: idxDesc, amount: idxAmount, group: idxGroup, ym: idxYM, rowNo: maxCols }
    };
  }

  var values = sheet.getRange(dataStartRow + 1, 1, dataRowsCount, maxCols).getValues();

  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var rowVals = values[i];
    var hasAny = rowVals.some(function(v){ return _KSv2_COREPAY_normText_(String(v || '')) !== ''; });
    if (!hasAny) continue;

    var absRowNo = (dataStartRow + 1) + i;
    var copy = rowVals.slice();
    copy.push(absRowNo);
    rows.push(copy);
  }

  return {
    rows: rows,
    map: {
      date: idxDate,
      desc: idxDesc,
      amount: idxAmount,
      group: idxGroup,
      ym: idxYM,
      rowNo: maxCols
    }
  };
}

function _KSv2_COREPAY_findColContains_(headerNorm, keywords, optional) {
  for (var i = 0; i < headerNorm.length; i++) {
    var h = String(headerNorm[i] || '').toLowerCase();
    for (var k = 0; k < keywords.length; k++) {
      var kw = String(keywords[k] || '').toLowerCase();
      if (kw && h.indexOf(kw) !== -1) return i;
    }
  }
  return optional ? null : null;
}

// =====================================================
// TARGET SCHEMA + FORMAT
// =====================================================
function _KSv2_COREPAY_ensureTargetSchemaAndFormat_(tgt) {
  var headers = KS_COREPAY_CFG.TARGET_HEADERS;

  var current = tgt.getRange(1, 1, 1, headers.length).getValues()[0];
  var mismatch = false;
  for (var i = 0; i < headers.length; i++) {
    if (String(current[i] || '').trim() !== headers[i]) { mismatch = true; break; }
  }
  if (mismatch) {
    tgt.getRange(1, 1, 1, headers.length).setValues([headers]);
  }

  tgt.setFrozenRows(1);
  var hr = tgt.getRange(1, 1, 1, headers.length);
  hr.setFontWeight('bold')
    .setBackground('#d9ead3')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setWrap(true);

  try {
    if (!tgt.getFilter()) {
      var rng = tgt.getRange(1, 1, Math.max(2, tgt.getLastRow()), headers.length);
      rng.createFilter();
    }
  } catch (e) {}

  var widths = [
    180,140,90,110,110,90,100,100,120,140,120,110,320,130,90,240,170
  ];
  for (var c = 0; c < widths.length; c++) {
    tgt.setColumnWidth(c + 1, widths[c]);
  }

  var lr = tgt.getLastRow();
  var dataRows = Math.max(1, lr - 1);

  tgt.getRange(2, 8, dataRows, 1).setNumberFormat('yyyy-mm-dd');
  tgt.getRange(2, 9, dataRows, 1).setNumberFormat('#,##0.00');
}

function _KSv2_COREPAY_applyRowFormats_(tgt, startRow, numRows) {
  var cols = KS_COREPAY_CFG.TARGET_HEADERS.length;
  var range = tgt.getRange(startRow, 1, numRows, cols);
  range.setVerticalAlignment('middle').setFontSize(10).setWrap(true);

  tgt.getRange(startRow, 3, numRows, 1).setHorizontalAlignment('center');
  tgt.getRange(startRow, 6, numRows, 1).setHorizontalAlignment('center');
  tgt.getRange(startRow, 9, numRows, 1).setHorizontalAlignment('right');
  tgt.getRange(startRow, 12, numRows, 1).setHorizontalAlignment('center');
}

function _KSv2_COREPAY_applyUpdates_(tgt, updates) {
  if (!updates || !updates.length) return;
  for (var i = 0; i < updates.length; i++) {
    var u = updates[i];
    var rowNo = u.rowNo;
    var vals = u.values.slice();

    var oldPaymentId = String(tgt.getRange(rowNo, 1).getValue() || '').trim();
    if (oldPaymentId) {
      vals[0] = oldPaymentId;
    } else if (!vals[0]) {
      vals[0] = 'PAY-' + Utilities.getUuid().slice(0, 8) + '-' + (Date.now().toString().slice(-6));
    }

    tgt.getRange(rowNo, 1, 1, vals.length).setValues([vals]);
    _KSv2_COREPAY_applyRowFormats_(tgt, rowNo, 1);
  }
}

// =====================================================
// DEDUPE INDEX
// =====================================================
function _KSv2_COREPAY_buildExistingRefIndex_(tgt) {
  var index = {};
  var lastRow = tgt.getLastRow();
  if (lastRow < 2) return index;

  var vals = tgt.getRange(2, 1, lastRow - 1, tgt.getLastColumn()).getValues();
  for (var i = 0; i < vals.length; i++) {
    var sourceRef = String(vals[i][15] || '').trim(); // col 16
    if (sourceRef) {
      index[sourceRef] = i + 2; // actual sheet row
    }
  }
  return index;
}

function _KSv2_COREPAY_makeSourceRef_(sourceSheet, srcRowNo, descRaw, amount, unitId, periodYM, paymentType) {
  var base = [
    sourceSheet,
    String(srcRowNo || ''),
    _KSv2_COREPAY_hashLite_(String(descRaw || '').trim()),
    String(amount || ''),
    String(unitId || ''),
    String(periodYM || ''),
    String(paymentType || '')
  ].join('|');
  return 'SRC-' + _KSv2_COREPAY_hashLite_(base);
}

function _KSv2_COREPAY_hashLite_(s) {
  var h = 0;
  s = String(s || '');
  for (var i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return h.toString(16);
}

// =====================================================
// WARNINGS SHEET
// =====================================================
function _KSv2_COREPAY_ensureWarningsSheet_() {
  var ss = SpreadsheetApp.getActive();
  var name = KS_COREPAY_CFG.SHEET_WARNINGS || 'SYS_COREPAY_WARNINGS';
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);

  var headers = ['ts','code','severity','source_sheet','source_row','desc_raw','detail'];
  var cur = sh.getRange(1, 1, 1, headers.length).getValues()[0];
  var need = false;
  for (var i = 0; i < headers.length; i++) {
    if (String(cur[i] || '').trim() !== headers[i]) { need = true; break; }
  }
  if (need) sh.getRange(1, 1, 1, headers.length).setValues([headers]);

  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#fff2cc');

  sh.setColumnWidth(1, 170);
  sh.setColumnWidth(2, 160);
  sh.setColumnWidth(3, 90);
  sh.setColumnWidth(4, 160);
  sh.setColumnWidth(5, 90);
  sh.setColumnWidth(6, 420);
  sh.setColumnWidth(7, 420);

  return sh;
}

function _KSv2_COREPAY_makeWarnRow_(o) {
  return [
    new Date().toISOString(),
    o.code || '',
    o.severity || 'WARN',
    o.sourceSheet || '',
    o.sourceRow || '',
    o.descRaw || '',
    o.detail || ''
  ];
}

function _KSv2_COREPAY_appendWarnings_(warnSheet, warnRows) {
  if (!warnRows || warnRows.length === 0) return;
  var start = warnSheet.getLastRow() + 1;
  warnSheet.getRange(start, 1, warnRows.length, warnRows[0].length).setValues(warnRows);
}

function _KSv2_COREPAY_logIssuesFromPlugin_(ctx, rawText, pluginResult) {
  try {
    if (!pluginResult) return;
    var warns = pluginResult.warnings || [];
    var errs = pluginResult.errors || [];
    if ((!warns || !warns.length) && (!errs || !errs.length)) return;

    var warnSheet = _KSv2_COREPAY_ensureWarningsSheet_();
    var srcSheet = (ctx && ctx.sourceSheet) ? ctx.sourceSheet : '';
    var srcRow = (ctx && ctx.sourceRow) ? ctx.sourceRow : '';

    var lines = [];
    if (errs && errs.length) lines.push('ERROR: ' + errs.join(' | '));
    if (warns && warns.length) lines.push('WARN: ' + warns.join(' | '));

    _KSv2_COREPAY_appendWarnings_(warnSheet, [
      _KSv2_COREPAY_makeWarnRow_({
        code: (errs && errs.length) ? 'E_PLUGIN' : 'W_PLUGIN',
        severity: (errs && errs.length) ? 'ERROR' : 'WARN',
        sourceSheet: srcSheet,
        sourceRow: srcRow,
        descRaw: rawText,
        detail: lines.join(' || ')
      })
    ]);
  } catch (e) {}
}

// =====================================================
// OPTIONAL: CORE_UNITS index
// =====================================================
function _KSv2_COREPAY_tryLoadUnitsIndex_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName('CORE_UNITS');
  if (!sh) return null;

  var lastRow = sh.getLastRow();
  if (lastRow < 2) return null;

  var vals = sh.getRange(2, 1, lastRow - 1, 1).getValues();
  var set = new Set();
  for (var i = 0; i < vals.length; i++) {
    var v = String(vals[i][0] || '').trim().toUpperCase();
    if (v) set.add(v);
  }
  return set;
}

// =====================================================
// HELPERS
// =====================================================
function _KSv2_COREPAY_normText_(s) {
  return String(s || '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function _KSv2_COREPAY_extractUnitId_(s) {
  s = String(s || '');

  var m = s.match(/(?:\b|ห้อง|ห้อง\s*|ค่าเช่า|ค่าเช่าห้อง|ประกันห้อง)\s*(M)\s*[-]?\s*(\d{1,5})\b/i);
  if (m) return (m[1] + m[2]).replace(/\s+/g, '').toUpperCase();

  m = s.match(/\b(M)\s*[-]?\s*(\d{1,5})\b/i);
  if (m) return (m[1] + m[2]).replace(/\s+/g, '').toUpperCase();

  return '';
}

function _KSv2_COREPAY_extractPeriodYM_(s) {
  s = String(s || '');

  var m = s.match(/งวด\s*[:：]?\s*\(?\s*(20\d{2})\s*[-\/]\s*(\d{1,2})\s*\)?/i);
  if (m) return m[1] + '-' + ('0' + parseInt(m[2], 10)).slice(-2);

  m = s.match(/งวด\s*[:：]?\s*\(?\s*(20\d{2})(\d{2})\s*\)?/i);
  if (m) return m[1] + '-' + m[2];

  m = s.match(/\b(20\d{2})\s*[-\/]\s*(\d{1,2})\b/);
  if (m) return m[1] + '-' + ('0' + parseInt(m[2], 10)).slice(-2);

  m = s.match(/\b(\d{1,2})\s*[-\/]\s*(20\d{2})\b/);
  if (m) return m[2] + '-' + ('0' + parseInt(m[1], 10)).slice(-2);

  return '';
}

function _KSv2_COREPAY_normalizeYM_(ym) {
  var s = _KSv2_COREPAY_normText_(ym);
  if (!s) return '';

  var m = s.match(/(20\d{2})\s*[-\/]\s*(\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + parseInt(m[2], 10)).slice(-2);

  m = s.match(/(\d{1,2})\s*[-\/]\s*(20\d{2})/);
  if (m) return m[2] + '-' + ('0' + parseInt(m[1], 10)).slice(-2);

  m = s.match(/\b(20\d{2})(\d{2})\b/);
  if (m) return m[1] + '-' + m[2];

  return '';
}

function _KSv2_COREPAY_toNumber_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') return v;
  var s = String(v).replace(/,/g, '').trim();
  if (!s) return '';
  var n = parseFloat(s);
  return isNaN(n) ? '' : n;
}

function _KSv2_COREPAY_toDate_(v) {
  if (!v) return null;
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) return v;

  var s = String(v).trim();

  var m1 = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m1) {
    var d = parseInt(m1[1], 10);
    var mo = parseInt(m1[2], 10) - 1;
    var y = parseInt(m1[3], 10);
    var dt = new Date(y, mo, d);
    return isNaN(dt.getTime()) ? null : dt;
  }

  var m2 = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m2) {
    var yy = parseInt(m2[1], 10);
    var mm = parseInt(m2[2], 10) - 1;
    var dd = parseInt(m2[3], 10);
    var dt2 = new Date(yy, mm, dd);
    return isNaN(dt2.getTime()) ? null : dt2;
  }

  var dt3 = new Date(s);
  return isNaN(dt3.getTime()) ? null : dt3;
}

function _KSv2_COREPAY_fmtDate_(d) {
  var yyyy = d.getFullYear();
  var mm = ('0' + (d.getMonth() + 1)).slice(-2);
  var dd = ('0' + d.getDate()).slice(-2);
  return yyyy + '-' + mm + '-' + dd;
}

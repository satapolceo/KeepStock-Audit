/**
 * OCW_DB_RentTablesInstaller_LOCKED.gs (SAFE REPLACE - FULL FILE)
 * Version: OCW_DB_RENT_TABLES_LOCKED_2026-02-10G
 *
 * FIX (Locked Target):
 * - Force write to specific Spreadsheet ID provided by boss
 * - Write BOTH tables into the SAME sheet: "ค่าเช่าโกดัง"
 *
 * IMPORTANT:
 * - NO onOpen()
 * - NO MERGE
 * - Return {ok, action, data, error}
 */

const OCW_RENT_LOCKED = {
  SPREADSHEET_ID: "10mfDztixpBPzOHuXX7Qz8SgVAKllxnRf252PlfvZVFM",
  SHEET_NAME: "ค่าเช่าโกดัง",

  // Sizes per boss
  SIZES: [8, 16, 35, 40, 60, 80, 90, 120, 180, 200, 240],

  // Lump-sum rate (บาท/ตร.ม./เดือน) -> total = rate * sqm * months
  LUMP_RATE_PSM: {
    "2 เดือน": 120, // 2 เดือน = 1 เดือน (ตามที่บอสสั่ง)
    "3 เดือน": 105,
    "6 เดือน": 99,
    "1 ปี": 89,
    "2 ปี": 79,
    "3 ปี": 69,
  },

  // Monthly-longterm rate (บาท/ตร.ม./เดือน) -> per month = rate * sqm
  MONTHLY_RATE_PSM: {
    "1 เดือน": 120,
    "2 เดือน": 120, // 2 เดือน = 1 เดือน (ตามที่บอสสั่ง)
    "3 เดือน": 115,
    "6 เดือน": 110,
    "1 ปี": 99,
    "2 ปี": 89,
    "3 ปี": 79,
  },

  TERM_MONTHS: {
    "1 เดือน": 1,
    "2 เดือน": 2,
    "3 เดือน": 3,
    "6 เดือน": 6,
    "1 ปี": 12,
    "2 ปี": 24,
    "3 ปี": 36,
  },

  DEPOSIT_BY_TERM: {
    "1 เดือน": 1000,
    "2 เดือน": 1000,
    "3 เดือน": 1000,
    "6 เดือน": 1000,
    "1 ปี": 1000,
    "2 ปี": 2000,
    "3 ปี": 3000,
  },

  // Layout rows
  TITLE_ROW: 1,
  NOTE_ROW_1: 2,
  NOTE_ROW_2: 3,
  SECTION_ROW: 6,
  HEADER_ROW: 8,
  DATA_START_ROW: 9,
};

// ===============================
// RESPONSE CONTRACT
// ===============================
function OCW__respOk(action, data) {
  return { ok: true, action: String(action || "OK"), data: data || {}, error: null };
}
function OCW__respErr(action, code, message, details) {
  return {
    ok: false,
    action: String(action || "ERROR"),
    data: null,
    error: { code: String(code || "ERR"), message: String(message || "Error"), details: details || {} }
  };
}

// ===============================
// PUBLIC: LOCKED INSTALL (RUN THIS)
// ===============================
function OCW_DB_RentTables_install_LOCKED_20260210() {
  const ACTION = "rent_tables_install_locked_single_sheet";
  try {
    const ss = SpreadsheetApp.openById(OCW_RENT_LOCKED.SPREADSHEET_ID);

    let sh = ss.getSheetByName(OCW_RENT_LOCKED.SHEET_NAME);
    if (!sh) sh = ss.insertSheet(OCW_RENT_LOCKED.SHEET_NAME);

    // HARD MARK (must change if truly writing to this file)
    sh.getRange("A1").setValue("OCW LOCKED WRITE OK @ " + new Date().toISOString());

    // Reset ONLY this sheet
    sh.clear({ contentsOnly: true });
    sh.clearFormats();
    sh.setFrozenRows(0);
    sh.setFrozenColumns(0);

    // Build tables in same sheet
    OCW__buildSingleSheet_(sh);

    SpreadsheetApp.flush();
    return OCW__respOk(ACTION, {
      spreadsheetId: OCW_RENT_LOCKED.SPREADSHEET_ID,
      sheet: OCW_RENT_LOCKED.SHEET_NAME
    });
  } catch (e) {
    return OCW__respErr(
      ACTION,
      "RENT_INSTALL_LOCKED_FAIL",
      e && e.message ? e.message : String(e),
      { stack: e && e.stack ? e.stack : "" }
    );
  }
}

// ===============================
// INTERNAL: BUILD SHEET
// ===============================
function OCW__buildSingleSheet_(sh) {
  const cfg = OCW_RENT_LOCKED;
  const sizes = cfg.SIZES;

  // Column widths A..P
  sh.setColumnWidth(1, 140);
  for (let c = 2; c <= 16; c++) sh.setColumnWidth(c, 110);

  // Title + notes (no merge)
  sh.getRange(cfg.TITLE_ROW, 1).setValue("ฐานข้อมูลค่าเช่าโกดัง (OCW v2 — single sheet) (ใช้เป็นฐานให้ DB คำนวณอัตโนมัติ)");
  sh.getRange(cfg.NOTE_ROW_1, 1).setValue("มี 2 รูปแบบ: (1) จ่ายเงินก้อน/ครั้งเดียว  (2) จ่ายรายเดือนแต่ทำสัญญาระยะยาว");
  sh.getRange(cfg.NOTE_ROW_2, 1).setValue("หมายเหตุ: ตารางนี้ไม่ใช้ MERGE เพื่อลด error และให้ดึงข้อมูลได้เสถียร");

  sh.getRange("A1:P1").setFontWeight("bold").setFontSize(12).setBackground("#d9e8ff");
  sh.getRange("A2:P3").setBackground("#f5f7fb");

  // Section headers
  sh.getRange(cfg.SECTION_ROW, 1).setValue("1) จ่ายเงินก้อน (ครั้งเดียว) — ยอดรวมทั้งสัญญา");
  sh.getRange(cfg.SECTION_ROW, 8).setValue("2) จ่ายรายเดือน (ทำสัญญาระยะยาว) — บาท/เดือน");
  sh.getRange("A6:G6").setFontWeight("bold").setBackground("#ffe699");
  sh.getRange("H6:P6").setFontWeight("bold").setBackground("#f8cbad");

  // Headers row
  const leftHeaders  = ["ขนาด(ตร.ม.)", "2 เดือน", "3 เดือน", "6 เดือน", "1 ปี", "2 ปี", "3 ปี"];
  const rightHeaders = ["ขนาด(ตร.ม.)", "1 เดือน", "2 เดือน", "3 เดือน", "6 เดือน", "1 ปี", "2 ปี", "3 ปี", "เงินประกัน (บาท)"];

  sh.getRange(cfg.HEADER_ROW, 1, 1, leftHeaders.length).setValues([leftHeaders]);
  sh.getRange(cfg.HEADER_ROW, 8, 1, rightHeaders.length).setValues([rightHeaders]);

  sh.getRange("A8:G8").setFontWeight("bold").setBackground("#fff2cc");
  sh.getRange("H8:P8").setFontWeight("bold").setBackground("#fce4d6");

  // Sizes rows
  for (let i = 0; i < sizes.length; i++) {
    const r = cfg.DATA_START_ROW + i;
    sh.getRange(r, 1).setValue(sizes[i]); // A
    sh.getRange(r, 8).setValue(sizes[i]); // H
  }

  // Left totals (lump-sum)
  const leftTerms = ["2 เดือน","3 เดือน","6 เดือน","1 ปี","2 ปี","3 ปี"];
  const leftCols  = { "2 เดือน":2, "3 เดือน":3, "6 เดือน":4, "1 ปี":5, "2 ปี":6, "3 ปี":7 };

  for (let i = 0; i < sizes.length; i++) {
    const r = cfg.DATA_START_ROW + i;
    const sqm = sizes[i];
    for (const term of leftTerms) {
      const rate = cfg.LUMP_RATE_PSM[term];
      const months = cfg.TERM_MONTHS[term];
      sh.getRange(r, leftCols[term]).setValue(Math.round(rate * sqm * months));
    }
  }

  // Right monthly per-month + deposit
  const rightTerms = ["1 เดือน","2 เดือน","3 เดือน","6 เดือน","1 ปี","2 ปี","3 ปี"];
  const rightCols  = { "1 เดือน":9, "2 เดือน":10, "3 เดือน":11, "6 เดือน":12, "1 ปี":13, "2 ปี":14, "3 ปี":15 };

  for (let i = 0; i < sizes.length; i++) {
    const r = cfg.DATA_START_ROW + i;
    const sqm = sizes[i];

    for (const term of rightTerms) {
      const rate = cfg.MONTHLY_RATE_PSM[term];
      sh.getRange(r, rightCols[term]).setValue(Math.round(rate * sqm));
    }

    // Display deposit column (show 1 ปี baseline like screenshot: 1,000)
    sh.getRange(r, 16).setValue(cfg.DEPOSIT_BY_TERM["1 ปี"]);
  }

  // Borders + number formats + zebra
  const lastRow = cfg.DATA_START_ROW + sizes.length - 1;

  sh.getRange(`A8:G${lastRow}`).setBorder(true,true,true,true,true,true);
  sh.getRange(`H8:P${lastRow}`).setBorder(true,true,true,true,true,true);

  sh.getRange(`B9:G${lastRow}`).setNumberFormat("#,##0");
  sh.getRange(`I9:P${lastRow}`).setNumberFormat("#,##0");

  for (let r = cfg.DATA_START_ROW; r <= lastRow; r++) {
    const idx = r - cfg.DATA_START_ROW;
    if (idx % 2 === 1) {
      sh.getRange(r, 1, 1, 7).setBackground("#f7fbff");
      sh.getRange(r, 8, 1, 9).setBackground("#fff7f0");
    }
  }

  sh.setFrozenRows(cfg.HEADER_ROW);
  sh.getRange(`A8:P${lastRow}`).setVerticalAlignment("middle");
  sh.getRange(`A8:A${lastRow}`).setHorizontalAlignment("center");
  sh.getRange(`H8:H${lastRow}`).setHorizontalAlignment("center");
}

/**
 * OCW_DB_RentSync.gs (SAFE REPLACE - FULL FILE)
 * Version: OCW_DB_RENTSYNC_2026-02-10B5
 *
 * FIX:
 * - Robust numeric parsing for rent/deposit values (handles "3,960", "3,960 บาท", string formulas)
 * - Do not break early on blank size rows; stop only after blank streak
 *
 * VACANT ONLY writes:
 * - H = monthly rent @ 1 ปี
 * - J = deposit from yellow column in monthly block
 * - AA = H/sqm
 *
 * NO onOpen
 */

const OCW_RENTSYNC_CFG = {
  SHEET_DB: "DB",
  SHEET_RENT: "ค่าเช่าโกดัง",
  SHEET_RUNLOG: "OCW_RunLog",

  VACANT_TENANT_KEY: "ว่าง",
  VACANT_PAYCYCLE_KEY: "ห้องว่าง",

  RENT_TERM: "1 ปี",

  FIX_COL: {
    ROOM: 1,      // A
    SQM: 2,       // B
    TENANT: 3,    // C
    PAYCYCLE: 7,  // G
    RENT: 8,      // H
    DEPOSIT: 10,  // J
    RENT_PSM: 27  // AA
  }
};

function OCW__respOk(action, data) { return { ok:true, action:String(action||"OK"), data:data||{}, error:null }; }
function OCW__respErr(action, code, message, details) {
  return { ok:false, action:String(action||"ERROR"), data:null, error:{ code:String(code||"ERR"), message:String(message||"Error"), details:details||{} } };
}

function OCW_RunLog_append(action, ok, data, error) {
  try {
    const ss = SpreadsheetApp.getActive();
    let sh = ss.getSheetByName(OCW_RENTSYNC_CFG.SHEET_RUNLOG);
    if (!sh) {
      sh = ss.insertSheet(OCW_RENTSYNC_CFG.SHEET_RUNLOG);
      sh.getRange(1,1,1,6).setValues([["ts","action","ok","data_json","error_code","error_message"]]).setFontWeight("bold");
      sh.setFrozenRows(1);
    }
    sh.appendRow([new Date().toISOString(), action, !!ok, JSON.stringify(data||{}), error?.code||"", error?.message||""]);
  } catch(e) {}
}

// ===============================
// PARSERS (robust)
// ===============================
function OCW__toNumberLoose_(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return isNaN(v) ? null : v;

  const s0 = String(v).trim();
  if (!s0) return null;

  // remove commas and common currency text
  const s = s0.replace(/,/g, "").replace(/บาท/g, "").trim();

  // extract first numeric token (supports decimals)
  const m = s.match(/-?\d+(\.\d+)?/);
  if (!m) return null;

  const n = Number(m[0]);
  if (isNaN(n)) return null;
  return n;
}

function OCW__toIntLoose_(v) {
  const n = OCW__toNumberLoose_(v);
  if (n === null) return null;
  const i = Math.round(n);
  return (i > 0) ? i : null;
}

// ===============================
// RENT LOOKUP: MONTHLY block only (anchored at "1 เดือน")
// ===============================
function OCW_RentLookup_buildIndex_MONTHLY_1Y_and_Deposit() {
  const ACTION = "rent_lookup_buildIndex_monthly_1Y_deposit";
  const cfg = OCW_RENTSYNC_CFG;

  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(cfg.SHEET_RENT);
  if (!sh) throw new Error(`ไม่พบชีท: ${cfg.SHEET_RENT}`);

  const maxR = Math.min(sh.getLastRow(), 200);
  const maxC = Math.min(sh.getLastColumn(), 80);
  const grid = sh.getRange(1, 1, maxR, maxC).getValues();

  let headerRow = -1;
  let sizeCol = -1;
  let col1M = -1;
  let col1Y = -1;
  let depositCol = -1;

  for (let r = 0; r < grid.length; r++) {
    const row = grid[r].map(v => String(v || "").trim());

    const idx1M = row.indexOf("1 เดือน");
    if (idx1M < 0) continue;

    // sizeCol = nearest "ขนาด(ตร.ม.)" left of 1 เดือน within 3
    let idxSize = -1;
    for (let c = idx1M - 1; c >= 0 && c >= idx1M - 3; c--) {
      if (row[c] === "ขนาด(ตร.ม.)") { idxSize = c; break; }
    }
    if (idxSize < 0) continue;

    // col1Y = first "1 ปี" right of 1 เดือน
    let idx1Y = -1;
    for (let c = idx1M + 1; c < row.length; c++) {
      if (row[c] === cfg.RENT_TERM) { idx1Y = c; break; }
    }
    if (idx1Y < 0) continue;

    // depositCol = first cell contains "เงินประกัน" right of 1 ปี
    let idxDep = -1;
    for (let c = idx1Y + 1; c < row.length; c++) {
      if (row[c] && row[c].includes("เงินประกัน")) { idxDep = c; break; }
    }
    if (idxDep < 0) continue;

    headerRow = r + 1;
    sizeCol = idxSize + 1;
    col1M = idx1M + 1;
    col1Y = idx1Y + 1;
    depositCol = idxDep + 1;
    break;
  }

  if (headerRow < 0) {
    throw new Error(`หา HEADER ฝั่งรายเดือนไม่เจอ (ต้องมี "ขนาด(ตร.ม.)" ก่อน "1 เดือน" และมี "1 ปี" + "เงินประกัน" ทางขวา)`);
  }

  const dataStart = headerRow + 1;
  const lastRow = sh.getLastRow();
  const n = Math.max(0, lastRow - dataStart + 1);

  const sizes = sh.getRange(dataStart, sizeCol, n, 1).getValues();
  const rents = sh.getRange(dataStart, col1Y, n, 1).getValues();
  const deps  = sh.getRange(dataStart, depositCol, n, 1).getValues();

  const rentMap = {};
  const depMap  = {};

  let blankStreak = 0;
  for (let i = 0; i < n; i++) {
    const sz = OCW__toIntLoose_(sizes[i][0]);

    if (!sz) {
      blankStreak++;
      if (blankStreak >= 8) break; // stop after 8 blanks in a row
      continue;
    }
    blankStreak = 0;

    const rV = OCW__toNumberLoose_(rents[i][0]);
    if (rV !== null && rV > 0) rentMap[sz] = rV;

    const dV = OCW__toNumberLoose_(deps[i][0]);
    if (dV !== null && dV > 0) depMap[sz] = dV;
  }

  OCW_RunLog_append(ACTION, true, {
    headerRow, sizeCol, col1M, col1Y, depositCol,
    rentIdxCount: Object.keys(rentMap).length,
    depIdxCount: Object.keys(depMap).length,
    sample40: { rent: rentMap[40] || null, dep: depMap[40] || null },
    sample8:  { rent: rentMap[8]  || null, dep: depMap[8]  || null }
  }, null);

  return { rentMap, depMap, meta: { headerRow, sizeCol, col1M, col1Y, depositCol } };
}

// ===============================
// DEBUG
// ===============================
function OCW_DB_debugVacantRentAndDepositLink() {
  const ACTION = "db_debug_vacant_rent_deposit_link";
  try {
    const cfg = OCW_RENTSYNC_CFG;
    const ss = SpreadsheetApp.getActive();
    const db = ss.getSheetByName(cfg.SHEET_DB);
    if (!db) return OCW__respErr(ACTION,"DB_SHEET_NOT_FOUND",`ไม่พบชีท: ${cfg.SHEET_DB}`,{});

    const idx = OCW_RentLookup_buildIndex_MONTHLY_1Y_and_Deposit();

    const lastRow = db.getLastRow();
    const scanN = Math.min(lastRow, 250);
    const rows = db.getRange(1,1,scanN,10).getValues(); // A..J

    const hits = [];
    for (let r=2; r<=scanN; r++){
      const tenant = String(rows[r-1][cfg.FIX_COL.TENANT-1]||"").trim();
      const payc   = String(rows[r-1][cfg.FIX_COL.PAYCYCLE-1]||"").trim();
      if (tenant.includes(cfg.VACANT_TENANT_KEY) || payc.includes(cfg.VACANT_PAYCYCLE_KEY)) {
        const sqm = OCW__toIntLoose_(rows[r-1][cfg.FIX_COL.SQM-1]);
        const room = rows[r-1][cfg.FIX_COL.ROOM-1];
        const isVacant = tenant.includes(cfg.VACANT_TENANT_KEY) && payc.includes(cfg.VACANT_PAYCYCLE_KEY);
        hits.push({
          row: r, room, sqm, tenant, payc, isVacant,
          expectedRent_1Y: sqm ? (idx.rentMap[sqm] || null) : null,
          expectedDeposit_1Y: sqm ? (idx.depMap[sqm] || null) : null,
          currentJ: rows[r-1][cfg.FIX_COL.DEPOSIT-1] || ""
        });
        if (hits.length>=8) break;
      }
    }

    const data = {
      fixedCols: cfg.FIX_COL,
      rentTerm: cfg.RENT_TERM,
      lookupMeta: idx.meta,
      rentIdxCount: Object.keys(idx.rentMap).length,
      depIdxCount: Object.keys(idx.depMap).length,
      sampleRows: hits
    };

    OCW_RunLog_append(ACTION,true,data,null);
    return OCW__respOk(ACTION,data);

  } catch(e){
    const err={code:"DEBUG_FAIL",message:e.message||String(e),details:{stack:e.stack||""}};
    OCW_RunLog_append(ACTION,false,null,err);
    return OCW__respErr(ACTION,err.code,err.message,err.details);
  }
}

// ===============================
// APPLY (VACANT ONLY): write H + J + AA
// ===============================
function OCW_DB_applyVacantRentAndDeposit_FORCE_apply() {
  return OCW_DB_applyVacantRentAndDeposit_FORCE_(false);
}
function OCW_DB_applyVacantRentAndDeposit_FORCE_dryRun() {
  return OCW_DB_applyVacantRentAndDeposit_FORCE_(true);
}

function OCW_DB_applyVacantRentAndDeposit_FORCE_(dryRun) {
  const ACTION = dryRun ? "db_apply_vacant_force_rent_deposit_dryrun" : "db_apply_vacant_force_rent_deposit_apply";
  try {
    const cfg = OCW_RENTSYNC_CFG;
    const ss = SpreadsheetApp.getActive();
    const db = ss.getSheetByName(cfg.SHEET_DB);
    if (!db) return OCW__respErr(ACTION,"DB_SHEET_NOT_FOUND",`ไม่พบชีท: ${cfg.SHEET_DB}`,{});

    const idx = OCW_RentLookup_buildIndex_MONTHLY_1Y_and_Deposit();
    const rentMap = idx.rentMap;
    const depMap  = idx.depMap;

    const lastRow = db.getLastRow();
    if (lastRow < 2) return OCW__respOk(ACTION,{updated:0,note:"DB ไม่มีข้อมูล"});

    let updated = 0;
    const sample = [];

    const scan = db.getRange(2,1,lastRow-1,7).getValues(); // A..G
    for (let i=0;i<scan.length;i++){
      const rowNo = 2+i;
      const room = scan[i][cfg.FIX_COL.ROOM-1];
      const sqm = OCW__toIntLoose_(scan[i][cfg.FIX_COL.SQM-1]);
      const tenant = String(scan[i][cfg.FIX_COL.TENANT-1]||"").trim();
      const payc = String(scan[i][cfg.FIX_COL.PAYCYCLE-1]||"").trim();

      const isVacant = tenant.includes(cfg.VACANT_TENANT_KEY) && payc.includes(cfg.VACANT_PAYCYCLE_KEY);
      if (!isVacant || !sqm) continue;

      const monthlyRent = rentMap[sqm];
      const deposit = depMap[sqm];
      if (!monthlyRent || !deposit) continue;

      const rentPsm = Math.round((monthlyRent/sqm)*100)/100;

      if (!dryRun) {
        db.getRange(rowNo, cfg.FIX_COL.RENT).setValue(monthlyRent);     // H
        db.getRange(rowNo, cfg.FIX_COL.DEPOSIT).setValue(deposit);      // J
        db.getRange(rowNo, cfg.FIX_COL.RENT_PSM).setValue(rentPsm);     // AA
      }

      updated++;
      if (sample.length<12) sample.push({row:rowNo, room, sqm, monthlyRent, deposit, rentPsm});
    }

    SpreadsheetApp.flush();
    OCW_RunLog_append(ACTION,true,{updated,dryRun, sample, lookupMeta: idx.meta},null);
    return OCW__respOk(ACTION,{updated,dryRun, sample, lookupMeta: idx.meta});

  } catch(e){
    const err={code:"APPLY_FAIL",message:e.message||String(e),details:{stack:e.stack||""}};
    OCW_RunLog_append(ACTION,false,null,err);
    return OCW__respErr(ACTION,err.code,err.message,err.details);
  }
}

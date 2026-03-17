/**
 * MKT_DB_RentPerSqm_AutoCalc.gs (SAFE REPLACE - FULL FILE)
 * Version: MKT_DB_RENTPSM_2026-02-10A
 *
 * PURPOSE:
 * - Auto-calc DB column "ค่าเช่า/ตรม." (AA) from sheet "ค่าเช่าโกดัง"
 * - Marketing rule: when DB pay_cycle contains "ห้องว่าง" => show rate for (G="ทุก 1 ปี", R="จ่ายรายเดือน")
 * - Block manual edits on "ค่าเช่า/ตรม." with warning + revert
 *
 * IMPORTANT:
 * - This file does NOT handle ROOM_META / MKT_ROOMS_CACHE syncing.
 */

const MKT_DB_RENT_CFG = {
  SHEET_DB: "DB",
  SHEET_RENT_MASTER: "ค่าเช่าโกดัง",

  // DB headers (must match exactly the header texts in row 1)
  DB_HEADERS: {
    ROOM: "ห้อง",
    SQM: "ตรม.", // if your header is "ตร.ม." change here
    TENANT: "ชื่อผู้เช่า",
    PAY_CYCLE: "การจ่ายค่าเช่า (รอบการจ่ายค่าเช่า)", // column G in your DB
    CONTRACT_TYPE: "ประเภทสัญญา", // column R in your DB
    RENT_PER_SQM: "ค่าเช่า/ตรม." // column AA in your DB
  },

  VACANT_TOKEN: "ห้องว่าง",
  VACANT_MARKETING_PAY_CYCLE: "ทุก 1 ปี",
  VACANT_MARKETING_CONTRACT_TYPE: "จ่ายรายเดือน",

  // Rent Master "Rates" table headers (will be created by installer in file#2)
  RATE_HEADERS: {
    SQM: "size_sqm",
    PAY_CYCLE: "pay_cycle",
    CONTRACT_TYPE: "contract_type",
    RENT_PER_SQM: "rent_per_sqm_per_month"
  },

  TOAST_TITLE: "KeepStock • ค่าเช่า",
};

// ===============================
// INSTALL / UNINSTALL
// ===============================
function MKT_DB_RentPerSqm_install() {
  const ss = SpreadsheetApp.getActive();
  _MKT_DB_RentPerSqm_removeTriggers_();

  // Installable triggers (required to get oldValue reliably & run with permissions)
  ScriptApp.newTrigger("MKT_DB_RentPerSqm_onEdit")
    .forSpreadsheet(ss)
    .onEdit()
    .create();

  ScriptApp.newTrigger("MKT_DB_RentPerSqm_onChange")
    .forSpreadsheet(ss)
    .onChange()
    .create();

  SpreadsheetApp.getActive().toast("ติดตั้ง Trigger สำเร็จ ✅", MKT_DB_RENT_CFG.TOAST_TITLE, 5);
}

function MKT_DB_RentPerSqm_uninstall() {
  _MKT_DB_RentPerSqm_removeTriggers_();
  SpreadsheetApp.getActive().toast("ถอด Trigger แล้ว ✅", MKT_DB_RENT_CFG.TOAST_TITLE, 5);
}

function _MKT_DB_RentPerSqm_removeTriggers_() {
  const ssId = SpreadsheetApp.getActive().getId();
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(t => {
    const fn = t.getHandlerFunction();
    const isMine = (fn === "MKT_DB_RentPerSqm_onEdit" || fn === "MKT_DB_RentPerSqm_onChange");
    if (isMine) ScriptApp.deleteTrigger(t);
  });
}

// ===============================
// TRIGGERS
// ===============================
function MKT_DB_RentPerSqm_onEdit(e) {
  try {
    if (!e || !e.range) return;

    const sh = e.range.getSheet();
    if (sh.getName() !== MKT_DB_RENT_CFG.SHEET_DB) return;

    const db = _MKT_getDbContext_();
    if (!db.ok) return;

    const row = e.range.getRow();
    const col = e.range.getColumn();
    if (row < 2) return;

    // If user edits RENT_PER_SQM column => revert + warning
    if (col === db.col.RENT_PER_SQM) {
      const oldVal = (e.oldValue !== undefined) ? e.oldValue : _MKT_calcRentPerSqmForRow_(row);
      sh.getRange(row, col).setValue(oldVal === null ? "" : oldVal);
      SpreadsheetApp.getActive().toast("ห้ามแก้ไขคอลัมน์ 'ค่าเช่า/ตรม.'\nให้ไปแก้ที่ชีท 'ค่าเช่าโกดัง' เท่านั้น", MKT_DB_RENT_CFG.TOAST_TITLE, 6);
      return;
    }

    // If edit touches relevant columns, recalc
    const relevantCols = [
      db.col.ROOM, db.col.SQM, db.col.TENANT, db.col.PAY_CYCLE, db.col.CONTRACT_TYPE
    ].filter(Boolean);

    if (relevantCols.indexOf(col) !== -1) {
      _MKT_applyRentPerSqmToRow_(row);
    }

  } catch (err) {
    // keep silent
  }
}

function MKT_DB_RentPerSqm_onChange(e) {
  try {
    if (!e) return;
    // When inserting rows or structural changes, we do a light rescan for recent rows
    // to ensure newly added DB rooms get computed once values exist.
    const ss = SpreadsheetApp.getActive();
    const sh = ss.getSheetByName(MKT_DB_RENT_CFG.SHEET_DB);
    if (!sh) return;

    const db = _MKT_getDbContext_();
    if (!db.ok) return;

    // scan last 50 rows only (fast)
    const lastRow = sh.getLastRow();
    const start = Math.max(2, lastRow - 50);
    for (let r = start; r <= lastRow; r++) {
      _MKT_applyRentPerSqmToRow_(r);
    }

  } catch (err) {
    // keep silent
  }
}

// ===============================
// CORE: APPLY + CALC
// ===============================
function _MKT_applyRentPerSqmToRow_(row) {
  const ctx = _MKT_getDbContext_();
  if (!ctx.ok) return;

  const sh = ctx.sh;
  const val = _MKT_calcRentPerSqmForRow_(row);

  // Write only if computed (or blank when not computable)
  sh.getRange(row, ctx.col.RENT_PER_SQM).setValue(val === null ? "" : val);
}

function _MKT_calcRentPerSqmForRow_(row) {
  const ctx = _MKT_getDbContext_();
  if (!ctx.ok) return null;

  const sh = ctx.sh;
  const room = _s_(sh.getRange(row, ctx.col.ROOM).getValue());
  if (!room) return null;

  const sqm = _num_(sh.getRange(row, ctx.col.SQM).getValue());
  if (!sqm || sqm <= 0) return null;

  const tenant = _s_(sh.getRange(row, ctx.col.TENANT).getValue());
  const payCycle = _s_(sh.getRange(row, ctx.col.PAY_CYCLE).getValue());
  const contractType = _s_(sh.getRange(row, ctx.col.CONTRACT_TYPE).getValue());

  // Vacant detection (as per your DB):
  // - payCycle contains "ห้องว่าง" OR tenant == "ว่าง"/blank
  const tenantLower = tenant.toLowerCase();
  const tenantVacant = (!tenant) || tenantLower === "ว่าง" || tenantLower === "-" || tenantLower === "vacant";
  const payCycleVacant = payCycle.indexOf(MKT_DB_RENT_CFG.VACANT_TOKEN) !== -1;

  let keyPayCycle = payCycle;
  let keyContractType = contractType;

  // Marketing rule for vacant: show (ทุก 1 ปี + จ่ายรายเดือน)
  if (payCycleVacant || (tenantVacant && !payCycle)) {
    keyPayCycle = MKT_DB_RENT_CFG.VACANT_MARKETING_PAY_CYCLE;
    keyContractType = MKT_DB_RENT_CFG.VACANT_MARKETING_CONTRACT_TYPE;
  }

  // If not vacant and missing contract type => cannot compute
  if (!keyPayCycle) return null;
  if (!keyContractType) return null;

  const rate = _MKT_lookupRentPerSqmRate_(sqm, keyPayCycle, keyContractType);
  if (rate === null) return null;

  // return number (rent per sqm per month)
  return rate;
}

// ===============================
// LOOKUP: ค่าเช่าโกดัง -> rate
// ===============================
function _MKT_lookupRentPerSqmRate_(sqm, payCycle, contractType) {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(MKT_DB_RENT_CFG.SHEET_RENT_MASTER);
  if (!sh) return null;

  // Find "RATES" table by header row (we will create it in file#2)
  const data = sh.getDataRange().getValues();
  if (!data || data.length < 2) return null;

  // locate header row that contains RATE_HEADERS keys
  const h = MKT_DB_RENT_CFG.RATE_HEADERS;
  let headerRowIdx = -1;
  let idx = null;

  for (let r = 0; r < Math.min(80, data.length); r++) {
    const row = data[r].map(x => _s_(x));
    const map = _indexMap_(row);
    if (map[h.SQM] !== undefined && map[h.PAY_CYCLE] !== undefined && map[h.CONTRACT_TYPE] !== undefined && map[h.RENT_PER_SQM] !== undefined) {
      headerRowIdx = r;
      idx = map;
      break;
    }
  }
  if (headerRowIdx === -1) return null;

  const targetSqm = Number(sqm);
  const pc = _s_(payCycle);
  const ct = _s_(contractType);

  for (let r = headerRowIdx + 1; r < data.length; r++) {
    const row = data[r];
    const s = Number(row[idx[h.SQM]]);
    if (!isFinite(s)) continue;

    if (s === targetSqm &&
        _s_(row[idx[h.PAY_CYCLE]]) === pc &&
        _s_(row[idx[h.CONTRACT_TYPE]]) === ct) {
      const rate = Number(row[idx[h.RENT_PER_SQM]]);
      return isFinite(rate) ? rate : null;
    }
  }

  return null;
}

// ===============================
// DB CONTEXT (header-based)
// ===============================
function _MKT_getDbContext_() {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(MKT_DB_RENT_CFG.SHEET_DB);
  if (!sh) return { ok: false };

  const lastCol = sh.getLastColumn();
  if (lastCol < 1) return { ok: false };

  const header = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(x => _s_(x));
  const map = _indexMap_(header);

  const H = MKT_DB_RENT_CFG.DB_HEADERS;

  // required columns
  const cROOM = _colByName_(map, H.ROOM);
  const cSQM = _colByName_(map, H.SQM);
  const cTEN = _colByName_(map, H.TENANT);
  const cPC = _colByName_(map, H.PAY_CYCLE);
  const cCT = _colByName_(map, H.CONTRACT_TYPE);
  const cRPSM = _colByName_(map, H.RENT_PER_SQM);

  if (!cROOM || !cSQM || !cTEN || !cPC || !cCT || !cRPSM) {
    SpreadsheetApp.getActive().toast(
      "หัวคอลัมน์ DB ไม่ครบตามที่กำหนด\nตรวจสอบชื่อหัวคอลัมน์: ห้อง, ตรม., ชื่อผู้เช่า, การจ่ายค่าเช่า (รอบการจ่ายค่าเช่า), ประเภทสัญญา, ค่าเช่า/ตรม.",
      MKT_DB_RENT_CFG.TOAST_TITLE,
      8
    );
    return { ok: false };
  }

  return {
    ok: true,
    sh,
    col: { ROOM: cROOM, SQM: cSQM, TENANT: cTEN, PAY_CYCLE: cPC, CONTRACT_TYPE: cCT, RENT_PER_SQM: cRPSM }
  };
}

function _colByName_(map, nameExact) {
  // exact match only (thai)
  const key = _s_(nameExact);
  if (!key) return null;
  const idx0 = map[key];
  return (idx0 === undefined) ? null : (idx0 + 1); // 1-based
}

// ===============================
// UTILS
// ===============================
function _indexMap_(headerArr) {
  const m = {};
  for (let i = 0; i < headerArr.length; i++) {
    const k = _s_(headerArr[i]);
    if (!k) continue;
    m[k] = i;
  }
  return m;
}

function _s_(v) {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

function _num_(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}

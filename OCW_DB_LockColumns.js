/**
 * OCW_DB_LockColumns.gs (SAFE REPLACE - FULL FILE)
 * Version: OCW_DB_LOCKCOLS_2026-02-10A
 *
 * PURPOSE:
 * - Lock DB columns H and AA starting "tomorrow" (Asia/Vientiane / Spreadsheet timezone)
 * - If non-admin edits H/AA after lock start date:
 *   - revert the edit
 *   - log a request into sheet "OCW_LockRequests"
 *   - notify user (toast)
 *
 * IMPORTANT:
 * - NO onOpen()
 * - Does NOT create new menus
 * - Append-only mindset: this file is standalone and uses OCW_ prefix
 *
 * INSTALL:
 * - Run OCW_Lock_install() once (creates properties + installable onEdit trigger)
 */

const OCW_LOCK_CFG = {
  DB_SHEET: "DB",
  LOG_SHEET: "OCW_LockRequests",

  // Locked columns in DB (1-based)
  LOCK_COLS: [8, 27], // H=8, AA=27

  // DB columns (fixed) for context in log
  COL_ROOM: 1,  // A
  COL_SQM: 2,   // B
  COL_TENANT: 3,// C
  COL_PAYCYCLE: 7, // G

  PROP_START_DATE: "OCW_LOCK_START_DATE", // YYYY-MM-DD
  PROP_ADMIN_EMAILS: "OCW_LOCK_ADMIN_EMAILS" // comma-separated
};

// -------------------------------
// Response helpers (standard shape)
// -------------------------------
function OCW__respOk(action, data) { return { ok:true, action:String(action||"OK"), data:data||{}, error:null }; }
function OCW__respErr(action, code, message, details) {
  return { ok:false, action:String(action||"ERROR"), data:null, error:{ code:String(code||"ERR"), message:String(message||"Error"), details:details||{} } };
}

// -------------------------------
// Install / Uninstall
// -------------------------------
function OCW_Lock_install() {
  const ACTION = "OCW_Lock_install";
  try {
    const props = PropertiesService.getScriptProperties();

    // 1) Set lock start date = tomorrow (local spreadsheet timezone)
    const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone() || Session.getScriptTimeZone();
    const now = new Date();
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const startDate = Utilities.formatDate(tomorrow, tz, "yyyy-MM-dd");
    props.setProperty(OCW_LOCK_CFG.PROP_START_DATE, startDate);

    // 2) Default admin list = active user (can edit later)
    const me = Session.getActiveUser().getEmail() || "";
    if (me) props.setProperty(OCW_LOCK_CFG.PROP_ADMIN_EMAILS, me);

    // 3) Ensure log sheet exists
    OCW_Lock__ensureLogSheet_();

    // 4) Create installable onEdit trigger (does NOT use simple onEdit)
    OCW_Lock__deleteTriggers_(); // avoid duplicates
    ScriptApp.newTrigger("OCW_Lock_onEdit")
      .forSpreadsheet(SpreadsheetApp.getActive())
      .onEdit()
      .create();

    return OCW__respOk(ACTION, {
      start_date: props.getProperty(OCW_LOCK_CFG.PROP_START_DATE),
      admin_emails: props.getProperty(OCW_LOCK_CFG.PROP_ADMIN_EMAILS),
      note: "ติดตั้ง Trigger onEdit สำเร็จ (ล็อกจะเริ่มมีผลตั้งแต่พรุ่งนี้)"
    });

  } catch (e) {
    return OCW__respErr(ACTION, "INSTALL_FAIL", e.message || String(e), { stack: e.stack || "" });
  }
}

function OCW_Lock_uninstall() {
  const ACTION = "OCW_Lock_uninstall";
  try {
    const props = PropertiesService.getScriptProperties();
    props.deleteProperty(OCW_LOCK_CFG.PROP_START_DATE);
    props.deleteProperty(OCW_LOCK_CFG.PROP_ADMIN_EMAILS);

    const removed = OCW_Lock__deleteTriggers_();
    return OCW__respOk(ACTION, { triggers_removed: removed });

  } catch (e) {
    return OCW__respErr(ACTION, "UNINSTALL_FAIL", e.message || String(e), { stack: e.stack || "" });
  }
}

// -------------------------------
// Admin settings helpers
// -------------------------------
function OCW_Lock_setAdmins(adminEmailsCsv) {
  const ACTION = "OCW_Lock_setAdmins";
  try {
    const v = String(adminEmailsCsv || "").trim();
    PropertiesService.getScriptProperties().setProperty(OCW_LOCK_CFG.PROP_ADMIN_EMAILS, v);
    return OCW__respOk(ACTION, { admin_emails: v });
  } catch (e) {
    return OCW__respErr(ACTION, "SET_ADMINS_FAIL", e.message || String(e), { stack: e.stack || "" });
  }
}

function OCW_Lock_getStatus() {
  const ACTION = "OCW_Lock_getStatus";
  try {
    const props = PropertiesService.getScriptProperties();
    return OCW__respOk(ACTION, {
      start_date: props.getProperty(OCW_LOCK_CFG.PROP_START_DATE) || "",
      admin_emails: props.getProperty(OCW_LOCK_CFG.PROP_ADMIN_EMAILS) || ""
    });
  } catch (e) {
    return OCW__respErr(ACTION, "STATUS_FAIL", e.message || String(e), { stack: e.stack || "" });
  }
}

// -------------------------------
// Trigger handler (installable)
// -------------------------------
function OCW_Lock_onEdit(e) {
  try {
    if (!e || !e.range) return;

    const sh = e.range.getSheet();
    if (!sh || sh.getName() !== OCW_LOCK_CFG.DB_SHEET) return;

    const props = PropertiesService.getScriptProperties();
    const startDateStr = props.getProperty(OCW_LOCK_CFG.PROP_START_DATE);
    if (!startDateStr) return; // not installed

    // Check date gate: lock starts from startDate (YYYY-MM-DD) local tz
    const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone() || Session.getScriptTimeZone();
    const todayStr = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
    if (todayStr < startDateStr) return; // before lock start: allow edits

    // Only lock single-cell edits safely (multi-cell paste is risky to revert)
    // If multi-cell edit hits locked cols, we block by clearing it and logging.
    const r = e.range;
    const row = r.getRow();
    const col = r.getColumn();
    const numRows = r.getNumRows();
    const numCols = r.getNumColumns();

    // Check if edit intersects locked columns
    const intersects = OCW_Lock__rangeIntersectsLockedCols_(col, numCols, OCW_LOCK_CFG.LOCK_COLS);
    if (!intersects) return;

    // Determine editor email (may be blank in consumer accounts)
    const editor = (Session.getActiveUser().getEmail() || "").trim();

    // Admin check
    const adminsCsv = (props.getProperty(OCW_LOCK_CFG.PROP_ADMIN_EMAILS) || "").trim();
    const isAdmin = OCW_Lock__isAdmin_(editor, adminsCsv);
    if (isAdmin) return;

    // VACANT-only enforcement? The user requirement: lock from tomorrow generally.
    // We lock regardless of vacant/non-vacant (per "H/AA จะไม่สามารถแก้ไขได้") — but DO NOT modify other cols.

    // Revert edit:
    // - If oldValue exists and single cell: restore oldValue
    // - Else: clear the edited range (failsafe)
    if (numRows === 1 && numCols === 1) {
      if (typeof e.oldValue !== "undefined") {
        r.setValue(e.oldValue);
      } else {
        r.clearContent();
      }
    } else {
      r.clearContent();
    }

    // Log request
    OCW_Lock__ensureLogSheet_();
    OCW_Lock__appendLog_(sh, row, col, numRows, numCols, editor, e.value, e.oldValue);

    // Notify user
    SpreadsheetApp.getActive().toast("⛔ คอลัมน์นี้ถูกล็อก ต้องให้แอดมินอนุมัติ", "OCW Lock", 6);

  } catch (err) {
    // Silent fail (avoid blocking user), but still try to log
    try {
      SpreadsheetApp.getActive().toast("⚠️ OCW Lock error: " + (err.message || err), "OCW Lock", 8);
    } catch(e2) {}
  }
}

// -------------------------------
// Internals
// -------------------------------
function OCW_Lock__deleteTriggers_() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  triggers.forEach(t => {
    if (t.getHandlerFunction && t.getHandlerFunction() === "OCW_Lock_onEdit") {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  return removed;
}

function OCW_Lock__isAdmin_(email, adminsCsv) {
  if (!adminsCsv) return false;
  const admins = adminsCsv.split(",").map(s => s.trim()).filter(Boolean);
  // If email is blank (some environments), we cannot reliably check -> treat as NOT admin
  if (!email) return false;
  return admins.some(a => a.toLowerCase() === email.toLowerCase());
}

function OCW_Lock__rangeIntersectsLockedCols_(startCol, numCols, lockedCols) {
  const endCol = startCol + numCols - 1;
  return lockedCols.some(lc => lc >= startCol && lc <= endCol);
}

function OCW_Lock__ensureLogSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(OCW_LOCK_CFG.LOG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(OCW_LOCK_CFG.LOG_SHEET);
    sh.getRange(1,1,1,12).setValues([[
      "ts","editor","db_row","db_col","a_room","b_sqm","c_tenant","g_paycycle",
      "range_a1","new_value","old_value","note"
    ]]).setFontWeight("bold");
    sh.setFrozenRows(1);
  }
  return sh;
}

function OCW_Lock__appendLog_(dbSheet, row, col, numRows, numCols, editor, newVal, oldVal) {
  const log = SpreadsheetApp.getActive().getSheetByName(OCW_LOCK_CFG.LOG_SHEET);
  if (!log) return;

  // Read context from DB row: A,B,C,G
  const a = dbSheet.getRange(row, OCW_LOCK_CFG.COL_ROOM).getValue();
  const b = dbSheet.getRange(row, OCW_LOCK_CFG.COL_SQM).getValue();
  const c = dbSheet.getRange(row, OCW_LOCK_CFG.COL_TENANT).getValue();
  const g = dbSheet.getRange(row, OCW_LOCK_CFG.COL_PAYCYCLE).getValue();

  const rangeA1 = dbSheet.getRange(row, col, numRows, numCols).getA1Notation();
  log.appendRow([
    new Date().toISOString(),
    editor || "(unknown)",
    row,
    col,
    a, b, c, g,
    rangeA1,
    (typeof newVal === "undefined" ? "" : String(newVal)),
    (typeof oldVal === "undefined" ? "" : String(oldVal)),
    "BLOCKED: Locked column (H/AA) requires admin approval"
  ]);
}

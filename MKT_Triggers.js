/**
 * MKT_Triggers.gs (SAFE REPLACE - FULL FILE)
 * Version: MKT_TRIGGERS_2026-02-10A
 *
 * Purpose:
 * - Make MKT_ROOMS_CACHE auto-sync
 *   1) Time-driven trigger (every 15 min) -> MKT_roomsCacheSyncJob
 *   2) Installable onEdit trigger -> MKT_onEditRoomMeta (sync when ROOM_META edited)
 *
 * Depends on:
 * - MKT_syncRoomsFromLegacyDB()  (from MKT_DataModelInstaller.gs)
 */

const MKT_TRIG_CFG = {
  TIME_SYNC_MINUTES: 15,
  WATCH_SHEET: "ROOM_META"
};

// ------------------------------
// PUBLIC: Install triggers
// ------------------------------
function MKT_installTriggers() {
  MKT_removeTriggers(); // clean first

  // 1) time-driven
  ScriptApp.newTrigger("MKT_roomsCacheSyncJob")
    .timeBased()
    .everyMinutes(MKT_TRIG_CFG.TIME_SYNC_MINUTES)
    .create();

  // 2) installable onEdit (spreadsheet-bound)
  ScriptApp.newTrigger("MKT_onEditRoomMeta")
    .forSpreadsheet(SpreadsheetApp.getActive())
    .onEdit()
    .create();

  SpreadsheetApp.getActive().toast(
    `ติดตั้งทริกเกอร์แล้ว: time=${MKT_TRIG_CFG.TIME_SYNC_MINUTES}min + onEdit(${MKT_TRIG_CFG.WATCH_SHEET})`,
    "MKT",
    6
  );

  return { ok: true, installed: true };
}

// ------------------------------
// PUBLIC: Remove triggers
// ------------------------------
function MKT_removeTriggers() {
  const all = ScriptApp.getProjectTriggers();
  let removed = 0;
  all.forEach(t => {
    const fn = t.getHandlerFunction();
    if (fn === "MKT_roomsCacheSyncJob" || fn === "MKT_onEditRoomMeta") {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  return { ok: true, removed };
}

// ------------------------------
// TRIGGER HANDLER: time-driven
// ------------------------------
function MKT_roomsCacheSyncJob() {
  try {
    const res = MKT_syncRoomsFromLegacyDB();
    console.log("[MKT_roomsCacheSyncJob]", JSON.stringify(res));
    return res;
  } catch (e) {
    console.log("[MKT_roomsCacheSyncJob][ERR]", String(e && e.message ? e.message : e));
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

// ------------------------------
// TRIGGER HANDLER: onEdit
// ------------------------------
function MKT_onEditRoomMeta(e) {
  try {
    if (!e || !e.range) return;

    const sh = e.range.getSheet();
    if (!sh) return;

    // Only react when editing ROOM_META
    if (String(sh.getName()) !== MKT_TRIG_CFG.WATCH_SHEET) return;

    // Ignore header row
    if (e.range.getRow() <= 1) return;

    // Sync immediately
    const res = MKT_syncRoomsFromLegacyDB();
    console.log("[MKT_onEditRoomMeta]", JSON.stringify(res));
  } catch (e2) {
    console.log("[MKT_onEditRoomMeta][ERR]", String(e2 && e2.message ? e2.message : e2));
  }
}

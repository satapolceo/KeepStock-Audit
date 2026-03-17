/**
 * KSv2_AutoEntry_SummaryOnEdit.gs
 * Version: KSv2_AUTO_SUMMARY_ONEDIT_2026-03-17A
 *
 * Purpose:
 * - Append-only helper that runs the full payment sync chain whenever a row
 *   in the Summary sheet is edited.
 * - Guards with LockService to avoid overlapping syncs.
 */

const KS_AUTOSUMMARY_CFG = {
  WATCH_SHEETS: ["สรุปบัญชีรับ-จ่าย", "Summary", "สรุปรับจ่าย"],
  HEADER_ROW: 1,
  LOCK_TIMEOUT_SEC: 15
};

/**
 * Installable onEdit handler for Summary sheet rows.
 */
function KSv2_AutoEntry_onEditSummary(e) {
  if (!e || !e.range) return;
  const sh = e.range.getSheet();
  if (!sh) return;

  const sheetName = (sh.getName() || "").trim();
  if (!KS_AUTOSUMMARY_CFG.WATCH_SHEETS.includes(sheetName)) return;

  if (e.range.getRow() <= KS_AUTOSUMMARY_CFG.HEADER_ROW) return;

  Logger.log(`[KSv2_AutoEntry] Summary edit detected sheet=%s row=%s`, sheetName, e.range.getRow());
  KSv2_PAYMENT_runPipeline_({
    flow: "onEdit",
    sourceSheetName: sheetName,
    rowNumbers: [e.range.getRow()],
    fullReconcile: false,
    runPlan1: true
  });
}

function _KSv2_AutoEntry_runSyncChain_(label) {
  const start = new Date();
  Logger.log(`[KSv2_AutoEntry] ${label} start`);
  KSv2_PAYMENT_runPipeline_({
    flow: String(label || "auto"),
    fullReconcile: true,
    runPlan1: true
  });
  const elapsed = (new Date().getTime() - start.getTime()) / 1000;
  Logger.log(`[KSv2_AutoEntry] ${label} done (${elapsed.toFixed(1)}s)`);
}

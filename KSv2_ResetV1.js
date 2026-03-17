/**
 * KSv2_ResetV1.gs (NEW FILE)
 * Version: RESET_V1_2026-03-04A
 *
 * Goal: clean start / single entrypoint
 * - Menu 2 buttons only
 * - Sync Payments = (A) Summary->CORE_PAYMENTS then (B) CORE_PAYMENTS->DB.O
 * - NEVER touch column W
 */

function KSv2_ResetV1_onOpen(e) {
  KSv2_ResetV1_buildMenu_();
}

function KSv2_ResetV1_buildMenu_() {
  SpreadsheetApp.getUi()
    .createMenu("เก็บสต๊อก SME ซิงค์")
    .addItem("ซิงค์บัญชี (Summary → CORE_PAYMENTS → DB.O)", "KSv2_ResetV1_syncPayments")
    .addItem("อัพเดท Plan1", "KSv2_ResetV1_updatePlan1")
    .addToUi();
}

function KSv2_ResetV1_syncPayments() {
  KSv2_PAYMENT_runPipeline_({
    flow: "manual",
    fullReconcile: true,
    runPlan1: false
  });

  SpreadsheetApp.getActive().toast("ซิงค์บัญชีเสร็จ ✅ (ไม่แตะ W)", "KeepStock", 6);
}

function KSv2_ResetV1_updatePlan1() {
  if (typeof KSv2_PLAN1_syncNow === "function") return KSv2_PLAN1_syncNow();
  if (typeof KSv2_PLAN1_refresh === "function") return KSv2_PLAN1_refresh();
  throw new Error("ไม่พบฟังก์ชัน Plan1");
}

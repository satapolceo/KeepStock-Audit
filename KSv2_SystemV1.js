/**
 * KSv2_SystemV1.gs
 * Version: KSv2_SYSTEM_V1_2026-03-07B
 *
 * PURPOSE
 * - สร้างเมนูหลัก
 * - ซิงค์ Summary -> CORE_PAYMENTS -> DB
 * - รีเฟรช Plan1
 *
 * IMPORTANT
 * - ห้ามเขียนทับ V/W ซ้ำในไฟล์นี้
 * - ให้ COREPAY_TO_DB Sync.js เป็นผู้คุม O/V/W เพียงตัวเดียว
 */

function onOpen(e) {
  KSv2_SystemV1_buildMenu_();
}

function KSv2_SystemV1_buildMenu_() {
  SpreadsheetApp.getUi()
    .createMenu("เก็บสต๊อก SME ซิงค์")
    .addItem("ซิงค์บัญชี (Summary → CORE_PAYMENTS → DB)", "KSv2_SystemV1_syncPayments")
    .addItem("อัปเดต Plan1", "KSv2_SystemV1_updatePlan1")
    .addToUi();
}

function KSv2_SystemV1_syncPayments() {
  var ss = SpreadsheetApp.getActive();
  var tz = Session.getScriptTimeZone() || "Asia/Vientiane";
  var currentYM = Utilities.formatDate(new Date(), tz, "yyyy-MM");

  KSv2_PAYMENT_runPipeline_({
    flow: "manual",
    fullReconcile: true,
    runPlan1: true
  });

  ss.toast(
    "ซิงค์เสร็จ ✅\nYM: " + currentYM + "\nSummary → CORE_PAYMENTS → DB เสร็จแล้ว",
    "KeepStock",
    6
  );
}

function KSv2_SystemV1_updatePlan1() {
  if (typeof KSv2_PLAN1_syncNow === "function") return KSv2_PLAN1_syncNow();
  if (typeof KSv2_PLAN1_refresh === "function") return KSv2_PLAN1_refresh();
  if (typeof KSv2_UI_refreshPlan1Now === "function") return KSv2_UI_refreshPlan1Now();
  throw new Error("ไม่พบฟังก์ชัน Plan1");
}

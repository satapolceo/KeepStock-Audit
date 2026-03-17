/** AlertsTriggers.gs — KeepStock v2 (APPEND NEW FILE) */
var KSv2 = KSv2 || {};

KSv2.Triggers = (function () {

  // ฟังก์ชัน handler ที่เราจะผูก trigger
  const FN_DAILY = "KSv2_Alerts_run";
  const FN_ONEDIT = "KSv2_Alerts_onEdit";

  function _getAllProjectTriggers_() {
    return ScriptApp.getProjectTriggers();
  }

  function _deleteTriggersByHandler_(handlerName) {
    const triggers = _getAllProjectTriggers_();
    triggers.forEach(t => {
      if (t.getHandlerFunction && t.getHandlerFunction() === handlerName) {
        ScriptApp.deleteTrigger(t);
      }
    });
  }

  function removeAlertsTriggers() {
    _deleteTriggersByHandler_(FN_DAILY);
    _deleteTriggersByHandler_(FN_ONEDIT);

    if (KSv2.Util && KSv2.Util.log) {
      KSv2.Util.log("TRIGGERS_ALERTS_REMOVED", { daily: FN_DAILY, onEdit: FN_ONEDIT });
    }
  }

  /**
   * ติดตั้ง Trigger รายวัน (แนะนำให้รันเช้า ๆ)
   * @param {number} hour24 ค่าเริ่มต้น 6 (06:00)
   */
  function installAlertsDaily(hour24) {
    const hour = (typeof hour24 === "number") ? hour24 : 6;

    // กันซ้ำ: ลบทริกเกอร์เดิมของ FN_DAILY ก่อน
    _deleteTriggersByHandler_(FN_DAILY);

    ScriptApp.newTrigger(FN_DAILY)
      .timeBased()
      .everyDays(1)
      .atHour(hour)
      .create();

    if (KSv2.Util && KSv2.Util.log) {
      KSv2.Util.log("TRIGGERS_ALERTS_DAILY_OK", { handler: FN_DAILY, atHour: hour });
    }
  }

  /**
   * ติดตั้ง Trigger เมื่อแก้ไข (Installable onEdit)
   * เพื่อให้สีเหลือง (M/N) หายทันทีเมื่อมีการกรอกวันที่ใน O/P
   */
  function installAlertsOnEdit() {
    // กันซ้ำ: ลบทริกเกอร์เดิมของ FN_ONEDIT ก่อน
    _deleteTriggersByHandler_(FN_ONEDIT);

    const ss = SpreadsheetApp.getActive();
    ScriptApp.newTrigger(FN_ONEDIT)
      .forSpreadsheet(ss)
      .onEdit()
      .create();

    if (KSv2.Util && KSv2.Util.log) {
      KSv2.Util.log("TRIGGERS_ALERTS_ONEDIT_OK", { handler: FN_ONEDIT, spreadsheetId: ss.getId() });
    }
  }

  /** ติดตั้งทั้ง 2 แบบพร้อมกัน */
  function installAlertsAll(hour24) {
    installAlertsDaily(hour24);
    installAlertsOnEdit();

    if (KSv2.Util && KSv2.Util.log) {
      KSv2.Util.log("TRIGGERS_ALERTS_ALL_OK", { daily: FN_DAILY, onEdit: FN_ONEDIT });
    }
  }

  return {
    removeAlertsTriggers,
    installAlertsDaily,
    installAlertsOnEdit,
    installAlertsAll
  };
})();

/** ===== ฟังก์ชันเรียกใช้งาน (ให้เห็นในรายการฟังก์ชัน) ===== */
function KSv2_Triggers_installAlertsAll() {
  // เปลี่ยนชั่วโมงได้ เช่น 7 = 07:00
  KSv2.Triggers.installAlertsAll(6);
}

function KSv2_Triggers_installAlertsDaily() {
  KSv2.Triggers.installAlertsDaily(6);
}

function KSv2_Triggers_installAlertsOnEdit() {
  KSv2.Triggers.installAlertsOnEdit();
}

function KSv2_Triggers_removeAlertsTriggers() {
  KSv2.Triggers.removeAlertsTriggers();
}

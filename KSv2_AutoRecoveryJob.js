/**
 * KSv2_AutoRecoveryJob.gs
 * Version: KSv2_AUTORECOVERY_2026-03-17A
 *
 * Purpose:
 * - Recovery job for the KeepStock payment pipeline in case onEdit misses rows.
 * - Runs the payment sync chain on a 5-minute trigger with overlap protection.
 */

const KS_AUTORECOVERY_CFG = {
  LOCK_TIMEOUT_MS: 5000,
  TRIGGER_HANDLER: "KSv2_AutoRecoveryJob_run"
};

function KSv2_AutoRecoveryJob_run() {
  const startedAt = new Date();
  Logger.log("[KSv2_AutoRecoveryJob] run start");

  try {
    KSv2_PAYMENT_runPipeline_({
      flow: "recovery",
      fullReconcile: true,
      runPlan1: true
    });
  } finally {
    const elapsedSec = ((new Date().getTime() - startedAt.getTime()) / 1000).toFixed(1);
    Logger.log("[KSv2_AutoRecoveryJob] run done (%ss)", elapsedSec);
  }
}

function KSv2_AutoRecoveryJob_install5MinTrigger() {
  Logger.log("[KSv2_AutoRecoveryJob] install start");

  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === KS_AUTORECOVERY_CFG.TRIGGER_HANDLER) {
      Logger.log("[KSv2_AutoRecoveryJob] removing old trigger for %s", KS_AUTORECOVERY_CFG.TRIGGER_HANDLER);
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }

  Logger.log("[KSv2_AutoRecoveryJob] creating new 5-minute trigger for %s", KS_AUTORECOVERY_CFG.TRIGGER_HANDLER);
  ScriptApp.newTrigger(KS_AUTORECOVERY_CFG.TRIGGER_HANDLER)
    .timeBased()
    .everyMinutes(5)
    .create();

  Logger.log("[KSv2_AutoRecoveryJob] install done");
}

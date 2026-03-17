/** OCW_Diag.gs (SAFE REPLACE)
 * Version: OCW_DIAG_2026-02-12A
 */

function OCW_DIAG_diag(req, traceId) {
  const handlers = {
    OCW_CORE_dispatch: (typeof OCW_CORE_dispatch === "function"),
    OCW_MSG_messageIngest: (typeof OCW_MSG_messageIngest === "function"),
    OCW_RL_handleRoomLockAction: (typeof OCW_RL_handleRoomLockAction === "function"),
    OCW_STATE_get: (typeof OCW_STATE_get === "function"),
    OCW_RL_lock: (typeof OCW_RL_lock === "function"),
    OPENCLAW_dispatch: (typeof OPENCLAW_dispatch === "function")
  };

  return OCW_RESP_ok("diag", {
    now: new Date().toISOString(),
    version: "OCW_DIAG_2026-02-12A",
    handlers
  }, traceId || (req && req.trace_id) || OCW_UTIL_traceId_("OCW"));
}

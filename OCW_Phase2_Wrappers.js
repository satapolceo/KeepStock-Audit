/**
 * OCW_Phase2_Wrappers.gs (SAFE REPLACE - FULL FILE)
 * Version: OCW_PHASE2_WRAPPERS_2026-02-11B
 *
 * FIX:
 * - Prevent recursion: never auto-pick OCW_dispatch / tests (OCW_TEST_*) / wrappers themselves.
 * - Prefer real action handlers only.
 */

function OCW_roomDetail_action_(req) {
  return OCW__phase2_autoCall_(req, "room_detail", [
    "OCW_room_detail_action_",
    "room_detail_action_",
    "room_detail",
    "OCW_roomDetail",
    "OCW_Action_room_detail",
    "OCW_roomDetail"
  ], [
    "room_detail",
    "roomdetail",
    "detail_room",
    "get_room_detail",
    "roominfo",
    "room_info"
  ]);
}

function OCW_recommendRoom_action_(req) {
  return OCW__phase2_autoCall_(req, "recommend_room", [
    "OCW_recommend_room_action_",
    "recommend_room_action_",
    "recommend_room",
    "OCW_recommendRoom",
    "OCW_Action_recommend_room",
    "OCW_recommendRoom"
  ], [
    "recommend_room",
    "recommendroom",
    "room_recommend",
    "pick_room",
    "best_room"
  ]);
}

// =====================================================
// INTERNAL
// =====================================================

function OCW__phase2_autoCall_(req, expectedAction, explicitNames, fuzzyNeedles) {
  const safeReq = (req && typeof req === "object") ? req : {};
  const traceId = safeReq.trace_id || (typeof OCW_traceId === "function" ? OCW_traceId() : ("OCW-" + new Date().getTime()));
  safeReq.trace_id = traceId;

  const fn = OCW__phase2_findFn_(explicitNames, fuzzyNeedles, expectedAction);
  if (!fn) {
    return OCW_respErr(
      expectedAction,
      "OCW_PHASE2_HANDLER_NOT_FOUND",
      "Phase2 handler not found (auto-scan failed)",
      { expectedAction, tried_explicit: explicitNames, fuzzy: fuzzyNeedles },
      { trace_id: traceId }
    );
  }

  const raw = fn(safeReq);

  // If already in standard shape, return as-is
  if (raw && typeof raw === "object" && typeof raw.ok === "boolean" && ("error" in raw) && ("action" in raw)) return raw;

  // Else wrap
  return OCW_respOk(
    expectedAction,
    { _handler: OCW__phase2_fnName_(fn), result: raw },
    { trace_id: traceId }
  );
}

function OCW__phase2_findFn_(explicitNames, fuzzyNeedles, expectedAction) {
  const root = (typeof globalThis !== "undefined") ? globalThis : this;

  // Names we must never call (recursion traps)
  const BAN = {
    "OCW_dispatch": true,
    "OCW__routeAction_": true,
    "OCW__callAnyFn_": true,
    "OCW_roomDetail_action_": true,
    "OCW_recommendRoom_action_": true
  };

  // 1) Try explicit names first (but block banned/tests)
  for (const name of (explicitNames || [])) {
    if (!name) continue;
    if (BAN[name]) continue;
    if (String(name).indexOf("OCW_TEST_") === 0) continue;

    const fn = root[name];
    if (typeof fn === "function") return fn;
  }

  // 2) Fuzzy scan global function names
  const keys = [];
  try { for (const k in root) keys.push(k); } catch (_) {}

  const needles = (fuzzyNeedles || []).map(s => String(s || "").toLowerCase()).filter(Boolean);
  const prefer = String(expectedAction || "").toLowerCase();

  const candidates = [];
  for (const k of keys) {
    const v = root[k];
    if (typeof v !== "function") continue;

    // HARD BLOCK recursion traps + tests
    if (BAN[k]) continue;
    if (String(k).indexOf("OCW_TEST_") === 0) continue;

    const kl = String(k).toLowerCase();

    // Also block anything that looks like tests/helpers for dispatching
    if (kl.includes("test_")) continue;
    if (kl.includes("dispatch") && kl !== prefer) continue; // don't pick any dispatch-like fn

    let score = 0;
    if (prefer && kl.includes(prefer)) score += 100;
    for (const n of needles) if (kl.includes(n)) score += 10;

    if (score > 0) candidates.push({ name: k, score });
  }

  candidates.sort((a, b) => b.score - a.score);

  if (!candidates.length) return null;
  return root[candidates[0].name];
}

function OCW__phase2_fnName_(fn) {
  try { return fn && fn.name ? String(fn.name) : "anonymous"; } catch (_) { return "unknown"; }
}

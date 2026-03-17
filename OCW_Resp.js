/**
 * OCW_Resp.gs (SAFE REPLACE - FULL FILE)
 * Version: OCW_RESP_2026-02-10A
 *
 * Purpose:
 * - Central response contract for ALL OCW_ actions
 * - Enforce standard: { ok, action, data, error }
 * - Error must be: { code, message, details }
 *
 * Rules:
 * - Append-only friendly (new file)
 * - No onOpen(), no menu
 */

// =====================================================
// PUBLIC: Response Builders
// =====================================================

/**
 * Success response
 * @param {string} action
 * @param {object|null} data
 * @param {object=} opt  { trace_id?: string, meta?: object }
 * @return {{ok:boolean, action:string, data:any, error:null, trace_id?:string, meta?:object}}
 */
function OCW_respOk(action, data, opt) {
  const out = {
    ok: true,
    action: String(action || ""),
    data: (data === undefined) ? null : data,
    error: null
  };
  if (opt && opt.trace_id) out.trace_id = String(opt.trace_id);
  if (opt && opt.meta) out.meta = opt.meta;
  return out;
}

/**
 * Error response
 * @param {string} action
 * @param {string} code
 * @param {string} message
 * @param {object=} details
 * @param {object=} opt { trace_id?: string, meta?: object }
 * @return {{ok:boolean, action:string|null, data:null, error:{code:string,message:string,details:object}, trace_id?:string, meta?:object}}
 */
function OCW_respErr(action, code, message, details, opt) {
  const out = {
    ok: false,
    action: action ? String(action) : null,
    data: null,
    error: {
      code: String(code || "ERROR"),
      message: String(message || "Error"),
      details: (details && typeof details === "object") ? details : {}
    }
  };
  if (opt && opt.trace_id) out.trace_id = String(opt.trace_id);
  if (opt && opt.meta) out.meta = opt.meta;
  return out;
}

// =====================================================
// PUBLIC: Helpers (safe parsing + trace)
// =====================================================

/**
 * Safely parse JSON input (object passes through)
 * @param {any} v
 * @return {object|null}
 */
function OCW_jsonParseSafe(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") return v;
  const s = String(v).trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch (_) { return null; }
}

/**
 * Safely stringify JSON (string passes through)
 * @param {any} v
 * @return {string}
 */
function OCW_jsonStringifySafe(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch (_) { return ""; }
}

/**
 * Generate trace id
 * @return {string}
 */
function OCW_traceId() {
  return "OCW-" + new Date().getTime() + "-" + Math.floor(Math.random() * 100000);
}

/**
 * Normalize string
 * @param {any} v
 * @return {string}
 */
function OCW_str(v) {
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

/**
 * Normalize number (null if invalid)
 * @param {any} v
 * @return {number|null}
 */
function OCW_numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}

/**
 * Normalize int with default
 * @param {any} v
 * @param {number} defVal
 * @return {number}
 */
function OCW_int(v, defVal) {
  const n = parseInt(v, 10);
  return isNaN(n) ? defVal : n;
}

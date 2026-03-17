/**
 * KS_Notify_v413.gs — KeepStock v2
 * SAFE REPLACE (AUTOHOOK INSTALL ONCE)
 *
 * Fix:
 * - AutoHook ติดตั้งได้ "ครั้งเดียวถาวร" ด้วย Script Properties
 * - ไม่ยิง AUTOHOOK_INSTALLED ซ้ำทุกครั้งที่รัน
 * - ไม่แตะ Sync.gs ในไฟล์นี้
 */

var KS_NOTIFY_V413 = (function () {
  var api = {};

  // ------------------------------
  // CONFIG
  // ------------------------------
  api.CFG = {
    LOG_TAG: "NOTIFY_v413",
    PROP_RECIPIENTS_JSON: "KS_NOTIFY_V413_RECIPIENTS_JSON",
    PROP_FP_STORE_JSON: "KS_NOTIFY_V413_FP_STORE_JSON",
    PROP_CRIT_THROTTLE_JSON: "KS_NOTIFY_V413_CRIT_THROTTLE_JSON",
    PROP_AUTOHOOK_ONCE: "KS_NOTIFY_V413_AUTOHOOK_INSTALLED_ONCE",
    AUTOHOOK_TARGET_EVENT: "SYNC_OK",
    CRITICAL_REPEAT_MIN_HOURS: 24,
    MAX_FP_STORE: 5000,
    EMAIL_FROM_NAME: "KeepStock SME"
  };

  // ------------------------------
  // PUBLIC
  // ------------------------------
  api.setRecipients = function (adminEmail, ownerEmail) {
    var props = PropertiesService.getScriptProperties();
    props.setProperty(api.CFG.PROP_RECIPIENTS_JSON, JSON.stringify({
      admin: String(adminEmail || "").trim(),
      owner: String(ownerEmail || "").trim()
    }));
    api._log("SET_RECIPIENTS_OK", { admin: adminEmail, owner: ownerEmail });
  };

  api.afterSyncHook = function (ctx) {
    var now = new Date();
    var r = api._mkResult(now, "CRITICAL", "TEST_CRITICAL", "M1", (ctx && ctx.period) || "", "Hook reached", "");
    var d = api._policyDecide(now, r, ctx || {});
    api._gateApply(now, r, d, ctx || {});
    api._log("AFTER_SYNC_HOOK_DONE", { at: now.toISOString() });
  };

  // ------------------------------
  // CORE (minimal)
  // ------------------------------
  api._mkResult = function (now, level, issue, room, period, detail, hint) {
    return { at: now.toISOString(), level, issue, room, period, detail, hint };
  };

  api._policyDecide = function (now, r, ctx) {
    var rec = api._getRecipientsSafe();
    var fp = api._fingerprint(r);
    return {
      send: true,
      channel: "email",
      recipients: [rec.admin, rec.owner].filter(Boolean),
      subject: "🚨 " + r.issue + (r.room ? (" ห้อง " + r.room) : ""),
      body: "SYNC_OK Hook reached\nperiod: " + (r.period || ""),
      fingerprint: fp,
      reason: "CRITICAL_EMAIL_IMMEDIATE"
    };
  };

  api._gateApply = function (now, r, d, ctx) {
    api._log("DECISION", { fp: d.fingerprint, send: d.send, reason: d.reason });
    if (!d.send || !d.recipients.length) return;

    if (api._criticalThrottled(d.fingerprint, now)) {
      api._log("SKIP_THROTTLED_CRIT", { fp: d.fingerprint });
      return;
    }
    api._markCriticalSent(d.fingerprint, now);
    MailApp.sendEmail({
      to: d.recipients.join(","),
      subject: d.subject,
      body: d.body,
      name: api.CFG.EMAIL_FROM_NAME
    });
    api._log("EMAIL_SENT_CRITICAL", { fp: d.fingerprint, to: d.recipients });
  };

  api._fingerprint = function (r) {
    return [r.room || "", r.period || "", r.issue || "", r.level || ""].join("|");
  };

  // ------------------------------
  // STORAGE
  // ------------------------------
  api._getRecipientsSafe = function () {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty(api.CFG.PROP_RECIPIENTS_JSON);
    var rec = { admin: "", owner: "" };
    if (raw) { try { rec = JSON.parse(raw) || rec; } catch (e) {} }
    if (!rec.admin) {
      try { rec.admin = Session.getEffectiveUser().getEmail() || ""; } catch (e) {}
    }
    return rec;
  };

  api._criticalThrottled = function (fp, now) {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty(api.CFG.PROP_CRIT_THROTTLE_JSON);
    var store = raw ? JSON.parse(raw) : {};
    var lastISO = store[fp];
    if (!lastISO) return false;
    var diffMs = now.getTime() - new Date(lastISO).getTime();
    return diffMs < api.CFG.CRITICAL_REPEAT_MIN_HOURS * 3600000;
  };

  api._markCriticalSent = function (fp, now) {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty(api.CFG.PROP_CRIT_THROTTLE_JSON);
    var store = raw ? JSON.parse(raw) : {};
    store[fp] = now.toISOString();
    props.setProperty(api.CFG.PROP_CRIT_THROTTLE_JSON, JSON.stringify(store));
  };

  api._log = function (event, payload) {
    try {
      Logger.log("[%s] %s %s", api.CFG.LOG_TAG, event, JSON.stringify(payload || {}));
    } catch (e) {}
  };

  // ------------------------------
  // AUTOHOOK (INSTALL ONCE)
  // ------------------------------
  api._installAutoHookOnce = function () {
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty(api.CFG.PROP_AUTOHOOK_ONCE) === "1") return;

    if (typeof KSv2 === "undefined" || !KSv2.Util || typeof KSv2.Util.log !== "function") return;

    var original = KSv2.Util.log;
    if (original.__NOTIFY_V413_WRAPPED__) {
      props.setProperty(api.CFG.PROP_AUTOHOOK_ONCE, "1");
      return;
    }

    var wrapped = function (eventName, payload) {
      var ret = original.apply(this, arguments);
      if (String(eventName) === api.CFG.AUTOHOOK_TARGET_EVENT) {
        api.afterSyncHook({
          syncOk: true,
          ver: payload && payload.ver,
          period: payload && payload.currentYM
        });
      }
      return ret;
    };
    wrapped.__NOTIFY_V413_WRAPPED__ = true;
    KSv2.Util.log = wrapped;

    props.setProperty(api.CFG.PROP_AUTOHOOK_ONCE, "1");
    api._log("AUTOHOOK_INSTALLED_ONCE", { target: api.CFG.AUTOHOOK_TARGET_EVENT });
  };

  // install immediately (once)
  api._installAutoHookOnce();

  return api;
})();

// GLOBAL RUNNERS
function KS_NOTIFY_V413_setRecipients() {
  return KS_NOTIFY_V413.setRecipients("keepstocksme@gmail.com", "satapol2011@gmail.com");
}

/**
 * CORE_PaymentsRules.gs (NEW PLUGIN - SAFE)
 * Version: COREPAY_RULES_2026-02-03A
 *
 * Purpose:
 * - Parse flexible human text in "สรุปบัญชีรับ-จ่าย" (ชื่อรายการ/รายละเอียด)
 * - Extract: unit_id, period_ym, payment_type (RENT/DEPOSIT/OTHER), tag (CURRENT/BACKPAY/PREPAY)
 * - Validate format with flexible rules and return warnings/errors
 *
 * NOTE:
 * - This file does NOT modify any existing code.
 * - No triggers. No sheet writes.
 * - Intended to be called by CORE_PAYMENTS Sync later.
 */

/** @typedef {{
 *  raw: string,
 *  normalized: string,
 *  unit_id: string,
 *  period_ym: string,
 *  payment_type: 'RENT'|'DEPOSIT'|'OTHER',
 *  tag: 'CURRENT'|'BACKPAY'|'PREPAY'|'UNKNOWN',
 *  ok: boolean,
 *  warnings: string[],
 *  errors: string[],
 * }} CorePayParseResult
 */

const COREPAY_RULES = (() => {

  // ---------- helpers ----------
  const _toStr = (x) => (x === null || x === undefined) ? '' : String(x);

  const normalize = (s) => {
    // keep Thai/EN, normalize spaces
    let t = _toStr(s);
    t = t.replace(/\u00A0/g, ' ');         // nbsp
    t = t.replace(/[()（）]/g, ' ');        // brackets -> space
    t = t.replace(/\s+/g, ' ').trim();     // collapse spaces
    return t;
  };

  const normalizeLite = (s) => normalize(s).toLowerCase();

  const extractUnitId = (s) => {
    // Accept: M106, M-106, ห้องM106, ค่าเช่าM106, M 106
    const t = _toStr(s);
    const m = t.match(/(?:\b|ห้อง|ห้อง\s*)M\s*-?\s*(\d{1,5})\b/i);
    if (!m) return '';
    return `M${m[1]}`;
  };

  const extractPeriodYM = (s) => {
    // Accept: 2026-01, 2026/01, 2026 01 (loose)
    const t = _toStr(s);
    let m = t.match(/\b(20\d{2})\s*[-\/]\s*(0[1-9]|1[0-2])\b/);
    if (m) return `${m[1]}-${m[2]}`;

    // Loose: "งวด2026-01" already covered; add "งวด 2026 01"
    m = t.match(/\b(20\d{2})\s+(0[1-9]|1[0-2])\b/);
    if (m) return `${m[1]}-${m[2]}`;

    return '';
  };

  const detectPaymentType = (s) => {
    const t = normalizeLite(s);

    // Deposit keywords (Thai variants)
    const isDeposit = /(เงินประกัน|ค่าประกัน|มัดจำ|ค่ามัดจำ|ประกันห้อง|ค่าประกันห้อง)/i.test(t);
    if (isDeposit) return 'DEPOSIT';

    // Rent keywords
    const isRent = /(ค่าเช่า|ค่าเช่าห้อง|rent|rental|lease)/i.test(t);
    if (isRent) return 'RENT';

    return 'OTHER';
  };

  const detectTag = (s) => {
    const t = normalizeLite(s);

    // priority: explicit backpay/prepay
    if (/(ย้อนหลัง|จ่ายล่าช้า|ค้างงวด)/i.test(t)) return 'BACKPAY';
    if (/(ล่วงหน้า|จ่ายล่วงหน้า|งวดล่วงหน้า|จ่ายงล่วงหน้า)/i.test(t)) return 'PREPAY';

    // current period signals (Thai)
    if (/(จ่ายงวดนี้|งวดปัจจุบัน)/i.test(t)) return 'CURRENT';

    return 'UNKNOWN';
  };

  const validate = (raw, parsed) => {
    const warnings = [];
    const errors = [];

    const n = parsed.normalized;

    // If contains "งวด" but period_ym missing -> warning (flexible)
    if (/งวด/.test(n) && !parsed.period_ym) {
      warnings.push('พบคำว่า "งวด" แต่ไม่พบรูปแบบปี-เดือน (แนะนำ: 2026-01)');
    }

    // For RENT / DEPOSIT, unit_id should exist; if missing => warning (not hard error)
    if ((parsed.payment_type === 'RENT' || parsed.payment_type === 'DEPOSIT') && !parsed.unit_id) {
      warnings.push('รายการประเภทค่าเช่า/มัดจำ แต่ไม่พบเลขห้อง (เช่น M106)');
    }

    // For RENT, period_ym ideally exists; if missing => warning
    if (parsed.payment_type === 'RENT' && !parsed.period_ym) {
      warnings.push('รายการค่าเช่า แต่ไม่พบงวด (ปี-เดือน) อาจทำให้จับงวดผิด');
    }

    // If very short and OTHER -> warning
    if (parsed.payment_type === 'OTHER' && normalize(n).length <= 3) {
      warnings.push('คำอธิบายสั้นมาก อาจจัดหมวด/ค้นหายาก');
    }

    const ok = errors.length === 0; // currently soft validation only
    return { ok, warnings, errors };
  };

  /** @returns {CorePayParseResult} */
  const parse = (rawText) => {
    const raw = _toStr(rawText);
    const normalizedText = normalize(raw);

    const unit_id = extractUnitId(normalizedText);
    const period_ym = extractPeriodYM(normalizedText);
    const payment_type = detectPaymentType(normalizedText);
    const tag = detectTag(normalizedText);

    const base = {
      raw,
      normalized: normalizedText,
      unit_id,
      period_ym,
      payment_type,
      tag,
      ok: true,
      warnings: [],
      errors: [],
    };

    const v = validate(raw, base);
    base.ok = v.ok;
    base.warnings = v.warnings;
    base.errors = v.errors;

    return base;
  };

  // Expose
  return {
    parse,
    normalize,
    extractUnitId,
    extractPeriodYM,
    detectPaymentType,
    detectTag,
  };
})();

/**
 * Manual test runner (safe)
 * - Runs a few examples and prints to Logger + shows summary.
 */
function COREPAY_RULES_selfTest() {
  const samples = [
    'ค่าเช่าM106  งวด 2026-01 (จ่ายงวดนี้)',
    'ค่าเช่า M49 งวด 2025-12 (ย้อนหลัง)',
    'ค่าเช่า M3 งวด 2026-02 (จ่ายงล่วงหน้า)',
    'เงินประกันห้อง M100',
    'ค่ามัดจำ ห้องM38 ลูกค้าเก่ามัดจำยังไม่ได้คืน ของเก่า 5000 บาท',
    'lazada ค่าน้ำกลั่น',
    'หนังสือ',
    'ค่าเช่า M1งวด 2026-01 (จ่ายงวดนี้)',
    'ค่าเช่า M26 งวด2026-01 (งวดปัจจุบัน)',
  ];

  const results = samples.map(s => COREPAY_RULES.parse(s));

  Logger.log('=== COREPAY RULES SELF TEST ===');
  results.forEach((r, i) => {
    Logger.log(`#${i+1} raw=%s`, r.raw);
    Logger.log('   type=%s tag=%s unit=%s period=%s', r.payment_type, r.tag, r.unit_id, r.period_ym);
    if (r.warnings.length) Logger.log('   warnings=%s', JSON.stringify(r.warnings));
    if (r.errors.length) Logger.log('   errors=%s', JSON.stringify(r.errors));
  });

  const warnCount = results.reduce((a, r) => a + (r.warnings?.length || 0), 0);
  const rentCount = results.filter(r => r.payment_type === 'RENT').length;
  const depCount  = results.filter(r => r.payment_type === 'DEPOSIT').length;
  const othCount  = results.filter(r => r.payment_type === 'OTHER').length;

  SpreadsheetApp.getUi().alert(
    'COREPAY_RULES_selfTest ✅\n' +
    `RENT=${rentCount}, DEPOSIT=${depCount}, OTHER=${othCount}\n` +
    `Warnings=${warnCount}\n\n` +
    'ถ้าผลลัพธ์ผ่าน เดี๋ยวไปขั้นต่อไป: “ผูก Rules เข้ากับการ Sync CORE_PAYMENTS”'
  );
}

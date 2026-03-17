/** Parser.gs — KeepStock v2 (HARDENED)
 * Version: PARSER_2026-01-31A
 *
 * Fix:
 * - Recognize "(งวดปัจจุบัน)" as CURRENT
 * - Broaden CURRENT patterns (งวดปัจจุบัน / จ่ายงวดนี้ / งวดนี้)
 * - Make extractPeriodYM tolerant: "งวด2026-01", "งวด 2026-01", "งวด(2026-01)", "งวด202601"
 */
var KSv2 = KSv2 || {};

KSv2.Parser = {
  /**
   * Extract room code like M1..M999 from free text.
   * Supports: "M26", "m26", "M 26", "M-26", "M_26"
   */
  extractRoom(text) {
    const s = String(text || "");

    // Prefer tolerant matching rather than \b (word-boundary can be flaky with Thai text)
    const m = s.match(/(?:^|[^A-Z0-9])M[\s\-_]*([0-9]{1,3})(?:$|[^0-9])/i);
    if (!m) return "";

    const n = String(Number(m[1])); // normalize leading zeros (e.g., 003 -> 3)
    return `M${n}`.toUpperCase();
  },

  /**
   * Extract period in YYYY-MM from text.
   * Supports:
   * - "งวด 2026-01", "งวด:2026-01", "งวด(2026-01)", "งวด2026-01"
   * - "งวด202601" (YYYYMM)
   */
  extractPeriodYM(text) {
    const s = String(text || "");

    // Case 1: YYYY-MM
    let m = s.match(/งวด\s*[:：]?\s*\(?\s*([12]\d{3})-(\d{2})\s*\)?/);
    if (m) {
      const yyyy = m[1];
      const mm = m[2];
      return `${yyyy}-${mm}`;
    }

    // Case 2: YYYYMM
    m = s.match(/งวด\s*[:：]?\s*\(?\s*([12]\d{3})(\d{2})\s*\)?/);
    if (m) {
      const yyyy = m[1];
      const mm = m[2];
      return `${yyyy}-${mm}`;
    }

    return "";
  },

  /**
   * Backward-compatible classifier (returns ONE primary type string)
   * Priority:
   * - DEPOSIT first (เงินประกัน)
   * - then PREPAY / LATE / CURRENT
   * - else OTHER
   */
  classify(text) {
    const d = this.classifyDetailed(text);
    return d.primary;
  },

  /**
   * Enhanced classifier: returns primary + flags.
   * flags allow external systems/app integrations to use richer semantics later.
   */
  classifyDetailed(text) {
    const raw = String(text || "");
    const s = (KSv2.Util && KSv2.Util.norm) ? KSv2.Util.norm(raw) : raw.trim();

    // ✅ เพิ่ม “งวดปัจจุบัน” ให้เป็น CURRENT แน่นอน
    // (เพื่อรองรับรูปแบบในสรุปบัญชี: "(งวดปัจจุบัน)")
    const flags = {
      deposit: /เงินประกัน/.test(s),

      // keep explicit words
      prepay: /จ่ายล่วงหน้า/.test(s),
      late: /ย้อนหลัง|จ่ายล่าช้า/.test(s),

      // ✅ broaden CURRENT
      // - จ่ายงวดนี้ / งวดนี้ / งวดปัจจุบัน / จ่ายงวดปัจจุบัน
      current: /จ่ายงวดนี้|งวดนี้|งวดปัจจุบัน|จ่ายงวดปัจจุบัน/.test(s),
    };

    // Primary type selection (keep stable for existing logic)
    let primary = "OTHER";
    if (flags.deposit) primary = "DEPOSIT";
    else if (flags.prepay) primary = "PREPAY";
    else if (flags.late) primary = "LATE";
    else if (flags.current) primary = "CURRENT";

    return { primary, flags, normalizedText: s };
  },
};

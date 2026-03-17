/** DbRules.gs — KeepStock v2 (FIXED FINAL) */
var KSv2 = KSv2 || {};

KSv2.DbRules = {
  isMonthly(payCycleText) {
    const s = String(payCycleText || "");
    return /1\s*เดือน/.test(s);
  },

  // IMPORTANT: accept tenant="ว่าง" and payCycle="ว่าง"
  isVacant(payCycleText, tenantName) {
    const pc = String(payCycleText || "").trim();
    const tn = String(tenantName || "").trim();
    const pcVac = (pc === "ห้องว่าง" || pc === "ว่าง");
    const tnVac = (tn === "" || tn === "ว่าง");
    return pcVac && tnVac;
  },

  nonMonthlyStatusLabel(payCycleText) {
    const S = KSv2.CFG.STATUS;
    const s = String(payCycleText || "").trim();
    if (/2\s*เดือน/.test(s)) return S.PAID_2M;
    if (/3\s*เดือน/.test(s)) return S.PAID_3M;
    if (/6\s*เดือน/.test(s)) return S.PAID_6M;
    if (/1\s*ปี/.test(s)) return S.PAID_1Y;
    if (/2\s*ปี/.test(s)) return S.PAID_2Y;
    if (/3\s*ปี/.test(s)) return S.PAID_3Y;
    return s || S.PAID_1Y;
  },

  colorForNonMonthly(payCycleText) {
    const C = KSv2.CFG.COLORS;
    const s = String(payCycleText || "").trim();
    if (/2\s*เดือน/.test(s)) return C.PAID_2M;
    if (/3\s*เดือน/.test(s)) return C.PAID_3M;
    if (/6\s*เดือน/.test(s)) return C.PAID_6M;
    if (/1\s*ปี/.test(s)) return C.PAID_1Y;
    if (/2\s*ปี/.test(s)) return C.PAID_2Y;
    if (/3\s*ปี/.test(s)) return C.PAID_3Y;
    return C.VACANT;
  },

  /**
   * Normalize "dueDate" for monthly cycle.
   * RULE (FIXED):
   * - If dueDateRaw is a REAL Date (has year/month) => USE AS-IS (no shift)
   * - Shift to current month ONLY when user provided day-of-month (29, "29")
   */
  normalizeMonthlyDueDate_(today, dueDateRaw) {
    if (!today) return null;

    const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

    // 1) REAL Date object → respect real month/year (NO SHIFT)
    if (Object.prototype.toString.call(dueDateRaw) === "[object Date]" && !isNaN(dueDateRaw)) {
      return startOfDay(dueDateRaw);
    }

    // 2) Numeric day-of-month (1..31) → shift to current month
    if (typeof dueDateRaw === "number" && isFinite(dueDateRaw)) {
      const day = Math.floor(dueDateRaw);
      if (day >= 1 && day <= 31) {
        const y = today.getFullYear();
        const m = today.getMonth();
        const lastDay = new Date(y, m + 1, 0).getDate();
        return startOfDay(new Date(y, m, Math.min(day, lastDay)));
      }
      // fallback: serial date
      if (KSv2.Util && KSv2.Util.toDate) {
        const d = KSv2.Util.toDate(dueDateRaw);
        return d ? startOfDay(d) : null;
      }
      return null;
    }

    // 3) String cases
    const s = String(dueDateRaw || "").trim();
    if (!s) return null;

    // "29" → day-of-month (shift)
    if (/^\d{1,2}$/.test(s)) {
      const day = Number(s);
      if (day >= 1 && day <= 31) {
        const y = today.getFullYear();
        const m = today.getMonth();
        const lastDay = new Date(y, m + 1, 0).getDate();
        return startOfDay(new Date(y, m, Math.min(day, lastDay)));
      }
    }

    // "dd/mm/yyyy" or "yyyy-mm-dd" → real date (NO SHIFT)
    if (KSv2.Util && KSv2.Util.toDate) {
      const d = KSv2.Util.toDate(s);
      if (d) return startOfDay(d);
    }

    return null;
  },

  computePenalty(today, dueDate) {
    if (!today || !dueDate) return 0;

    const daysOver = (KSv2.Util && KSv2.Util.daysBetween)
      ? KSv2.Util.daysBetween(today, dueDate)
      : null;

    if (daysOver === null) return 0;
    if (daysOver <= 0) return 0;
    if (daysOver >= 1 && daysOver <= 5) return 500;
    return 1000;
  },

  /**
   * Monthly status decision:
   * - paidThisMonthBool => จ่ายแล้ว-เดือนนี้
   * - today <= dueDate => ยังไม่จ่าย
   * - today > dueDate  => ค้างชำระ
   */
  computeMonthlyStatus(today, dueDateRaw, paidThisMonthBool) {
    const S = KSv2.CFG.STATUS;
    if (paidThisMonthBool) return S.PAID_THIS_MONTH;
    if (!today) return S.NOT_DUE_YET;

    const dueDate = this.normalizeMonthlyDueDate_(today, dueDateRaw);
    if (!dueDate) return S.NOT_DUE_YET;

    const t = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    const d = new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate()).getTime();

    if (t <= d) return S.NOT_DUE_YET;
    return S.OVERDUE;
  },
};

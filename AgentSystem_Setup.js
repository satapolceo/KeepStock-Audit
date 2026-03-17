/**
 * Agent System + KeepStock API (Single doGet/doPost)
 * - Ensure ONLY ONE doGet + ONLY ONE doPost exist in the whole project.
 * - Append-only mindset: We keep existing actions and add new ones safely.
 *
 * NEW (non-breaking):
 * - doGet supports: action=status2, action=public (calls KSv2 PublicApi if present)
 * - doGet supports: action=ping (health check)
 * - doPost supports: action=register_agent (AI Studio payload) -> saves into App_Agents
 * - doPost supports: action=crm_customers_by_agent (REAL) -> reads from App_Customer_Contracts
 * - doPost robust JSON parsing for text/plain or application/json
 */

/**
 * ฟังก์ชันสำหรับสร้าง Database เริ่มต้นสำหรับระบบ Agent
 * กด Run ฟังก์ชันนี้ครั้งเดียว ระบบจะสร้าง Tab ใหม่ให้ครบ
 */
function setupAgentSystem() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  var sheetsToCreate = {
    "App_Agents": [
      "AgentID", "Name", "Phone", "LineID", "Password", "BankName", "BankAccount",
      "IDCardNumber", "Address", "CompanyName", "Status", "RegisteredDate",
      "TotalCustomers", "LastActive", "AgentContractLink"
    ],
    "App_Customer_Contracts": [
      "ContractID", "AgentID", "CustomerName", "RoomID", "ContractLink", "CreatedDate", "Status"
    ],
    "App_Requests": [
      "RequestID", "AgentID", "AgentName", "RequestType", "Status", "RequestDate", "ApprovedDate"
    ],
    "App_Config": [
      "Key", "Value", "Description"
    ],
    "App_Marketing": [
      "TemplateID", "ImageURL", "Title", "UploadedDate"
    ],
    "App_Logs": [
      "LogID", "AgentID", "Action", "Detail", "Timestamp"
    ]
  };

  for (var sheetName in sheetsToCreate) {
    var sheet = ss.getSheetByName(sheetName);

    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      sheet.appendRow(sheetsToCreate[sheetName]);
      sheet.getRange(1, 1, 1, sheetsToCreate[sheetName].length)
        .setFontWeight("bold")
        .setBackground("#EFEFEF");

      if (sheetName === "App_Config") {
        sheet.appendRow(["Announcement", "🎉 ยินดีต้อนรับพาร์ทเนอร์ใหม่! สมัครวันนี้รับสิทธิพิเศษทันที", "ข้อความตัววิ่ง"]);
        sheet.appendRow(["PromoTitle", "ค่าคอมมิชชั่นสูงสุดที่คุณไม่เคยเจอมาก่อน!", "หัวข้อโปรโมชั่น"]);
        sheet.appendRow(["PromoTiers", JSON.stringify([
          { name: "Platinum", months: "4 เดือน", condition: "3 ปี (จ่ายครบ)" },
          { name: "Gold", months: "3 เดือน", condition: "2 ปี (จ่ายครบ)" },
          { name: "Silver", months: "2 เดือน", condition: "1 ปี (จ่ายครบ)" },
          { name: "Standard", months: "1 เดือน", condition: "รายเดือน" }
        ]), "JSON ตารางโปรโมชั่น"]);
      }
    }
  }
}

/**
 * KeepStock API: doGet (ONLY ONE)
 * - /exec?action=status   => units from DB (index-based mapping)
 * - /exec?action=all      => dashboard rows from "แดชบอร์ดผู้บริหาร"
 * - /exec?action=summary  => key-value summary
 *
 * NEW (non-breaking):
 * - /exec?action=status2  => units via KSv2_Public_getUnitStatusAPI_() if present
 * - /exec?action=public   => payload via KSv2_Public_getAllAPI_() if present
 * - /exec?action=ping     => health check json
 */
function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : "";

  // NEW: health check
  if (action === "ping") {
    return KS_json({ ok: true, message: "pong", ts: new Date().toISOString() });
  }

  // NEW: route to v2 public api (if file2 exists in project)
  if (action === "status2") {
    if (typeof KSv2_Public_getUnitStatusAPI_ === "function") return KSv2_Public_getUnitStatusAPI_();
    return KS_json({ error: "KSv2_Public_getUnitStatusAPI_ not found (PublicApi.gs missing?)" });
  }
  if (action === "public") {
    if (typeof KSv2_Public_getAllAPI_ === "function") return KSv2_Public_getAllAPI_();
    return KS_json({ error: "KSv2_Public_getAllAPI_ not found (PublicApi.gs missing?)" });
  }

  // existing routes (do not change)
  if (action === "status") return KS_API_getUnitStatus();
  if (action === "all") return KS_API_getDashboardAll();
  if (action === "summary") return KS_API_getDashboardSummary();

  return ContentService
    .createTextOutput("KeepStock API is running. Use ?action=status or ?action=all or ?action=summary or ?action=ping")
    .setMimeType(ContentService.MimeType.TEXT);
}

/**
 * Agent App: doPost (ONLY ONE)
 * Existing actions:
 * - register, login, getData, log
 *
 * NEW (non-breaking):
 * - register_agent (AI Studio) -> save/update in App_Agents
 * - crm_customers_by_agent (REAL) -> reads from App_Customer_Contracts
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.tryLock(10000);

  try {
    var data = KS_safeParseJson_(e); // robust parse
    var action = (data && data.action) ? String(data.action) : "";
    var result = {};
    var ss = SpreadsheetApp.getActiveSpreadsheet();

    // =========================
    // NEW: AI Studio register_agent
    // =========================
    if (action === "register_agent") {
      // support both shapes:
      // 1) {action:"register_agent", data:{...}}
      // 2) {action:"register_agent", ...fields...}
      var userData = (data.data && typeof data.data === "object") ? data.data : data;
      return KS_handleRegisterAgent_(ss, userData);
    }

    // =========================
    // NEW: crm_customers_by_agent (REAL DATA)
    // =========================
    if (action === "crm_customers_by_agent") {
      var agentId = data.agent_id || data.agentId || data.AgentID || "";
      agentId = String(agentId || "").trim();
      return KS_handleCustomersByAgent_(ss, agentId);
    }
     if (action === "ping") {
  return KS_json({ ok:true, action:"ping", message:"pong", now:new Date().toISOString(), version:"GATEWAY_2026-02-03B" });
}


    // =========================
    // EXISTING: register
    // =========================
    if (action === "register") {
      var sheet = ss.getSheetByName("App_Agents");
      if (!sheet) return KS_json({ status: "error", message: "Sheet App_Agents not found. Run setupAgentSystem() once." });

      var newId = "AGT-" + ("000" + (sheet.getLastRow())).slice(-3);

      sheet.appendRow([
        newId, data.fullName, "'" + data.phone, data.lineId || "-", data.password,
        "", "", "", "", "", "PENDING", new Date(), 0, new Date(), ""
      ]);

      result = { status: "success", message: "สมัครสมาชิกเรียบร้อย", agentId: newId };
      return KS_json(result);
    }

    // =========================
    // EXISTING: login
    // =========================
    if (action === "login") {
      var sheetLogin = ss.getSheetByName("App_Agents");
      if (!sheetLogin) return KS_json({ status: "error", message: "Sheet App_Agents not found. Run setupAgentSystem() once." });

      var rows = sheetLogin.getDataRange().getValues();
      var foundUser = null;

      for (var i = 1; i < rows.length; i++) {
        if (String(rows[i][2]) === String(data.phone) && String(rows[i][4]) === String(data.password)) {
          foundUser = { id: rows[i][0], name: rows[i][1], status: rows[i][10] };
          break;
        }
      }

      if (foundUser) {
        KS_logAgentActivity(foundUser.id, "LOGIN", "เข้าสู่ระบบสำเร็จ");
        result = { status: "success", user: foundUser };
      } else {
        result = { status: "error", message: "เบอร์โทรหรือรหัสผ่านไม่ถูกต้อง" };
      }
      return KS_json(result);
    }

    // =========================
    // EXISTING: getData
    // =========================
    if (action === "getData") {
      var configSheet = ss.getSheetByName("App_Config");
      var marketSheet = ss.getSheetByName("App_Marketing");

      if (!configSheet || !marketSheet) {
        return KS_json({ status: "error", message: "Missing App_Config or App_Marketing. Run setupAgentSystem() once." });
      }

      var configData = {};
      var cRows = configSheet.getDataRange().getValues();
      for (var ci = 1; ci < cRows.length; ci++) configData[cRows[ci][0]] = cRows[ci][1];

      var templates = [];
      var mRows = marketSheet.getDataRange().getValues();
      for (var mi = 1; mi < mRows.length; mi++) {
        templates.push({ id: mRows[mi][0], src: mRows[mi][1], title: mRows[mi][2] });
      }

      // ใช้ชุดเดียวกับ API status เพื่อให้ข้อมูลห้อง “ตรงกัน”
      var units = KS_API_getUnitStatus_(ss);

      result = { status: "success", config: configData, templates: templates, units: units };
      return KS_json(result);
    }

    // =========================
    // EXISTING: log
    // =========================
    if (action === "log") {
      KS_logAgentActivity(data.agentId, data.activityType, data.detail);
      return KS_json({ status: "success" });
    }

    return KS_json({ status: "error", message: "Unknown action (POST)", got: action || null });

  } catch (err) {
    return KS_json({ status: "error", message: String(err) });
  } finally {
    lock.releaseLock();
  }
}

/** ---------------------------
 * NEW: helpers (safe, non-breaking)
 * --------------------------*/

/** robust parse JSON (supports text/plain / application/json) */
function KS_safeParseJson_(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : "";
    if (!raw) return {};
    return JSON.parse(raw);
  } catch (err) {
    // if parsing fails, return empty object rather than crash
    return {};
  }
}

/**
 * NEW: register_agent handler (AI Studio)
 * Saves into App_Agents (existing sheet) with safe update-or-insert
 */
function KS_handleRegisterAgent_(ss, userData) {
  var sh = ss.getSheetByName("App_Agents");
  if (!sh) return KS_json({ status: "error", message: "Sheet App_Agents not found. Run setupAgentSystem() once." });

  var rows = sh.getDataRange().getValues();
  var rowIndex = -1;

  var agentId = userData.agentId || userData.AgentID || "";
  var phone = userData.phone || userData.Phone || "";

  // normalize phone for matching
  var phoneNorm = phone ? String(phone).replace(/^'/, "").trim() : "";

  for (var r = 1; r < rows.length; r++) {
    var row = rows[r];
    var rowAgentId = row[0] ? String(row[0]).trim() : "";
    var rowPhone = row[2] ? String(row[2]).replace(/^'/, "").trim() : "";
    if ((agentId && rowAgentId === String(agentId)) || (phoneNorm && rowPhone === phoneNorm)) {
      rowIndex = r + 1;
      break;
    }
  }

  // App_Agents columns:
  // 0 AgentID
  // 1 Name
  // 2 Phone
  // 3 LineID
  // 4 Password
  // 5 BankName
  // 6 BankAccount
  // 7 IDCardNumber
  // 8 Address
  // 9 CompanyName
  // 10 Status
  // 11 RegisteredDate
  // 12 TotalCustomers
  // 13 LastActive
  // 14 AgentContractLink

  var finalAgentId = agentId || (rows.length > 1 ? "AGT-" + ("000" + (sh.getLastRow())).slice(-3) : "AGT-001");

  var rowData = [
    finalAgentId,
    userData.name || userData.fullName || userData.Name || userData.company || "",
    phoneNorm ? ("'" + phoneNorm) : "",
    userData.line || userData.lineId || userData.LineID || "-",
    userData.password || userData.Password || "-", // if not provided
    userData.bankName || userData.BankName || "",
    userData.bankAccount || userData.BankAccount || "",
    userData.idCard || userData.idCardNumber || userData.IDCardNumber || "",
    userData.address || userData.Address || "",
    userData.companyName || userData.CompanyName || "",
    userData.status || userData.Status || "PENDING",
    userData.registerDate || userData.RegisteredDate || new Date(),
    Number(userData.totalCustomers || userData.TotalCustomers || 0),
    new Date(),
    userData.contractUrl || userData.AgentContractLink || ""
  ];

  if (rowIndex > 0) {
    sh.getRange(rowIndex, 1, 1, rowData.length).setValues([rowData]);
    return KS_json({ status: "success", message: "Updated agent", agentId: finalAgentId });
  } else {
    sh.appendRow(rowData);
    return KS_json({ status: "success", message: "Created agent", agentId: finalAgentId });
  }
}

/**
 * NEW: crm_customers_by_agent (REAL DATA)
 * Reads from App_Customer_Contracts
 * Columns: ContractID, AgentID, CustomerName, RoomID, ContractLink, CreatedDate, Status
 */
function KS_handleCustomersByAgent_(ss, agentId) {
  if (!agentId) return KS_json({ status: "error", message: "agent_id is required" });

  var sh = ss.getSheetByName("App_Customer_Contracts");
  if (!sh) return KS_json({ status: "error", message: "Sheet App_Customer_Contracts not found. Run setupAgentSystem() once." });

  var values = sh.getDataRange().getValues();
  if (values.length <= 1) {
    return KS_json({ status: "success", agent_id: agentId, count: 0, items: [] });
  }

  var header = values[0].map(function (x) { return String(x || "").trim(); });
  function idxOf_(name) { return header.indexOf(name); }

  var IDX_AGENT = idxOf_("AgentID");
  var IDX_CNAME = idxOf_("CustomerName");
  var IDX_ROOM  = idxOf_("RoomID");
  var IDX_CID   = idxOf_("ContractID");
  var IDX_LINK  = idxOf_("ContractLink");
  var IDX_DATE  = idxOf_("CreatedDate");
  var IDX_STAT  = idxOf_("Status");

  if (IDX_AGENT < 0) return KS_json({ status: "error", message: "Column AgentID not found in App_Customer_Contracts" });

  var seen = {};
  var items = [];

  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var rowAgent = String(row[IDX_AGENT] || "").trim();
    if (rowAgent !== agentId) continue;

    var name = (IDX_CNAME >= 0) ? String(row[IDX_CNAME] || "").trim() : "";
    var room = (IDX_ROOM  >= 0) ? String(row[IDX_ROOM]  || "").trim() : "";
    var key = name + "@" + room;
    if (seen[key]) continue;
    seen[key] = true;

    items.push({
      customer_name: name,
      room_id: room,
      contract_id: (IDX_CID >= 0) ? String(row[IDX_CID] || "").trim() : "",
      contract_link: (IDX_LINK >= 0) ? String(row[IDX_LINK] || "").trim() : "",
      created_date: (IDX_DATE >= 0) ? row[IDX_DATE] : "",
      status: (IDX_STAT >= 0) ? String(row[IDX_STAT] || "").trim() : ""
    });
  }

  return KS_json({
    status: "success",
    agent_id: agentId,
    count: items.length,
    items: items
  });
}

/** ---------------------------
 * KeepStock API internals (existing)
 * --------------------------*/

/**
 * API: status
 * Output: [{id,name,price,area,status,number}]
 */
function KS_API_getUnitStatus() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return KS_json(KS_API_getUnitStatus_(ss));
}

function KS_API_getUnitStatus_(ss) {
  var sheet = ss.getSheetByName("DB");
  if (!sheet) return [{ error: "Sheet 'DB' not found" }];

  var data = sheet.getDataRange().getValues();
  var units = [];

  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var id = row[0];
    if (!id) continue;

    // DB mapping (ตามที่บอสใช้อยู่)
    var area = row[1] || 0;     // Col B
    var tenant = String(row[2] || "").trim(); // Col C
    var payChk = String(row[6] || "").trim(); // Col G
    var price = row[7] || 0;    // Col H
    var statusV = String(row[21] || "").trim(); // Col V (index 21)

    var isAvailable =
      tenant.indexOf("ว่าง") !== -1 ||
      payChk.indexOf("ห้องว่าง") !== -1 ||
      statusV.indexOf("ว่าง") !== -1 ||
      statusV.indexOf("ห้องว่าง") !== -1;

    units.push({
      id: String(id),
      name: String(id),
      price: Number(price) || 0,
      area: Number(area) || 0,
      status: isAvailable ? "AVAILABLE" : "OCCUPIED",
      number: parseInt(String(id).replace(/[^\d]/g, ""), 10) || 0
    });
  }

  return units;
}

/**
 * API: all  (แบบเดิม)
 * Output: {sheet:"แดชบอร์ดผู้บริหาร", rows:[{row,label,value}]}
 */
function KS_API_getDashboardAll() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetName = "แดชบอร์ดผู้บริหาร";
  var sh = ss.getSheetByName(sheetName);
  if (!sh) return KS_json({ error: "Sheet '" + sheetName + "' not found" });

  var range = sh.getDataRange();
  var values = range.getDisplayValues();
  var rich = range.getRichTextValues(); // เพื่อดึงลิงก์ถ้ามี

  var out = [];
  var lastRow = values.length;

  // อ่าน “2 คอลัมน์แรก” เป็นหลัก: A=label, B=value
  for (var r = 1; r <= lastRow; r++) {
    var label = (values[r - 1] && values[r - 1][0]) ? String(values[r - 1][0]).trim() : "";
    var value = (values[r - 1] && values[r - 1][1]) ? String(values[r - 1][1]).trim() : "";

    // ถ้ามีลิงก์ในคอลัมน์ B ให้ส่งเป็นลิงก์แทน
    try {
      if (rich && rich[r - 1] && rich[r - 1][1]) {
        var link = rich[r - 1][1].getLinkUrl();
        if (link) value = link;
      }
    } catch (e2) {}

    if (!label && !value) continue;

    out.push({ row: r, label: label, value: value });
  }

  return KS_json({ sheet: sheetName, rows: out });
}

/**
 * API: summary (ใหม่)  ✅ key-value อ่านง่าย
 */
function KS_API_getDashboardSummary() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetName = "แดชบอร์ดผู้บริหาร";
  var sh = ss.getSheetByName(sheetName);
  if (!sh) return KS_json({ error: "Sheet '" + sheetName + "' not found" });

  var grid = sh.getDataRange().getDisplayValues();

  function findRightValue_(needle) {
    for (var r = 0; r < grid.length; r++) {
      for (var c = 0; c < grid[r].length; c++) {
        if (String(grid[r][c] || "").trim() === needle) {
          return (grid[r][c + 1] != null) ? String(grid[r][c + 1]).trim() : "";
        }
      }
    }
    return "";
  }

  function toNumber_(s) {
    var t = String(s || "").replace(/,/g, "").trim();
    var n = parseFloat(t);
    return isNaN(n) ? 0 : n;
  }

  function readMetricByLabel_(labelText) {
    for (var r = 0; r < grid.length - 1; r++) {
      for (var c = 0; c < grid[r].length; c++) {
        if (String(grid[r][c] || "").trim() === labelText) {
          return toNumber_(grid[r + 1][c]);
        }
      }
    }
    return 0;
  }

  var updatedAt = findRightValue_("อัปเดตล่าสุด:");
  var monthRef = findRightValue_("เดือนอ้างอิง:");

  var metrics = {
    vacant: readMetricByLabel_("🏠 ห้องว่าง"),
    overdue: readMetricByLabel_("🚨 ค้างชำระ"),
    bill_tomorrow: readMetricByLabel_("🧾 พรุ่งนี้วางบิล"),
    collect_tomorrow: readMetricByLabel_("💰 พรุ่งนี้เก็บเงิน"),
    contract_expiring_30d: readMetricByLabel_("📌 สัญญาใกล้หมด 30 วัน"),
    total_alerts: readMetricByLabel_("📍 รวมแจ้งเตือน"),

    income_selected_month: readMetricByLabel_("📥 รายรับเดือนที่เลือก"),
    expense_selected_month: readMetricByLabel_("📤 รายจ่ายเดือนที่เลือก"),
    net_selected_month: readMetricByLabel_("📊 สุทธิเดือนที่เลือก"),

    income_year: readMetricByLabel_("📥 รายรับทั้งปี"),
    expense_year: readMetricByLabel_("📤 รายจ่ายทั้งปี"),
    net_year: readMetricByLabel_("📊 สุทธิทั้งปี")
  };

  return KS_json({
    sheet: sheetName,
    updated_at: updatedAt,
    month_ref: monthRef,
    metrics: metrics
  });
}

/** logs */
function KS_logAgentActivity(agentId, action, detail) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("App_Logs");
  if (sheet) sheet.appendRow([new Date().getTime(), agentId, action, detail, new Date()]);
}

/** JSON helper */
function KS_json(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

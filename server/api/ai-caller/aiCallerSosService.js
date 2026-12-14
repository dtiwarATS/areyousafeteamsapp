/**
 * AICaller SOS query — vw_LegacyAssistance only.
 * Additive surface for Org Safety Assistant; does not call or change tab/SOS handlers.
 */
const sql = require("mssql");
const poolPromise = require("../../db/dbConn");

function trimOrNull(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s || null;
}

function clampSinceDays(sinceDays) {
  let days = Number(sinceDays);
  if (!Number.isFinite(days) || days <= 0) days = 7;
  return Math.min(Math.floor(days), 365);
}

function normalizeStatusFilter(status) {
  const s = String(status || "open").trim().toLowerCase();
  if (s === "all" || s === "any") return "all";
  if (s === "closed" || s === "close") return "closed";
  return "open";
}

function toIso(v) {
  if (v == null || v === "") return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString();
  const d = new Date(v);
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  return null;
}

function median(nums) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10;
  }
  return Math.round(sorted[mid] * 10) / 10;
}

/**
 * Shared FROM/WHERE for SOS list + stats.
 */
function appendSosFilters(req, { teamId, sinceDays, statusFilter, city }) {
  req.input("teamId", sql.NVarChar(256), String(teamId));
  req.input("sinceDays", sql.Int, sinceDays);

  let where = `
    WHERE a.TenantId = (SELECT TenantId FROM dbo.Team WHERE TeamId = @teamId)
      AND TRY_CONVERT(datetime, a.requested_date) IS NOT NULL
      AND TRY_CONVERT(datetime, a.requested_date) >= DATEADD(day, -@sinceDays, GETUTCDATE())
  `;

  if (statusFilter === "open") {
    where += ` AND LOWER(LTRIM(RTRIM(ISNULL(a.status, 'open')))) IN ('open', '') `;
  } else if (statusFilter === "closed") {
    where += ` AND LOWER(LTRIM(RTRIM(ISNULL(a.status, '')))) = 'closed' `;
  }

  if (city) {
    req.input("city", sql.NVarChar(256), `%${city}%`);
    where += `
      AND (
        ISNULL(u.CITY, '') LIKE @city
        OR ISNULL(u.DYNAMIC_LOCATION, '') LIKE @city
      )
    `;
  }

  return where;
}

/**
 * List SOS events for the mapped Teams team.
 */
async function getSosEvents({ teamId, status, city, location, sinceDays }) {
  const days = clampSinceDays(sinceDays);
  const statusFilter = normalizeStatusFilter(status);
  const cityFilter = trimOrNull(city) || trimOrNull(location) || "";
  const events = [];

  try {
    const pool = await poolPromise;
    const req = pool.request();
    const where = appendSosFilters(req, {
      teamId,
      sinceDays: days,
      statusFilter,
      city: cityFilter || null,
    });

    const sqlText = `
      SELECT TOP 40
        a.id AS sosId,
        u.user_name AS requesterName,
        u.CITY AS city,
        u.COUNTRY AS country,
        u.DEPARTMENT AS department,
        NULLIF(LTRIM(RTRIM(u.DYNAMIC_LOCATION)), '') AS dynamicLocation,
        ISNULL(NULLIF(LTRIM(RTRIM(a.status)), ''), 'Open') AS status,
        TRY_CONVERT(datetime, a.requested_date) AS requestedAt,
        NULLIF(LTRIM(RTRIM(a.comments)), '') AS comments,
        (
          SELECT TOP 1 tu.user_name
          FROM dbo.vw_LegacyTeamsUser tu
          WHERE tu.user_aadobject_id = a.FIRST_RESPONDER
            AND LTRIM(RTRIM(ISNULL(tu.user_name, ''))) <> ''
        ) AS firstResponderName,
        a.FIRST_RESPONDER_RESPONDED_AT AS respondedAt,
        TRY_CONVERT(datetime, a.closed_at) AS closedAt,
        (
          SELECT TOP 1 tu.user_name
          FROM dbo.vw_LegacyTeamsUser tu
          WHERE tu.user_aadobject_id = a.closed_by_user
            AND LTRIM(RTRIM(ISNULL(tu.user_name, ''))) <> ''
        ) AS closedByName,
        CASE
          WHEN a.FIRST_RESPONDER_RESPONDED_AT IS NOT NULL
            AND TRY_CONVERT(datetime, a.requested_date) IS NOT NULL
          THEN DATEDIFF(
            minute,
            TRY_CONVERT(datetime, a.requested_date),
            TRY_CONVERT(datetime, a.FIRST_RESPONDER_RESPONDED_AT)
          )
          ELSE NULL
        END AS responseTimeMinutes
      FROM dbo.vw_LegacyAssistance a
      OUTER APPLY (SELECT TOP 1 x.* FROM dbo.vw_LegacyTeamsUser x
                   WHERE x.user_id = a.user_id AND x.tenantid = a.TenantId ORDER BY x.team_id) u
      ${where}
      ORDER BY TRY_CONVERT(datetime, a.requested_date) DESC, a.id DESC
    `;

    const result = await req.query(sqlText);
    for (const row of result.recordset || []) {
      const mins =
        row.responseTimeMinutes != null && Number.isFinite(Number(row.responseTimeMinutes))
          ? Number(row.responseTimeMinutes)
          : null;
      events.push({
        sosId: row.sosId,
        requesterName: row.requesterName || "Unknown",
        city: row.city || undefined,
        country: row.country || undefined,
        department: row.department || undefined,
        location: row.dynamicLocation || row.city || undefined,
        status: row.status || "Open",
        description: row.comments || undefined,
        comment: row.comments || undefined,
        requestedAt: toIso(row.requestedAt),
        firstResponderName: row.firstResponderName || undefined,
        respondedAt: toIso(row.respondedAt),
        closedAt: toIso(row.closedAt),
        closedByName: row.closedByName || undefined,
        responseTimeMinutes: mins,
      });
    }
    console.log("[ai-caller] getSosEvents", {
      teamId,
      sinceDays: days,
      statusFilter,
      city: cityFilter || undefined,
      count: events.length,
    });
  } catch (err) {
    console.warn("[ai-caller] getSosEvents failed:", err.message);
  }

  return {
    source: events.length ? "org_data" : "none",
    sinceDays: days,
    statusFilter,
    location: cityFilter || undefined,
    events,
    teamId,
  };
}

/**
 * Aggregate SOS stats for the mapped Teams team.
 */
async function getSosStats({ teamId, city, location, sinceDays }) {
  const days = clampSinceDays(sinceDays);
  const cityFilter = trimOrNull(city) || trimOrNull(location) || "";

  const empty = {
    source: "none",
    sinceDays: days,
    location: cityFilter || undefined,
    total: 0,
    openCount: 0,
    closedCount: 0,
    respondedCount: 0,
    unrespondedCount: 0,
    avgResponseTimeMinutes: null,
    medianResponseTimeMinutes: null,
    teamId,
  };

  try {
    const pool = await poolPromise;
    const req = pool.request();
    const where = appendSosFilters(req, {
      teamId,
      sinceDays: days,
      statusFilter: "all",
      city: cityFilter || null,
    });

    const sqlText = `
      SELECT
        a.id AS sosId,
        LOWER(LTRIM(RTRIM(ISNULL(a.status, 'open')))) AS statusNorm,
        CASE
          WHEN a.FIRST_RESPONDER_RESPONDED_AT IS NOT NULL
            AND TRY_CONVERT(datetime, a.requested_date) IS NOT NULL
          THEN DATEDIFF(
            minute,
            TRY_CONVERT(datetime, a.requested_date),
            TRY_CONVERT(datetime, a.FIRST_RESPONDER_RESPONDED_AT)
          )
          ELSE NULL
        END AS responseTimeMinutes
      FROM dbo.vw_LegacyAssistance a
      OUTER APPLY (SELECT TOP 1 x.* FROM dbo.vw_LegacyTeamsUser x
                   WHERE x.user_id = a.user_id AND x.tenantid = a.TenantId ORDER BY x.team_id) u
      ${where}
    `;

    const result = await req.query(sqlText);
    const rows = result.recordset || [];
    if (!rows.length) {
      console.log("[ai-caller] getSosStats", { teamId, sinceDays: days, total: 0 });
      return empty;
    }

    let openCount = 0;
    let closedCount = 0;
    const responseMins = [];
    for (const row of rows) {
      const st = row.statusNorm || "open";
      if (st === "closed") closedCount += 1;
      else openCount += 1;
      if (row.responseTimeMinutes != null && Number.isFinite(Number(row.responseTimeMinutes))) {
        const m = Number(row.responseTimeMinutes);
        if (m >= 0) responseMins.push(m);
      }
    }

    const respondedCount = responseMins.length;
    const unrespondedCount = rows.length - respondedCount;
    const avg =
      respondedCount > 0
        ? Math.round((responseMins.reduce((a, b) => a + b, 0) / respondedCount) * 10) / 10
        : null;

    const payload = {
      source: "org_data",
      sinceDays: days,
      location: cityFilter || undefined,
      total: rows.length,
      openCount,
      closedCount,
      respondedCount,
      unrespondedCount,
      avgResponseTimeMinutes: avg,
      medianResponseTimeMinutes: median(responseMins),
      teamId,
    };
    console.log("[ai-caller] getSosStats", {
      teamId,
      sinceDays: days,
      total: payload.total,
      avgResponseTimeMinutes: avg,
    });
    return payload;
  } catch (err) {
    console.warn("[ai-caller] getSosStats failed:", err.message);
    return { ...empty, error: err.message };
  }
}

/**
 * Thin helpers that call existing Tab SOS HTTP APIs (no duplicated routing logic).
 */
function getTabBaseUrl() {
  return (
    process.env.BASE_URL ||
    (process.env.serviceUrl && String(process.env.serviceUrl).replace("/api/messages", "")) ||
    ""
  );
}

/**
 * Preview officers via existing getEmergencyContactUsers API.
 */
async function listSosOfficers({ userAadObjId, teamId }) {
  const axios = require("axios");
  const baseUrl = getTabBaseUrl();
  if (!baseUrl) {
    return { source: "none", error: "BASE_URL not configured", officers: [], count: 0 };
  }
  if (!userAadObjId || !teamId) {
    return { source: "none", error: "userAadObjId and teamId are required", officers: [], count: 0 };
  }

  const url =
    `${baseUrl}/areyousafetabhandler/getEmergencyContactUsers` +
    `?userId=${encodeURIComponent(userAadObjId)}&teamid=${encodeURIComponent(teamId)}`;
  const res = await axios.get(url, { validateStatus: () => true });
  const data = res.data;
  if (!data || !Array.isArray(data)) {
    return { source: "none", officers: [], count: 0, error: "No safety officers configured" };
  }

  const contactsRaw = Array.isArray(data[0]) ? data[0] : data;
  const initiatorKey = String(userAadObjId).trim().toLowerCase();
  const seen = new Set();
  const officers = [];
  for (const item of contactsRaw) {
    if (!item || typeof item !== "object") continue;
    const aadId = item.user_aadobject_id != null ? String(item.user_aadobject_id).trim() : "";
    if (!aadId) continue;
    const key = aadId.toLowerCase();
    if (key === initiatorKey || seen.has(key)) continue;
    seen.add(key);
    officers.push({
      id: aadId,
      name: item.user_name || aadId,
      email: item.email || undefined,
    });
  }

  return {
    source: officers.length ? "org_data" : "none",
    officers,
    count: officers.length,
    teamId,
  };
}

/**
 * Send SOS by calling existing requestAssistance + sendNeedAssistanceProactiveMessage
 * (same sequence as desktop socket handleSosRequest).
 */
async function sendSosViaExistingApis({ userAadObjId, userName, teamId, message }) {
  const axios = require("axios");
  const moment = require("moment");
  const baseUrl = getTabBaseUrl();
  if (!baseUrl) {
    return { error: "BASE_URL not configured", source: "none" };
  }
  if (!userAadObjId || !teamId) {
    return { error: "userAadObjId and teamId are required", source: "none" };
  }

  const displayName = String(userName || "Safety Assistant user").trim() || "User";
  const teamIdParam = teamId;
  const ts = moment().format("MM-DD-YYYY hh:mm A");

  const step1Url =
    `${baseUrl}/areyousafetabhandler/requestAssistance/` +
    `?userId=${encodeURIComponent(userAadObjId)}` +
    `&ts=${encodeURIComponent(ts)}` +
    `&teamid=${encodeURIComponent(teamIdParam)}`;
  const step1Res = await axios.get(step1Url, { validateStatus: () => true });
  const step1Data = step1Res.data;
  if (
    step1Data === "no safety officers" ||
    (typeof step1Data === "object" && !step1Data?.id)
  ) {
    return {
      error:
        step1Data === "no safety officers"
          ? "No safety officers configured"
          : "Failed to create assistance record",
      source: "none",
    };
  }

  const sosRequestId = typeof step1Data === "object" ? step1Data.id : step1Data;
  if (!sosRequestId) {
    return { error: "Invalid requestAssistance response", source: "none" };
  }

  const officersPreview = await listSosOfficers({ userAadObjId, teamId: teamIdParam });
  const notifyList = officersPreview.officers || [];
  const sentToNames =
    (typeof step1Data === "object" && step1Data.sent_to_names) ||
    notifyList.map((a) => a.name || a.id).filter(Boolean).join(", ");

  const comment = message != null ? String(message).trim() : "";

  const incData = [
    notifyList.map((o) => ({
      user_aadobject_id: o.id,
      user_name: o.name,
      email: o.email,
    })),
    [{ user_id: userAadObjId, user_name: displayName }],
  ];
  const step2Url =
    `${baseUrl}/areyousafetabhandler/sendNeedAssistanceProactiveMessage/` +
    `?userId=${encodeURIComponent(userAadObjId)}` +
    `&teamId=${encodeURIComponent(teamIdParam)}` +
    `&requestAssistance=${encodeURIComponent(sosRequestId)}` +
    `&issendemail=true`;

  const step2Res = await axios.post(
    step2Url,
    { data: { adminlist: JSON.stringify(incData), ulocData: null } },
    { headers: { "Content-Type": "application/json" }, validateStatus: () => true }
  );

  console.log("[ai-caller] sendSosViaExistingApis", {
    sosRequestId,
    officerCount: notifyList.length,
    step2Status: step2Res.status,
  });

  return {
    source: "org_data",
    sosId: sosRequestId,
    sentTo: notifyList.length,
    sentToNames,
    officers: notifyList,
    caption: `SOS sent to ${notifyList.length || "safety"} officer${notifyList.length === 1 ? "" : "s"}.`,
    message: comment || undefined,
  };
}

/**
 * Close an SOS / need-assistance record for the mapped Teams team.
 * Updates vw_LegacyAssistance only (does not send Teams cards).
 */
async function closeSos({ teamId, sosId, closedByUserAad, closedByUserName }) {
  const id = Number(sosId);
  if (!Number.isFinite(id) || id <= 0) {
    return { error: "Invalid sosId", ok: false };
  }
  const closerAad = trimOrNull(closedByUserAad);
  if (!closerAad) {
    return { error: "closedByUserAad is required", ok: false };
  }

  try {
    const pool = await poolPromise;
    const existing = await pool
      .request()
      .input("sosId", sql.Int, id)
      .input("teamId", sql.NVarChar(256), String(teamId))
      .query(`
        SELECT TOP 1
          a.id AS sosId,
          ISNULL(NULLIF(LTRIM(RTRIM(a.status)), ''), 'Open') AS status
        FROM dbo.vw_LegacyAssistance a
        WHERE a.id = @sosId
          AND a.TenantId = (SELECT TenantId FROM dbo.Team WHERE TeamId = @teamId)
      `);
    const row = existing.recordset?.[0];
    if (!row) {
      return { error: "SOS event not found for this team", ok: false };
    }
    if (String(row.status || "").toLowerCase() === "closed") {
      return {
        ok: true,
        alreadyClosed: true,
        sosId: id,
        status: "Closed",
        closedByName: closedByUserName || undefined,
      };
    }

    const closedAt = new Date();
    await pool
      .request()
      .input("sosId", sql.Int, id)
      .input("teamId", sql.NVarChar(256), String(teamId))
      .input("closedBy", sql.NVarChar(256), closerAad)
      .input("closedAt", sql.DateTime, closedAt)
      .query(`
        UPDATE dbo.vw_LegacyAssistance
        SET status = 'Closed',
            closed_by_user = @closedBy,
            closed_at = @closedAt
        WHERE id = @sosId
          AND TenantId = (SELECT TenantId FROM dbo.Team WHERE TeamId = @teamId)
      `);

    return {
      ok: true,
      sosId: id,
      status: "Closed",
      closedAt: closedAt.toISOString(),
      closedByName: closedByUserName || undefined,
    };
  } catch (err) {
    console.warn("[ai-caller] closeSos failed:", err.message);
    return { error: err.message || "Failed to close SOS", ok: false };
  }
}

module.exports = {
  getSosEvents,
  getSosStats,
  listSosOfficers,
  sendSosViaExistingApis,
  closeSos,
};

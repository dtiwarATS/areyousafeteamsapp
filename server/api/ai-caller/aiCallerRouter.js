/**
 * AICaller router — limited surface for Org Safety Assistant.
 * Mounted at /api/ai-caller. Does not alter existing /areyousafetabhandler routes.
 */
const express = require("express");
const { requireAiCallerAuth } = require("./aiCallerAuth");
const service = require("./aiCallerSafetyCheckService");
const advisory = require("./aiCallerAdvisoryService");
const sos = require("./aiCallerSosService");

const router = express.Router();
router.use(requireAiCallerAuth);

function requireMappedIds(req, res) {
  const tenantId = req.query.tenantId || req.body?.teamsTenantId;
  const teamId = req.query.teamId || req.body?.teamsTeamId;
  if (!tenantId || !teamId) {
    res.status(400).json({ error: "tenantId and teamId are required (mapped from Safety Assistant ORG)" });
    return null;
  }
  return { tenantId, teamId };
}

/** Multi-filter people lookup (replaces users-by-city / country / department / at-location). */
router.get("/users", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const result = await service.listUsers({
    teamId: ids.teamId,
    tenantId: ids.tenantId,
    city: req.query.city,
    country: req.query.country,
    state: req.query.state,
    department: req.query.department,
    name: req.query.name,
    locationMode: req.query.locationMode || "effective",
    includeConfigured: String(req.query.includeConfigured || "").toLowerCase() === "true",
  });
  if (result.error && result.count === 0 && !result.users?.length) {
    return res.status(400).json(result);
  }
  res.json(result);
});

/** Distinct city/country/state/department with counts (people and/or LOCATION_CONFIGURATION). */
router.get("/distinct-values", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const field = req.query.field || "";
  if (!String(field).trim()) {
    return res.status(400).json({ error: "field is required (city|country|state|department)" });
  }
  const result = await service.listDistinctValues({
    teamId: ids.teamId,
    tenantId: ids.tenantId,
    field,
    scopedField: req.query.scopedField,
    scopedValue: req.query.scopedValue,
    source: req.query.source || "people",
  });
  if (result.error && !result.values?.length) {
    return res.status(400).json(result);
  }
  res.json(result);
});

router.post("/safety-check", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  if (!req.body?.userAadObjId) {
    return res.status(400).json({ error: "userAadObjId is required" });
  }
  try {
    const result = await service.createAndSendSafetyCheck({
      ...req.body,
      teamsTenantId: ids.tenantId,
      teamsTeamId: ids.teamId,
      city: req.body.city,
      country: req.body.country,
      state: req.body.state,
      department: req.body.department,
      memberIds: req.body.memberIds,
      title: req.body.title,
      message: req.body.message,
      userAadObjId: req.body.userAadObjId,
    });
    if (result?.error) {
      return res.status(400).json(result);
    }
    if (result?.stub) {
      return res.status(503).json({
        ...result,
        error: result.message || "Safety check send is unavailable",
      });
    }
    res.json(result);
  } catch (err) {
    console.error("[ai-caller] safety-check error", err);
    res.status(500).json({ error: err.message || "Failed to send safety check" });
  }
});

router.get("/checkin-status", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const incidentId = req.query.incidentId;
  const name =
    typeof req.query.name === "string" && req.query.name.trim()
      ? req.query.name.trim()
      : undefined;
  const location =
    typeof req.query.location === "string" && req.query.location.trim()
      ? req.query.location.trim()
      : undefined;
  const statusFilter =
    typeof req.query.statusFilter === "string" && req.query.statusFilter.trim()
      ? req.query.statusFilter.trim()
      : undefined;
  const result = await service.getCheckinStatus({
    teamId: ids.teamId,
    incidentId: incidentId || undefined,
    userAadObjId: req.query.userAadObjId,
    name,
    location,
    statusFilter,
  });
  if (result?.error) {
    return res.status(result.error.includes("No safety-check") || result.error.includes("not found") ? 404 : 400).json(result);
  }
  res.json(result);
});

router.get("/weather-alerts", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const location = String(req.query.location || "").trim();
  if (!location) {
    return res.status(400).json({ error: "location is required", source: "none", advisories: [] });
  }
  try {
    const result = await advisory.getWeatherAlertsForAiCaller({
      tenantId: ids.tenantId,
      teamId: ids.teamId,
      location,
    });
    res.json(result);
  } catch (err) {
    console.error("[ai-caller] weather-alerts error", err);
    res.status(500).json({
      error: err.message || "Failed to fetch weather alerts",
      source: "none",
      location,
      advisories: [],
    });
  }
});

router.get("/travel-advisories", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const location = String(req.query.location || "").trim();
  if (!location) {
    return res.status(400).json({ error: "location is required", source: "none", advisories: [] });
  }
  try {
    const result = await advisory.getTravelAdvisoriesForAiCaller({
      tenantId: ids.tenantId,
      teamId: ids.teamId,
      location,
    });
    res.json(result);
  } catch (err) {
    console.error("[ai-caller] travel-advisories error", err);
    res.status(500).json({
      error: err.message || "Failed to fetch travel advisories",
      source: "none",
      location,
      advisories: [],
    });
  }
});

router.get("/active-incidents", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const location = req.query.location != null ? String(req.query.location).trim() : "";
  const sinceDaysRaw = req.query.sinceDays != null ? Number(req.query.sinceDays) : undefined;
  const sinceDays =
    sinceDaysRaw != null && Number.isFinite(sinceDaysRaw) ? sinceDaysRaw : undefined;
  try {
    const result = await service.getActiveIncidents({
      tenantId: ids.tenantId,
      teamId: ids.teamId,
      location: location || undefined,
      sinceDays,
    });
    res.json(result);
  } catch (err) {
    console.error("[ai-caller] active-incidents error", err);
    res.status(500).json({
      error: err.message || "Failed to fetch active incidents",
      source: "none",
      location: location || "",
      incidents: [],
    });
  }
});

/** New SOS list — does not modify tab SOS handlers. */
router.get("/sos-events", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const sinceDaysRaw = req.query.sinceDays != null ? Number(req.query.sinceDays) : undefined;
  const sinceDays =
    sinceDaysRaw != null && Number.isFinite(sinceDaysRaw) ? sinceDaysRaw : undefined;
  try {
    const result = await sos.getSosEvents({
      teamId: ids.teamId,
      status: req.query.status,
      city: req.query.city,
      location: req.query.location,
      sinceDays,
    });
    res.json(result);
  } catch (err) {
    console.error("[ai-caller] sos-events error", err);
    res.status(500).json({
      error: err.message || "Failed to fetch SOS events",
      source: "none",
      events: [],
    });
  }
});

/** New SOS stats — does not modify tab SOS handlers. */
router.get("/sos-stats", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const sinceDaysRaw = req.query.sinceDays != null ? Number(req.query.sinceDays) : undefined;
  const sinceDays =
    sinceDaysRaw != null && Number.isFinite(sinceDaysRaw) ? sinceDaysRaw : undefined;
  try {
    const result = await sos.getSosStats({
      teamId: ids.teamId,
      city: req.query.city,
      location: req.query.location,
      sinceDays,
    });
    res.json(result);
  } catch (err) {
    console.error("[ai-caller] sos-stats error", err);
    res.status(500).json({
      error: err.message || "Failed to fetch SOS stats",
      source: "none",
      total: 0,
    });
  }
});

/** Preview officers — proxies existing getEmergencyContactUsers. */
router.get("/sos-officers", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const userAadObjId = req.query.userAadObjId || req.query.userId;
  if (!userAadObjId) {
    return res.status(400).json({ error: "userAadObjId is required", officers: [], count: 0 });
  }
  try {
    const result = await sos.listSosOfficers({
      userAadObjId: String(userAadObjId),
      teamId: ids.teamId,
    });
    res.json(result);
  } catch (err) {
    console.error("[ai-caller] sos-officers error", err);
    res.status(500).json({
      error: err.message || "Failed to list SOS officers",
      officers: [],
      count: 0,
    });
  }
});

/**
 * Send SOS — thin proxy to existing requestAssistance + sendNeedAssistanceProactiveMessage.
 * Does not modify those tab endpoints.
 */
router.post("/sos-send", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const userAadObjId = req.body?.userAadObjId || req.body?.userId;
  if (!userAadObjId) {
    return res.status(400).json({ error: "userAadObjId is required", source: "none" });
  }
  try {
    const result = await sos.sendSosViaExistingApis({
      userAadObjId: String(userAadObjId),
      userName: req.body?.userName,
      teamId: ids.teamId,
      message: req.body?.message,
    });
    if (result?.error) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (err) {
    console.error("[ai-caller] sos-send error", err);
    res.status(500).json({
      error: err.message || "Failed to send SOS",
      source: "none",
    });
  }
});

/** Close SOS — updates vw_LegacyAssistance status for the mapped team. */
router.post("/sos-close", async (req, res) => {
  const ids = requireMappedIds(req, res);
  if (!ids) return;
  const sosId = req.body?.sosId ?? req.body?.assistId;
  const closedByUserAad = req.body?.closedByUserAad || req.body?.userAadObjId;
  if (!sosId) {
    return res.status(400).json({ error: "sosId is required", ok: false });
  }
  if (!closedByUserAad) {
    return res.status(400).json({ error: "closedByUserAad is required", ok: false });
  }
  try {
    const result = await sos.closeSos({
      teamId: ids.teamId,
      sosId,
      closedByUserAad: String(closedByUserAad),
      closedByUserName: req.body?.closedByUserName,
    });
    if (result?.error) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (err) {
    console.error("[ai-caller] sos-close error", err);
    res.status(500).json({ error: err.message || "Failed to close SOS", ok: false });
  }
});

module.exports = router;

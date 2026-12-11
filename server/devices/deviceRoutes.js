/**
 * Settings › Integrations device endpoints (v4), New Incident device counts, incident delivery.
 * Registered from AreYouSafeTabHandler.handlerForSafetyBotTab.
 *
 * Every request carries userId (AAD object id) and teamId, like the rest of the tab API.
 * Settings endpoints require an admin of that team; the New Incident preview also allows users
 * who may create incidents.
 */
const express = require("express");
const repo = require("../services/devices/deviceGroupRepo");
const svc = require("../services/devices/deviceService");
const { processSafetyBotError } = require("../models/processError");

const router = express.Router();
const BASE = "/areyousafetabhandler/devices";

const param = (req, k) => {
  const v = req.body?.[k] ?? req.query?.[k];
  return v == null || v === "null" || v === "undefined" ? null : String(v);
};

/* Role cache: (userId, teamId) → { tenantId, isAdmin, canCreate } for 60 s. Saves the role
   queries on every panel / picker call (the app DB pool is small and was timing out). */
const ROLE_TTL_MS = 60 * 1000;
const roleCache = new Map();
const getRoleCached = async (userId, teamId) => {
  const key = `${userId}|${teamId}`;
  const hit = roleCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.role;
  const role = await repo.getTeamRole(userId, teamId); // throws on DB error
  roleCache.set(key, { role, exp: Date.now() + ROLE_TTL_MS });
  if (roleCache.size > 5000) roleCache.delete(roleCache.keys().next().value);
  return role;
};

/** Resolves tenant + checks the caller's role. `allowCreators` also admits incident creators. */
const guard = (allowCreators = false) => async (req, res, next) => {
  const userId = param(req, "userId");
  const teamId = param(req, "teamId");
  if (!userId || !teamId) return res.status(400).json({ error: "userId and teamId are required." });
  let role;
  try {
    role = await getRoleCached(userId, teamId);
  } catch (err) {
    // DB busy / pool timeout: tell the Tab to retry instead of pretending the user isn't an admin.
    processSafetyBotError(err, teamId, "", userId, "devices guard (role lookup)");
    return res.status(503).json({ error: "The server is busy. Try again in a moment.", retry: true });
  }
  if (!role) return res.status(404).json({ error: "Team not found." });
  if (!role.isAdmin && !(allowCreators && role.canCreate)) {
    return res.status(403).json({ error: "Only admins can change integrations." });
  }
  req.device = { userId, teamId, tenantId: role.tenantId };
  next();
};

const handle = (label, fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    if (err instanceof svc.DeviceError) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    processSafetyBotError(err, req.device?.teamId || "", "", req.device?.userId || "", `${BASE}${label}`);
    res.status(500).json({ error: "Something went wrong. Try again." });
  }
};

const admin = guard(false);

const creator = guard(true);

/* Settings › Integrations (v4: one configuration per type) */
router.get(`${BASE}/config`, admin, handle("/config", (req) => svc.getConfigs(req.device.tenantId)));

router.put(
  `${BASE}/config/:type`,
  admin,
  handle("/config/:type", (req) => svc.saveConfig(req.device.tenantId, req.device.userId, req.params.type, req.body || {})),
);

router.put(
  `${BASE}/integrations/:type`,
  admin,
  handle("/integrations/:type", (req) =>
    svc.setEnabled(req.device.tenantId, req.params.type, req.body?.enabled === true || req.body?.enabled === "true", req.device.userId),
  ),
);

router.post(
  `${BASE}/config/:type/verify`,
  admin,
  handle("/config/:type/verify", (req) => svc.verify(req.device.tenantId, req.params.type, req.body || {})),
);

router.get(
  `${BASE}/config/:type/verify-status`,
  admin,
  handle("/verify-status", (req) => svc.verifyStatus(req.device.tenantId, req.params.type, param(req, "callSid"))),
);

router.get(`${BASE}/alarm-test`, admin, handle("/alarm-test", (req) => svc.alarmTestStatus(req.device.tenantId, param(req, "since"))));

router.post(`${BASE}/alarms/regenerate`, admin, handle("/alarms/regenerate", (req) => svc.regenerateAlarmUrl(req.device.tenantId, req.device.userId)));

router.get(`${BASE}/desk-phones`, admin, handle("/desk-phones", (req) => svc.listDeskPhones(req.device.tenantId)));

router.post(
  `${BASE}/desk-phones/import`,
  admin,
  handle("/desk-phones/import", (req) => svc.importDeskPhones(req.device.tenantId, req.device.userId, req.body?.rows)),
);

router.get(`${BASE}/speakers`, admin, handle("/speakers", (req) => svc.listSpeakers(req.device.tenantId)));

router.post(
  `${BASE}/speakers/import`,
  admin,
  handle("/speakers/import", (req) => svc.importSpeakers(req.device.tenantId, req.device.userId, req.body?.rows)),
);

/* New Incident: how many devices will be alerted */
router.post(
  `${BASE}/incident-preview`,
  creator,
  handle("/incident-preview", (req) =>
    svc.incidentPreview(req.device.tenantId, {
      incTypeId: req.body?.incTypeId,
      userIds: Array.isArray(req.body?.userIds) ? req.body.userIds : [],
    }),
  ),
);

/* Incident list › device delivery. Any member of the incident's team (checked in the query),
   so no admin guard; only a userId is needed. */
const member = (req, res, next) => {
  const userId = param(req, "userId");
  if (!userId) return res.status(400).json({ error: "userId is required." });
  req.device = { userId, teamId: param(req, "teamId") || "" };
  next();
};

router.post(
  `${BASE}/delivery-summaries`,
  member,
  handle("/delivery-summaries", async (req) => ({
    summaries: await svc.getDeliverySummaries(req.device.userId, Array.isArray(req.body?.incIds) ? req.body.incIds : []),
  })),
);

router.get(`${BASE}/delivery`, member, handle("/delivery", (req) => svc.getDeliveryDetails(req.device.userId, param(req, "incId"))));

module.exports = router;

/**
 * Business logic behind Settings › Integrations (device integrations v4) and the incident
 * device delivery views. Routes: server/devices/deviceRoutes.js.
 * Design: SC_Teams/docs/DEVICE_INTEGRATIONS_DESIGN.md
 */
const repo = require("./deviceGroupRepo");
const defs = require("./definitions");
const adapters = require("./adapters");
const sip = require("./adapters/sipCall");
require("./deviceDispatcher"); // registers the SIP call billing hook

class DeviceError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const alertBaseUrl = () =>
  String(process.env.DEVICE_ALERTS_BASE_URL || process.env.serviceUrl || "").replace(/\/+$/, "") + "/v1/alerts/";

const assertType = (type, list = defs.TYPES) => {
  if (!list.includes(type)) throw new DeviceError(400, "Unknown integration type.");
};

/** Is a saved configuration complete enough to send? */
const isConfigured = (type, cfg) => {
  if (!cfg) return false;
  if (type === "cisco") return !!cfg.values.sbc;
  if (type === "speakers") return !!cfg.values.sbc && (cfg.devices || []).length > 0;
  if (type === "signage") return !!cfg.values.url;
  return true;
};

/** Configuration as sent to the Tab: never includes secrets. */
const toPublic = (type, cfg) => {
  const base = {
    type,
    saved: !!cfg,
    values: cfg ? { ...cfg.values } : {},
    notify: cfg ? cfg.notify : { ...defs.NOTIFY_DEFAULTS[type] },
    hasPassword: !!cfg?.hasPassword,
    verifiedAt: cfg?.verifiedAt || null,
    lastVerifyResult: cfg?.lastVerifyResult || null,
    updatedAt: cfg?.updatedAt || null,
    configured: isConfigured(type, cfg),
  };
  delete base.values.v;
  if (type === "speakers") base.speakerCount = (cfg?.devices || []).length;
  if (type === "alarms") {
    base.alertUrl = cfg ? alertBaseUrl() + cfg.publicId : null;
    base.hasSharedSecret = !!cfg?.hasSharedSecret;
    base.lastTestAlertAt = cfg?.lastTestAlertAt || null;
  }
  return base;
};

/* ---------------------------------- Settings ---------------------------------- */

const getConfigs = async (tenantId) => {
  let [enabled, rows, deskPhones] = await Promise.all([
    repo.getIntegrationFlags(tenantId),
    repo.listConfigs(tenantId),
    repo.deskPhoneStats(tenantId),
  ]);
  // The alarm URL is shown before anything is saved, so the alarms row is created on first view.
  if (!rows.some((r) => r.type === "alarms")) {
    await repo.saveConfig({ tenantId, type: "alarms", values: {}, user: null });
    rows = await repo.listConfigs(tenantId);
  }
  const byType = new Map(rows.map((r) => [r.type, r]));
  const configs = {};
  defs.TYPES.forEach((t) => (configs[t] = toPublic(t, byType.get(t))));
  return { enabled, configs, deskPhones };
};

const saveConfig = async (tenantId, user, type, body = {}) => {
  assertType(type);
  if (type === "alarms") {
    const s = body.clearSharedSecret ? "" : body.sharedSecret ? String(body.sharedSecret).trim().slice(0, 200) : undefined;
    if (s !== undefined && s && s.length < 8) throw new DeviceError(400, "Fix the highlighted fields.", { errors: { sharedSecret: "Use at least 8 characters." } });
    const cfg = await repo.saveConfig({ tenantId, type, sharedSecret: s, user });
    return toPublic(type, cfg);
  }
  const stored = await repo.getConfigRow(tenantId, type, { withSecrets: true });
  const { values, notify, password } = defs.normalize(type, body);
  const hasPassword = password !== undefined ? !!password : !!stored?.secrets?.password;
  const errors = defs.validate(type, values, notify, { hasPassword });
  if (Object.keys(errors).length) throw new DeviceError(400, "Fix the highlighted fields.", { errors });
  const cfg = await repo.saveConfig({ tenantId, type, values, notify, password, user });
  return toPublic(type, cfg);
};

const setEnabled = async (tenantId, type, enabled, user) => {
  assertType(type);
  if (enabled) {
    const cfg = await repo.getConfigRow(tenantId, type);
    if (type !== "alarms" && !(cfg && (type === "speakers" ? cfg.values.sbc : isConfigured(type, cfg)))) {
      throw new DeviceError(400, "Save the configuration before turning this on.");
    }
  }
  await repo.setIntegrationEnabled(tenantId, type, !!enabled, user);
  return { type, enabled: !!enabled };
};

/** Values typed in the panel + the stored password (blank password = use the saved one). */
const effectiveConfig = async (tenantId, type, body = {}) => {
  const stored = await repo.getConfigRow(tenantId, type, { withSecrets: true });
  const { values, password } = defs.normalize(type, body);
  const secrets = { password: password !== undefined ? password : stored?.secrets?.password || "" };
  return { tenantId, values, secrets, hasPassword: !!secrets.password };
};

/** Cisco / Speakers → { callSid } to poll; Signage → { kind, text }. */
const verify = async (tenantId, type, body = {}) => {
  assertType(type, defs.OUTBOUND_TYPES);
  const cfg = await effectiveConfig(tenantId, type, body);
  const errors = defs.validate(type, cfg.values, { any: true }, { hasPassword: cfg.hasPassword });
  delete errors._notify;
  if (Object.keys(errors).length) return { kind: "error", text: "Fix the highlighted fields, then verify again.", errors };
  if (type === "signage") {
    const result = await adapters.signage.verify(cfg);
    if (result.kind === "success") repo.setVerifyResult(tenantId, type, result.text).catch(() => {});
    return result;
  }
  try {
    return { status: "waiting", callSid: await adapters[type].verify(cfg).then((r) => r.callSid) };
  } catch (err) {
    // Twilio rejects malformed SIP addresses synchronously.
    return { kind: "error", text: `The phone system address was rejected: ${err.message || err}` };
  }
};

const verifyStatus = async (tenantId, type, callSid) => {
  assertType(type, ["cisco", "speakers"]);
  if (!callSid) throw new DeviceError(400, "callSid is required.");
  const r = await sip.probeResult(callSid);
  if (r.kind === "success") repo.setVerifyResult(tenantId, type, r.text).catch(() => {});
  return r;
};

/* ----------------------------------- Alarms ----------------------------------- */

const regenerateAlarmUrl = async (tenantId, user) => {
  const cfg = await repo.getConfigRow(tenantId, "alarms");
  if (!cfg) await repo.saveConfig({ tenantId, type: "alarms", values: {}, user });
  const publicId = await repo.regeneratePublicId(tenantId, "alarms", user);
  return { alertUrl: alertBaseUrl() + publicId };
};

const alarmTestStatus = async (tenantId, since) => {
  const cfg = await repo.getConfigRow(tenantId, "alarms");
  if (!cfg) throw new DeviceError(404, "Save Alarms & Sensors first.");
  const t = Date.parse(since);
  if (!Number.isFinite(t)) throw new DeviceError(400, "Invalid 'since'.");
  const s = await repo.getAlertTestStatus(cfg.id, new Date(t).toISOString());
  if (s.status === "received") return { ...s, kind: "success", text: "Test alert received. No SOS was started." };
  if (s.status === "auth_failed")
    return { ...s, kind: "error", text: "A test alert arrived with a wrong shared secret. Check the secret in your alarm system." };
  return s;
};

/* ------------------------------ Desk phone numbers ----------------------------- */

const listDeskPhones = async (tenantId) => {
  const rows = await repo.listTenantUsersWithDeskPhone(tenantId);
  return { rows: rows.map((r) => ({ name: r.name || "", email: r.email || "", phone: r.phone || "" })) };
};

/** rows: [{ email, phone }] → matched by email. Blank phone removes the number. */
const importDeskPhones = async (tenantId, user, rows) => {
  if (!Array.isArray(rows) || !rows.length) throw new DeviceError(400, "The file has no rows.");
  if (rows.length > 50000) throw new DeviceError(400, "The file has too many rows (50,000 at most).");
  const users = await repo.listTenantUsersWithDeskPhone(tenantId);
  const byEmail = new Map();
  users.forEach((u) => {
    const e = String(u.email || "").trim().toLowerCase();
    if (e) byEmail.set(e, u);
  });
  const sets = new Map();
  const clears = new Set();
  const skipped = [];
  rows.forEach((r, i) => {
    const line = Number(r?.line) || i + 2; // header is row 1
    const email = String(r?.email || "").trim().toLowerCase();
    const phone = defs.normalizeDial(r?.phone);
    if (!email) return skipped.push({ line, email: "", reason: "Email is missing." });
    const u = byEmail.get(email);
    if (!u) return skipped.push({ line, email, reason: "No user with this email." });
    if (!phone) {
      sets.delete(u.aadId);
      if (u.phone) clears.add(u.aadId);
      return;
    }
    if (!defs.DIAL_RE.test(phone)) return skipped.push({ line, email, reason: "Not a valid phone number." });
    clears.delete(u.aadId);
    if ((u.phone || "") !== phone) sets.set(u.aadId, { aadId: u.aadId, phone });
  });
  await repo.saveDeskPhones(tenantId, [...sets.values()], [...clears], user);
  const stats = await repo.deskPhoneStats(tenantId);
  return { updated: sets.size, cleared: clears.size, skipped: skipped.length, errors: skipped.slice(0, 500), stats };
};

/* ---------------------------------- Speakers ---------------------------------- */

const listSpeakers = async (tenantId) => {
  const cfg = await repo.getConfigRow(tenantId, "speakers");
  return { rows: (cfg?.devices || []).map((d) => ({ name: d.label, extension: d.ref })) };
};

/** rows: [{ name, extension }] → replaces the speaker list. */
const importSpeakers = async (tenantId, user, rows) => {
  if (!Array.isArray(rows) || !rows.length) throw new DeviceError(400, "The file has no rows.");
  if (rows.length > defs.MAX_SPEAKERS) throw new DeviceError(400, `Import ${defs.MAX_SPEAKERS.toLocaleString()} speakers at most.`);
  const seen = new Set();
  const devices = [];
  const skipped = [];
  rows.forEach((r, i) => {
    const line = Number(r?.line) || i + 2;
    const ext = defs.normalizeDial(r?.extension);
    const name = String(r?.name || "").trim().slice(0, 200);
    if (!ext) return skipped.push({ line, name, reason: "Extension is missing." });
    if (!defs.DIAL_RE.test(ext)) return skipped.push({ line, name, reason: "Not a valid extension." });
    if (seen.has(ext)) return skipped.push({ line, name, reason: "Duplicate extension." });
    seen.add(ext);
    devices.push({ ref: ext, label: name || `Extension ${ext}` });
  });
  if (!devices.length) throw new DeviceError(400, "No valid speakers in the file.", { errors: skipped.slice(0, 500) });
  await repo.saveConfig({ tenantId, type: "speakers", devices, user });
  return { count: devices.length, skipped: skipped.length, errors: skipped.slice(0, 500) };
};

/* ------------------------------- New Incident ---------------------------------- */

/** Active outbound configurations of a tenant: { cisco?, speakers?, signage? } (with secrets). */
const activeConfigs = async (tenantId) => {
  const flags = await repo.getIntegrationFlags(tenantId);
  const out = {};
  await Promise.all(
    defs.OUTBOUND_TYPES.filter((t) => flags[t]).map(async (t) => {
      const cfg = await repo.getConfigRow(tenantId, t, { withSecrets: true });
      if (isConfigured(t, cfg)) out[t] = cfg;
    }),
  );
  return out;
};

/**
 * Device counts for the New Incident screen.
 * Safety Check (1): desk phones of the selected users. Safety Alert (2): speakers + signage.
 */
const incidentPreview = async (tenantId, { incTypeId, userIds }) => {
  const active = await activeConfigs(tenantId);
  const type = Number(incTypeId);
  const out = { deskPhones: 0, speakers: 0, signage: false, total: 0 };
  if (type === 1 && active.cisco?.notify.safetyCheck && Array.isArray(userIds) && userIds.length) {
    out.deskPhones = (await repo.getDeskPhonesForUsers(tenantId, userIds.slice(0, 50000))).length;
  }
  if (type === 2) {
    if (active.speakers?.notify.safetyAlert) out.speakers = active.speakers.devices.length;
    if (active.signage?.notify.safetyAlert) out.signage = true;
  }
  out.total = out.deskPhones + out.speakers + (out.signage ? 1 : 0);
  return out;
};

/**
 * Called after a Safety Alert is created: store the speaker + signage targets (reused by
 * recurring runs). Desk phones are added by the dispatcher at send time (they depend on the
 * members of each run).
 */
const saveIncidentDevices = async (tenantId, incidentId, { incTypeId, alertDevices, message }) => {
  if (Number(incTypeId) !== 2 || alertDevices === false || alertDevices === "false") return { saved: 0 };
  const active = await activeConfigs(tenantId);
  const rows = [];
  if (active.speakers?.notify.safetyAlert) {
    active.speakers.devices.forEach((d) => rows.push({ groupId: active.speakers.id, ref: `spk:${d.ref}`, label: d.label }));
  }
  if (active.signage?.notify.safetyAlert) rows.push({ groupId: active.signage.id, ref: "signage", label: "Digital signage" });
  if (rows.length) await repo.saveIncidentRecipients(incidentId, rows, message);
  return { saved: rows.length };
};

/* ------------------------------ Delivery (card) -------------------------------- */

const getDeliverySummaries = async (userId, incIds) => repo.getDeliverySummaries(userId, incIds);

const KIND = { cisco: "Desk phone", speakers: "Speaker", signage: "Digital signage" };

/** "Devices" dialog: one row per target, failed first. */
const getDeliveryDetails = async (userId, incId) => {
  if (!Number.isInteger(Number(incId)) || Number(incId) <= 0) throw new DeviceError(400, "incId is required.");
  const rows = await repo.getDeliveryDetails(userId, incId);
  if (rows === null) throw new DeviceError(403, "You can't see this incident.");
  const order = { failed: 0, sending: 1, sent: 2 };
  const devices = rows.map((r) => {
    const ref = String(r.device_ref || "");
    const status = r.st === "sent" ? "sent" : r.st === "failed" ? "failed" : "sending";
    let meta = "";
    if (ref.startsWith("user:")) meta = r.desk_phone || "";
    else if (ref.startsWith("spk:")) meta = `Ext. ${ref.slice(4)}`;
    return {
      ref,
      name: r.device_label || ref,
      group: KIND[r.type] || defs.TYPE_LABELS[r.type] || "Device",
      meta,
      status,
      reason: status === "failed" ? r.send_error || "Not sent." : "",
      sentAt: r.sent_at,
    };
  });
  devices.sort((a, b) => order[a.status] - order[b.status]);
  return {
    total: devices.length,
    sent: devices.filter((d) => d.status === "sent").length,
    failed: devices.filter((d) => d.status === "failed").length,
    sending: devices.filter((d) => d.status === "sending").length,
    devices,
  };
};

module.exports = {
  DeviceError,
  alertBaseUrl,
  isConfigured,
  activeConfigs,
  getConfigs,
  saveConfig,
  setEnabled,
  verify,
  verifyStatus,
  regenerateAlarmUrl,
  alarmTestStatus,
  listDeskPhones,
  importDeskPhones,
  listSpeakers,
  importSpeakers,
  incidentPreview,
  saveIncidentDevices,
  getDeliverySummaries,
  getDeliveryDetails,
};

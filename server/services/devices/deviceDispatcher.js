/**
 * Sends an incident to the tenant's devices (v4).
 *   Safety Check (type 1): desk phones of this run's members (Cisco IP Phones, Twilio SIP).
 *   Safety Alert (type 2): speakers + signage stored when the incident was created.
 * Targets live in INCIDENT_DEVICE_RECIPIENT (status shown on the incident card).
 * Each result is logged to MessageActivityLog via incidentService.saveAllTypeQuerylogs.
 */
const repo = require("./deviceGroupRepo");
const adapters = require("./adapters");
const sip = require("./adapters/sipCall");
const { TYPE_LABELS } = require("./definitions");
const { processSafetyBotError } = require("../../models/processError");

// SIP calls are billed by Twilio → count them like Voice calls.
sip.setOnCallPlaced((tenantId) => repo.incrementVoiceCallCount(tenantId));

const LOG_CHANNEL = { cisco: "CISCO", speakers: "IP_SPEAKERS", signage: "DIGITAL_SIGNAGE" };

const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`Timed out after ${Math.round(ms / 1000)}s`)), ms))]);

const timeoutFor = (n) => Math.max(90000, n * 1500);

const deviceService = () => require("./deviceService"); // lazy: deviceService requires this module

/** Store desk-phone rows for `memberAadIds` (a recurring run first clears the previous run's). */
const saveDeskPhoneRows = async (tenantId, incId, cisco, memberAadIds, message, clearFirst) => {
  const phones = await repo.getDeskPhonesForUsers(tenantId, memberAadIds);
  if (clearFirst) await repo.clearIncidentRecipients(incId, cisco.id);
  const rows = phones.map((p) => ({ groupId: cisco.id, ref: `user:${p.aadId}`, label: p.name || p.phone }));
  if (rows.length) await repo.saveIncidentRecipients(incId, rows, message);
  return { phones, rows };
};

/** Rows of one configuration → adapter targets. */
const toTargets = async (cfg, refs, phoneMap) => {
  if (cfg.type === "cisco") {
    let map = phoneMap;
    if (!map) {
      const ids = refs.filter((r) => r.startsWith("user:")).map((r) => r.slice(5));
      map = new Map((await repo.getDeskPhonesForUsers(cfg.tenantId, ids)).map((p) => [String(p.aadId).toLowerCase(), p.phone]));
    }
    return refs.map((ref) => {
      const aadId = ref.slice(5);
      return { ref, aadId, dial: map.get(aadId.toLowerCase()) || null };
    });
  }
  if (cfg.type === "speakers") return refs.map((ref) => ({ ref, dial: ref.slice(4) }));
  return refs.map((ref) => ({ ref }));
};

const logResults = (incId, cfg, results, labels, messageType, text) => {
  const incidentService = require("../incidentService");
  const channel = LOG_CHANNEL[cfg.type];
  results.forEach((r) => {
    incidentService.saveAllTypeQuerylogs(
      r.ref.startsWith("user:") ? r.ref.slice(5) : "",
      TYPE_LABELS[cfg.type],
      channel,
      labels.get(r.ref) || r.ref,
      incId,
      r.ok ? r.status || `SENT_TO_${channel}` : r.status || "SEND_FAILED",
      messageType,
      "",
      text,
      r.providerId || "",
      r.ok ? "" : String(r.error || ""),
    );
  });
};

const sendGroup = async (cfg, targets, ctx) => {
  const ready = targets.filter((t) => cfg.type !== "cisco" || t.dial);
  const missing = targets
    .filter((t) => cfg.type === "cisco" && !t.dial)
    .map((t) => ({ ref: t.ref, ok: false, error: "No desk phone number." }));
  let results;
  try {
    results = ready.length ? await withTimeout(adapters[cfg.type].send(cfg, ready, ctx), timeoutFor(ready.length)) : [];
  } catch (err) {
    results = ready.map((t) => ({ ref: t.ref, ok: false, error: err.message || String(err) }));
  }
  return [...results, ...missing];
};

/**
 * @param {object} o
 *   incId, tenantId, incTypeId
 *   memberAadIds  members of this batch / run (Safety Check desk phones)
 *   firstBatch    false for the 2nd+ member batch of a one-time send: only that batch's desk
 *                 phones are called; speakers + signage fire once, on the first batch
 *   messageType   MessageActivityLog.MessageType ('onetime' | 'recurringIncident')
 *   title         incident title; text = guidance for speakers + signage (falls back to title)
 *   runAt, createdByName   for the Safety Check voice prompt
 */
const sendForIncident = async (o) => {
  const { incId, tenantId, incTypeId, memberAadIds, firstBatch = true, messageType = "onetime", title = "", text = "", runAt, createdByName } = o;
  const totals = { sent: 0, failed: 0 };
  const type = Number(incTypeId);
  try {
    if (!tenantId || (type !== 1 && type !== 2)) return totals;
    const active = await deviceService().activeConfigs(tenantId);
    const jobs = []; // [{ cfg, refs, labels, ctx, phoneMap }]

    if (type === 1 && active.cisco?.notify.safetyCheck && Array.isArray(memberAadIds) && memberAadIds.length) {
      const { phones, rows } = await saveDeskPhoneRows(
        tenantId,
        incId,
        active.cisco,
        memberAadIds,
        title,
        messageType === "recurringIncident", // one-time batches may overlap; the incident is new anyway
      );
      if (rows.length) {
        jobs.push({
          cfg: active.cisco,
          refs: rows.map((r) => r.ref),
          labels: new Map(rows.map((r) => [r.ref, r.label])),
          ctx: { incId, runAt, createdByName, title },
          phoneMap: new Map(phones.map((p) => [String(p.aadId).toLowerCase(), p.phone])),
        });
      }
    }

    if (type === 2 && firstBatch && (active.speakers || active.signage)) {
      const rows = await repo.getIncidentRecipients(incId);
      [active.speakers, active.signage].filter(Boolean).forEach((cfg) => {
        const mine = rows.filter((r) => String(r.group_id).toLowerCase() === String(cfg.id).toLowerCase());
        if (!mine.length) return;
        jobs.push({
          cfg,
          refs: mine.map((r) => r.device_ref),
          labels: new Map(mine.map((r) => [r.device_ref, r.device_label])),
          ctx: { incId, title, text: text || mine[0].device_message || title },
        });
      });
    }

    await Promise.all(
      jobs.map(async ({ cfg, refs, labels, ctx, phoneMap }) => {
        try {
          const targets = await toTargets(cfg, refs, phoneMap || null);
          const results = await sendGroup(cfg, targets, ctx);
          repo
            .setRecipientStatus(incId, cfg.id, results)
            .catch((err) => processSafetyBotError(err, "", "", "", `deviceDispatcher: save status incident ${incId}`));
          results.forEach((r) => (r.ok ? totals.sent++ : totals.failed++));
          logResults(incId, cfg, results, labels, messageType, ctx.text || title);
        } catch (err) {
          processSafetyBotError(err, "", "", "", `deviceDispatcher: ${cfg.type} incident ${incId}`);
        }
      }),
    );
  } catch (err) {
    processSafetyBotError(err, "", "", "", `deviceDispatcher: incident ${incId}`);
  }
  return totals;
};

/**
 * Follow-up for one member who hasn't answered: call their desk phone again, when Cisco is
 * set to "Safety Check follow-ups" and the member had a desk phone in this incident.
 */
const sendFollowUpToUser = async ({ incId, tenantId, aadId, title = "", runAt, createdByName }) => {
  try {
    if (!tenantId || !aadId) return;
    const active = await deviceService().activeConfigs(tenantId);
    const cfg = active.cisco;
    if (!cfg || !cfg.notify.followUps) return;
    const ref = `user:${aadId}`;
    const rows = await repo.getIncidentRecipients(incId, ref);
    if (!rows.length) return;
    const targets = await toTargets(cfg, [ref], null);
    const results = await sendGroup(cfg, targets, { incId, runAt, createdByName, title });
    logResults(incId, cfg, results, new Map([[ref, rows[0].device_label]]), "Follow-up", title);
  } catch (err) {
    processSafetyBotError(err, "", "", aadId || "", `deviceDispatcher: follow-up incident ${incId}`);
  }
};

module.exports = { sendForIncident, sendFollowUpToUser };

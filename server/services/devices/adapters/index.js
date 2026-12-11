/**
 * Outbound device adapters (v4).
 *   verify(cfg)                      cisco/speakers → { callSid } (SIP probe); signage → { kind, text }
 *   send(cfg, targets[], ctx)        → [{ ref, ok, status?, providerId?, error? }]
 * cfg = { tenantId, values, secrets }. Alarms & Sensors is inbound only (../alarmInbound.js).
 */
module.exports = {
  cisco: require("./cisco"),
  speakers: require("./speakers"),
  signage: require("./signage"),
};

/**
 * Device integrations v4: one configuration per tenant per type.
 * Design: SC_Teams/docs/DEVICE_INTEGRATIONS_DESIGN.md
 */

const TYPES = ["cisco", "speakers", "signage", "alarms"];
const OUTBOUND_TYPES = ["cisco", "speakers", "signage"];

const TYPE_LABELS = {
  cisco: "Cisco IP Phones",
  speakers: "IP Speakers",
  signage: "Digital Signage",
  alarms: "Alarms & Sensors",
};

/** Notification checkboxes per type, with defaults. */
const NOTIFY_DEFAULTS = {
  cisco: { safetyCheck: true, followUps: false },
  speakers: { safetyAlert: true },
  signage: { safetyAlert: true },
  alarms: {},
};

const MAX_SPEAKERS = 2000;

const isHttps = (u) =>
  /^https:\/\/[^\s/]+/i.test(String(u || "").trim()) ||
  (String(process.env.DEVICE_SIMULATOR || "").toLowerCase() === "true" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(String(u || "").trim()));

/** SBC address: host or host:port, no scheme / path / user part. */
const SBC_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i;
const normalizeSbc = (v) =>
  String(v || "")
    .trim()
    .replace(/^sips?:/i, "")
    .replace(/^.*@/, "")
    .replace(/;.*$/, "")
    .replace(/\/+$/, "");

/** Number / extension as the SBC dials it (SIP user part). */
const DIAL_RE = /^[A-Za-z0-9+*#.\-]{1,50}$/;
const normalizeDial = (v) => String(v ?? "").trim().replace(/[\s()]/g, "");

const pickNotify = (type, raw) => {
  const out = {};
  Object.keys(NOTIFY_DEFAULTS[type] || {}).forEach((k) => {
    out[k] = raw && raw[k] != null ? raw[k] === true || raw[k] === "true" : NOTIFY_DEFAULTS[type][k];
  });
  return out;
};

/** Clean what the Tab sent. Returns { values, notify, password } (password undefined = keep). */
const normalize = (type, body = {}) => {
  const v = body.values || {};
  const values = {};
  if (type === "cisco" || type === "speakers") {
    values.sbc = normalizeSbc(v.sbc);
    values.username = String(v.username || "").trim().slice(0, 100);
  } else if (type === "signage") {
    values.url = String(v.url || "").trim().slice(0, 1000);
    values.username = String(v.username || "").trim().slice(0, 100);
  }
  const pw = body.password;
  return {
    values,
    notify: pickNotify(type, body.notify),
    password: body.clearPassword ? "" : pw == null || pw === "" ? undefined : String(pw).slice(0, 200),
  };
};

/** {} when valid, otherwise { field: message }. */
const validate = (type, values, notify, { hasPassword } = {}) => {
  const errs = {};
  if (type === "cisco" || type === "speakers") {
    if (!values.sbc) errs.sbc = "Enter the phone system address.";
    else if (!SBC_RE.test(values.sbc)) errs.sbc = "Enter a host name or IP address, e.g. sbc.company.com.";
    if (hasPassword && !values.username) errs.username = "Enter the username for this password.";
  }
  if (type === "signage") {
    if (!values.url) errs.url = "Enter the alert URL.";
    else if (!isHttps(values.url)) errs.url = "Enter a valid address starting with https://";
    if (hasPassword && !values.username) errs.username = "Enter the username for this password.";
  }
  if (OUTBOUND_TYPES.includes(type) && !Object.values(notify || {}).some(Boolean)) {
    errs._notify = "Select at least one notification type.";
  }
  return errs;
};

module.exports = {
  TYPES,
  OUTBOUND_TYPES,
  TYPE_LABELS,
  NOTIFY_DEFAULTS,
  MAX_SPEAKERS,
  isHttps,
  normalizeSbc,
  normalizeDial,
  DIAL_RE,
  pickNotify,
  normalize,
  validate,
};

/**
 * Digital Signage (v4): POST a CAP 1.2 alert to the URL generated in the signage system
 * (Yodeck CAP Handler, Rise Vision Web Service URL, OptiSigns CAP Alert webhook, …).
 * Screens are chosen in the signage system. Basic auth is optional.
 * Verify sends the same alert with <status>Test</status>.
 */
const crypto = require("crypto");
const { request, isOk, basicAuth, classify } = require("./http");
const { escapeXml } = require("./sipCall");

const capXml = ({ status, title, text, tenantId }) => {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const id = `safetycheck-${crypto.randomUUID()}`;
  const sender = `safetycheck@${String(tenantId || "tenant").replace(/[^A-Za-z0-9.-]/g, "")}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <identifier>${escapeXml(id)}</identifier>
  <sender>${escapeXml(sender)}</sender>
  <sent>${now}</sent>
  <status>${status}</status>
  <msgType>Alert</msgType>
  <scope>Public</scope>
  <info>
    <language>en-US</language>
    <category>Safety</category>
    <event>${escapeXml(title)}</event>
    <urgency>Immediate</urgency>
    <severity>Extreme</severity>
    <certainty>Observed</certainty>
    <senderName>Safety Check</senderName>
    <headline>${escapeXml(title)}</headline>
    <description>${escapeXml(text || title)}</description>
    <area><areaDesc>All screens linked to this alert URL</areaDesc></area>
  </info>
</alert>`;
};

const post = async (cfg, xml) => {
  const headers = { "Content-Type": "application/xml; charset=utf-8" };
  if (cfg.values.username) headers.Authorization = basicAuth(cfg.values.username, cfg.secrets?.password || "");
  return request({ method: "POST", url: cfg.values.url, data: xml, headers, timeout: 20000 });
};

const failText = (errOrRes) => {
  const c = classify(errOrRes);
  if (c === "auth") return "The signage system rejected the username or password.";
  if (c === "unreachable") return "Can't reach the alert URL. Check the address.";
  return `The signage system answered with HTTP ${errOrRes.status || "error"}. Check the alert URL.`;
};

const verify = async (cfg) => {
  try {
    const res = await post(cfg, capXml({ status: "Test", title: "Safety Check test alert", text: "This is a test. No action is needed.", tenantId: cfg.tenantId }));
    if (isOk(res)) return { kind: "success", text: "Test alert sent" };
    return { kind: "error", text: failText(res) };
  } catch (err) {
    return { kind: "error", text: failText(err) };
  }
};

/** targets: [{ ref: "signage" }] */
const send = async (cfg, targets, { title, text }) => {
  const xml = capXml({ status: "Actual", title, text, tenantId: cfg.tenantId });
  let result;
  try {
    const res = await post(cfg, xml);
    result = isOk(res) ? { ok: true, status: "SENT_TO_DIGITAL_SIGNAGE" } : { ok: false, error: failText(res) };
  } catch (err) {
    result = { ok: false, error: failText(err) };
  }
  return targets.map((t) => ({ ref: t.ref, ...result }));
};

module.exports = { verify, send, capXml };

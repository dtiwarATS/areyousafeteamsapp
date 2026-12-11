/**
 * Device Emulator (v4): a fake Digital Signage CAP endpoint for testing without a signage account.
 * Mounted at /sim by server/index.js ONLY when DEVICE_SIMULATOR=true (staging). Never in production.
 *
 *   Alert URL   : https://HOST/sim/cap/<name>     (any name, e.g. lobby)
 *   Auth        : none, or Basic admin / Test@123 (wrong credentials → 401)
 *   Unreachable : a name starting with "down" (e.g. /sim/cap/down1) drops the connection
 *   Inbox       : GET /sim/inbox (HTML) · /sim/inbox.json · DELETE /sim/inbox
 *
 * Cisco IP Phones and IP Speakers call through Twilio, so they're tested with a real SIP endpoint.
 */
const express = require("express");
const inbox = require("./inbox");

const TEST = { user: "admin", password: "Test@123" };

const router = express.Router();
router.use(express.text({ type: ["text/xml", "application/xml", "application/cap+xml"], limit: "1mb" }));

router.use((req, res, next) => {
  if (req.path.split("/").some((seg) => /^down/i.test(seg))) {
    req.socket.destroy();
    return;
  }
  next();
});

const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "i").exec(String(xml || ""));
  return m ? m[1].trim() : "";
};

router.post("/cap/:name", (req, res) => {
  const h = String(req.headers.authorization || "");
  if (h) {
    const raw = /^basic /i.test(h) ? Buffer.from(h.slice(6), "base64").toString("utf8") : "";
    if (raw !== `${TEST.user}:${TEST.password}`) return res.status(401).send("Unauthorized");
  }
  const xml = typeof req.body === "string" ? req.body : "";
  if (!/<alert[\s>]/i.test(xml)) return res.status(400).send("Not a CAP alert");
  inbox.record({
    vendor: "Digital signage (CAP)",
    device: req.params.name,
    action: tag(xml, "status") === "Test" ? "Test alert" : "Showing alert",
    title: tag(xml, "headline"),
    text: tag(xml, "description"),
  });
  res.status(200).send("OK");
});

router.get("/inbox.json", (req, res) => res.json(inbox.list()));
router.delete("/inbox", (req, res) => {
  inbox.clear();
  res.json({ ok: true });
});
router.get("/inbox", (req, res) => res.type("html").send(inbox.html()));

module.exports = router;

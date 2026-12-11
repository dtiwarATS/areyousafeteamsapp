/** Public, unauthenticated device-integration routes. */
const express = require("express");
const sip = require("../services/devices/adapters/sipCall");

const router = express.Router();

// Played by Twilio at the start of IP Speaker announcements.
router.get("/devices/alert-tone.wav", (req, res) => {
  res.set("Cache-Control", "public, max-age=86400");
  res.type("audio/wav").send(sip.alertToneWav());
});

// Twilio status callback for the SBC check ("Verify Connection"). Only CallSids this
// instance created are accepted, so a forged request can't set another check's result.
router.post("/devices/sip-probe", (req, res) => {
  sip.recordProbe(req.body || {});
  res.type("text/xml").send("<Response/>");
});

module.exports = router;

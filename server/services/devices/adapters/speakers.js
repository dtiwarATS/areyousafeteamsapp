/**
 * IP Speakers (v4): one Twilio SIP call per speaker extension (set to auto-answer) through the SBC.
 * Plays the alert tone, then reads "<title>. <message>" twice.
 *
 * targets: [{ ref: "spk:<extension>", dial }]
 */
const sip = require("./sipCall");
const { mapLimit } = require("./http");

const CONCURRENCY = 5;

const verify = async (cfg) => ({ callSid: await sip.probe(cfg) });

const send = async (cfg, targets, { title, text }) => {
  const spoken = [title, text && text !== title ? text : ""].filter(Boolean).join(". ").slice(0, 1000);
  const twiml = sip.announcementTwiml(spoken, 2);
  return mapLimit(targets, CONCURRENCY, async (t) => {
    try {
      const call = await sip.place(cfg, t.dial, { twiml });
      return { ref: t.ref, ok: true, status: "SENT_TO_TWILIO", providerId: call.sid };
    } catch (err) {
      return { ref: t.ref, ok: false, error: err.message || String(err) };
    }
  });
};

module.exports = { verify, send };

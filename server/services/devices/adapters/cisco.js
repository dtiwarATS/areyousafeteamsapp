/**
 * Cisco IP Phones (v4): one Twilio SIP call per recipient's desk phone through the customer's SBC.
 * The call plays the Safety Check prompt (press 1 safe / 2 help); answers are recorded by the
 * same receiver as phone calls.
 *
 * targets: [{ ref: "user:<aadId>", aadId, dial }]
 * ctx:     { incId, runAt, title, createdByName }
 */
const sip = require("./sipCall");
const { mapLimit } = require("./http");

const CONCURRENCY = 5;

const verify = async (cfg) => ({ callSid: await sip.probe(cfg) });

const send = async (cfg, targets, ctx) =>
  mapLimit(targets, CONCURRENCY, async (t) => {
    try {
      const params = { incId: ctx.incId, runAt: ctx.runAt, userId: t.aadId };
      const call = await sip.place(cfg, t.dial, {
        twiml: sip.safetyCheckTwiml({ ...params, createdByName: ctx.createdByName || "your organization", title: ctx.title }),
        statusCallback: sip.safetyCheckStatusCallback(params),
        statusCallbackMethod: "POST",
        statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
      });
      return { ref: t.ref, ok: true, status: "SENT_TO_TWILIO", providerId: call.sid };
    } catch (err) {
      return { ref: t.ref, ok: false, error: err.message || String(err) };
    }
  });

module.exports = { verify, send };

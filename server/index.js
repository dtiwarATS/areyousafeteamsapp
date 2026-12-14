const path = require("path");
const express = require("express");
const Bree = require("bree");
const Graceful = require("@ladjs/graceful");
const cors = require("cors");
const poolPromise = require("./db/dbConn");
const ENV_FILE = path.join(__dirname, "../.env");
const areYouSafeTabHandler = require("./AreYouSafeTabHandler");
const socketService = require("./socket/socketService");
require("dotenv").config({ path: ENV_FILE });

const { processSafetyBotError } = require("./models/processError");
const {
  shouldStartCronScheduler,
  logSchedulerDiagnostics,
  getCronDiagnostics,
} = require("./utils/jobScheduler");

const PORT = process.env.PORT || 3978;
const app = express();

//======================= BREE JS START ======================
function initJob() {
  console.log("init Job");
  const bree = new Bree({
    root: false,
    jobs: [
      {
        name: "recurr-job",
        path: path.join(__dirname, "jobs", "recurr-job.js"),
        cron: "*/15 * * * *",
        // safety cap: a stuck run must never block all later recurring runs
        closeWorkerAfterMs: 30 * 60 * 1000,
      },
      {
        name: "reconcile-delivery-job",
        path: path.join(__dirname, "jobs", "reconcile-delivery-job.js"),
        cron: "4,14,24,34,44,54 * * * *",
        closeWorkerAfterMs: 30 * 60 * 1000,
      },
      // {
      //   name: "newSubcriptionAdded-job",
      //   path: path.join(__dirname, "jobs", "newSubcriptionAdded-job.js"),
      //   cron: "6,16,26,36,46,56 * * * *",
      // },
      {
        name: "subscription-job",
        path: path.join(__dirname, "jobs", "subscription-job.js"),
        cron: "15 0 * * *",
      },
      // {
      //   name: "postInstallation-job",
      //   path: path.join(__dirname, "jobs", "postInstallation-job.js"),
      //   cron: "* 1 * * *",
      // },
      {
        name: "SendRemainder-job",
        path: path.join(__dirname, "jobs", "SendRemainder-job.js"),
        cron: "*/3 * * * *",
      },
      {
        name: "SosBeforeAcknowledgementReminder-job",
        path: path.join(
          __dirname,
          "jobs",
          "SosBeforeAcknowledgementReminder-job.js",
        ),
        cron: "*/2 * * * *",
      },
      {
        name: "SosAfterAcknowledgementReminder-job",
        path: path.join(
          __dirname,
          "jobs",
          "SosAfterAcknowledgementReminder-job.js",
        ),
        cron: "*/2 * * * *",
      },
      {
        name: "updateTeamMembers-job",
        path: path.join(__dirname, "jobs", "updateTeamMembers-job.js"),
        cron: "30 1,13 * * *",
      },
      {
        name: "updateUserDetails-job",
        path: path.join(__dirname, "jobs", "updateUserDetails-job.js"),
        cron: "7 0,6,12,18 * * *",
      },
      {
        name: "travelAdvisorySelectedCountries-job",
        path: path.join(
          __dirname,
          "jobs",
          "travelAdvisorySelectedCountries-job.js",
        ),
        cron: "12,42 * * * *",
      },
      {
        name: "ipaws-advisory-sync-job",
        path: path.join(__dirname, "jobs", "ipaws-advisory-sync-job.js"),
        cron: "20,45 * * * *",
      },
      // {
      //   name: "GetAllUser-job",
      //   path: path.join(__dirname, "jobs", "GetAllUser-job.js"),
      //   cron: "*/15 * * * *",
      // },
      // {
      //   name: "DeleteTrialTeams-job",
      //   path: path.join(__dirname, "jobs", "DeleteTrialTeams-job.js"),
      //   cron: "30 3 * * *",
      // },
      // {
      //   name: "deleteUninstallData-job",
      //   path: path.join(__dirname, "jobs", "deleteUninstallData-job.js"),
      //   cron: "0 23 * * 4",
      //   timezone: "Asia/Kolkata",
      // },
      {
        name: "consentPhoneEligible-job",
        path: path.join(__dirname, "jobs", "consentPhoneEligible-job.js"),
        cron: "30 2,14 * * *",
      },
      {
        name: "syncConversationIds-job",
        path: path.join(__dirname, "jobs", "syncConversationIds-job.js"),
        cron: "0 * * * *",
        closeWorkerAfterMs: 55 * 60 * 1000,
      },
    ],
  });
  //cron1: "*/1 * * * *"
  const graceful = new Graceful({ brees: [bree] });
  graceful.listen();

  bree.start();
}

if (process.env.isLocal == "false") {
  shouldStartCronScheduler()
    .then((startScheduler) => {
      if (startScheduler) {
        //initJob();
      }
      logSchedulerDiagnostics();
    })
    .catch((err) => {
      console.error("[Cron] Scheduler startup failed:", err?.message || err);
      //initJob();
      logSchedulerDiagnostics();
    });
}

//======================= BREE JS END ========================

const closeConnectionPool = async () => {
  const pool = await poolPromise;
  if (pool) {
    return pool.close();
  }
  return Promise.resolve();
};

app.use(cors());
//app.use(express.json());
app.use(
  express.urlencoded({
    extended: true,
  }),
);

var bodyParser = require("body-parser");
app.use(express.json({ limit: "50mb" }));
// app.use(bodyParser.json({ limit: "50mb" }));
// app.use(bodyParser.urlencoded({ limit: "50mb", extended: true, parameterLimit: 50000 }));

app.use("/api", require("./api"));
areYouSafeTabHandler.handlerForSafetyBotTab(app);

// Device integrations: alert tone for IP Speaker calls + Twilio SIP probe callback
app.use(require("./devices/publicRoutes"));
// Alarms & Sensors: inbound alerts from panic buttons / fire panels / sensors (JSON or CAP 1.2 XML)
app.post(
  "/v1/alerts/:publicId",
  express.text({
    type: ["application/xml", "text/xml", "application/cap+xml", "text/plain"],
    limit: "256kb",
  }),
  require("./services/devices/alarmInbound").handleAlert,
);
// Device Emulator for testing integrations without hardware — staging only.
if (String(process.env.DEVICE_SIMULATOR || "").toLowerCase() === "true") {
  app.use("/sim", require("./devices/simulator"));
  console.log(
    "[devices] Device Emulator enabled at /sim (DEVICE_SIMULATOR=true)",
  );
}

app.get("/", (req, res) => {
  res.send(
    `<h2>The Safety Check app is running</h2>
    <p>Follow the instructions in the README to configure the Microsoft Teams App and your environment variables.</p>`,
  );
});

app.get("/api/health/cron-diagnostics", async (req, res) => {
  try {
    const diagnostics = await getCronDiagnostics();
    res.json(diagnostics);
  } catch (err) {
    res.status(500).json({
      error: err?.message || "Failed to load cron diagnostics",
    });
  }
});

const server = app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
  socketService.attach(server);

  // Warm English UI/bot attribute translations from SYS_ATTRIBUTE_DEF_TRANS.
  const attributeTranslationService = require("./utils/attributeTranslationService");
  attributeTranslationService.warmCache().catch((err) => {
    console.error(
      "Attribute translation cache warm-up failed:",
      err?.message || err,
    );
  });

  // Warm CountryList/CityList catalogs so first location search is fast.
  const travelLocationsDb = require("./travelServices/travel-advisory-locations-db");
  const weatherLocationsDb = require("./travelServices/weather-alert-locations-db");

  const travelWarmStartedAt = Date.now();
  travelLocationsDb
    .warmTravelAdvisoryLocationsCache()
    .then((catalog) => {
      const ms = Date.now() - travelWarmStartedAt;
      const countries = catalog?.countries?.length ?? 0;
      const cities = catalog?.cities?.length ?? 0;
      console.log(
        `Travel advisory locations cache warmed in ${ms}ms (countries=${countries}, cities=${cities})`,
      );
    })
    .catch((err) => {
      console.error(
        "Travel advisory locations cache warm-up failed:",
        err?.message || err,
      );
    });

  const weatherWarmStartedAt = Date.now();
  weatherLocationsDb
    .warmWeatherAlertLocationsCache()
    .then((catalog) => {
      const ms = Date.now() - weatherWarmStartedAt;
      const countries = catalog?.countries?.length ?? 0;
      const cities = catalog?.cities?.length ?? 0;
      console.log(
        `Weather alert locations cache warmed in ${ms}ms (countries=${countries}, cities=${cities})`,
      );
    })
    .catch((err) => {
      console.error(
        "Weather alert locations cache warm-up failed:",
        err?.message || err,
      );
    });
});

server.keepAliveTimeout = 61 * 1000;

process.on("SIGTERM", shutDown);
process.on("SIGINT", shutDown);

function shutDown() {
  console.log("Closing server...");
  server.close(() => {
    console.log("Server closed successfully");
    // close SQL connection pool
    closeConnectionPool().then(() => {
      console.log(`SQL Connection Pool closed successfully`);
    });
  });
}

// app.use((err, req, res, next) => {
//   if (!err) {
//     return next();
//   }

//   processSafetyBotError(err, "", "", "");
//   res.status(500);
//   res.send('500: Internal server error');
// });

// Log and keep running: sends and status writes in progress live in memory,
// so exiting here would drop them. (The old handler referenced an undefined
// `e`, threw inside the handler and crashed the process.)
process.on("uncaughtException", function (err) {
  console.error("[PROCESS] uncaughtException:", err?.message || err);
  if (err?.stack) {
    console.error("[PROCESS] uncaughtException stack:", err.stack);
  }
});

process.on("unhandledRejection", function (reason) {
  const err =
    reason instanceof Error
      ? reason
      : new Error(String(reason ?? "unhandledRejection"));
  console.error("[PROCESS] unhandledRejection:", err.message);
  if (err.stack) {
    console.error("[PROCESS] unhandledRejection stack:", err.stack);
  }
  // Keep remote reporting off here — avoids recursive 499 spam from processError.
  //processSafetyBotError(err, "", "", "", "unhandledRejection");
});

String.prototype.replaceApostrophe = function () {
  return this.replace(/'/g, "''");
};

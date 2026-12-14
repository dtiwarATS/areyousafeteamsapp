const { parentPort } = require("worker_threads");
const parser = require("cron-parser");
const bot = require("../bot/bot");
const db = require("../db");
const incidentService = require("../services/incidentService");
const moment = require("moment-timezone");
const { AYSLog } = require("../utils/log");
const { processSafetyBotError } = require("../models/processError");
const { getFilesByIncId } = require("../db/dbOperations");
const {
  normalizeTimeTo24Hour,
  normalizeDateToYmd,
} = require("../utils");
const sql = require("mssql");
const { runGuardedJob, processConcurrently } = require("../utils/jobGuard");
const { activeTeamSql, activeTenantSql } = require("../utils/activeTenantFilter");

// Due incidents processed in parallel (keeps the small DB from being flooded).
const RECURR_INCIDENT_CONCURRENCY = 2;

(async () => {
  await runGuardedJob(
    "recurr",
    async () => {
  //get filter job from database
  //console.log("recurr job : start");
  const log = new AYSLog();
  let currentDateTime = moment(new Date()).utc().format("YYYY-MM-DD HH:mm");
  log.addLog(`recurr job : currentDateTime - ${currentDateTime}`);
  console.log("recurr job : currentDateTime - " + currentDateTime);
  // EVENT_START_DATE is checked in JS against the incident timezone (not UTC calendar day)
  let sqlJob = `SELECT A.ID AS INC_ID, B.ID AS SUB_EVENT_ID, B.CRON, B.TIMEZONE, A.INC_TYPE AS incType, A.INC_NAME, A.INC_NAME incTitle,A.IS_DRILL,A.TRANSLATED_TEXT_JSON, A.CREATED_BY AS createdById, 
    A.CREATED_BY_NAME AS createdByName, A.TEAM_ID, A.CHANNEL_ID, A.EVENT_START_DATE eventStartDate, A.EVENT_START_TIME eventStartTime, A.EVENT_END_DATE eventEndDate, A.EVENT_END_TIME eventEndTime, B.RUN_AT runAt 
    ,A.inc_type_id incTypeId, A.additionalInfo, A.travelUpdate, A.contactInfo, A.situation,A.RESPONSE_TYPE, A.RESPONSE_OPTIONS
    FROM dbo.vw_LegacyIncident A 
    LEFT JOIN dbo.vw_LegacySubEvent B ON A.ID = B.INC_ID 
    WHERE A.INC_TYPE = 'recurringIncident' AND CONVERT(DATETIME,'${currentDateTime}') >= CONVERT(DATETIME, B.RUN_AT)
    AND (A.IS_DELETED = 0 OR A.IS_DELETED IS NULL) AND A.INC_STATUS_ID != 2 AND isSavedAsDraft <> 1
    AND ${activeTenantSql("A.TenantId")}`;

  let jobsToBeExecutedArr = await db.getDataFromDB(sqlJob);
  log.addLog(`jobsToBeExecutedArr length - ${jobsToBeExecutedArr?.length}`);
  if (jobsToBeExecutedArr != null && jobsToBeExecutedArr.length > 0) {
    let saveLog = false;
    // send msgs
    await processConcurrently(
      jobsToBeExecutedArr,
      RECURR_INCIDENT_CONCURRENCY,
      async (job) => {
        // send teams msg and change the runAt time of the job to next interval
        try {
          const {
            CRON: cron,
            TIMEZONE: timeZone,
            INC_ID: incId,
            SUB_EVENT_ID: subEventId,
            TEAM_ID: teamId,
            INC_NAME: incTitle,
            eventStartDate,
            eventStartTime,
            eventEndDate,
            eventEndTime,
            IS_DRILL,
            TRANSLATED_TEXT_JSON,
          } = job;
          const tz =
            timeZone && String(timeZone).trim()
              ? String(timeZone).trim()
              : "UTC";
          const options = { tz };

          log.addLog(`incId: ${incId} subEventId: ${subEventId}`);
          log.addLog(`incTitle: ${incTitle} start`);

          const nowInTz = moment().tz(tz);

          // Skip until start date+time in the incident timezone
          const startYmd = normalizeDateToYmd(eventStartDate);
          if (startYmd) {
            const startMoment = moment.tz(
              `${startYmd} ${normalizeTimeTo24Hour(eventStartTime || "00:00")}`,
              "YYYY-MM-DD HH:mm",
              tz,
            );
            if (startMoment.isValid() && nowInTz.isBefore(startMoment)) {
              log.addLog(
                `incId: ${incId} skipped - before start ${startMoment.toISOString()}`,
              );
              return true;
            }
          }

          const endYmd = normalizeDateToYmd(eventEndDate);
          if (endYmd) {
            const endMoment = moment.tz(
              `${endYmd} ${normalizeTimeTo24Hour(eventEndTime || "23:59")}`,
              "YYYY-MM-DD HH:mm",
              tz,
            );
            if (endMoment.isValid() && nowInTz.isAfter(endMoment)) {
              log.addLog(
                `incId: ${incId} skipped - after end ${endMoment.toISOString()}`,
              );
              return true;
            }
          }

          log.addLog(`usrTZCurrentTime: ${nowInTz.format("YYYY-MM-DD HH:mm")}`);
          // recurring runs send to the incident's fixed recipient list (active tenant users; teams are only a filter)
          let eventMembersSql = `select A.[id] memberResponsesId, A.[user_id] id, A.[user_name] name, U.ConversationId conversationId,
          U.AadObjectId as userAadObjId, U.Email 'email'
          from vw_LegacyMemberResponse A
          JOIN dbo.TenantUser U on U.TenantUserId = A.TenantUserId AND U.IsActive = 1
          where A.inc_id = ${Number(incId)}`;
          let eventMembers = await db.getDataFromDB(eventMembersSql);

          if (eventMembers?.length > 0) {
            let companyData = await incidentService.getCompanyData(teamId);
            const filesData = await getFilesByIncId(incId);
            job = {
              ...job,
              eventMembers,
              companyData,
              filesData,
            };

            let interval = parser.parseExpression(cron, options);
            let nextRunAtUTC = interval.next().toISOString();
            // Advancing LAST_RUN_AT closes the previous occurrence (derived status).
            // Only the new LAST_RUN_AT remains In Progress; prior runAt values are Closed.
            // Claim this occurrence exactly once: only the run that moves RUN_AT
            // from the value it read gets to send (awaited + retried).
            const claim = await db.executeWithRetry(
              `UPDATE dbo.IncidentSchedule SET LastRunAt = TRY_CONVERT(datetime2, @runAt), NextRunAt = TRY_CONVERT(datetime2, @nextRunAt), IsCompleted = 1
               WHERE IncidentId = @subEventId AND dbo.fnIsoZ(NextRunAt) = @runAt`,
              {
                runAt: { type: sql.VarChar(512), value: job.runAt },
                nextRunAt: { type: sql.VarChar(512), value: nextRunAtUTC },
                subEventId: { type: sql.Int, value: Number(subEventId) },
              },
              { label: `recurr-job claim subEvent=${subEventId}` },
            );
            if (!claim?.rowsAffected?.[0]) {
              log.addLog(
                `incId: ${incId} subEvent ${subEventId} already claimed, skipped`,
              );
              return true;
            }

            log.addLog("send recurring safety message start");
            let allEventMsgDelivered = await bot.sendRecurrEventMsg(
              job,
              incId,
              incTitle,
              log,
            );
            log.addLog("send recurring safety message end");

            // if (allEventMsgDelivered) {
            //   let interval = parser.parseExpression(cron, options);
            //   let nextRunAtUTC = interval.next().toISOString();
            //   let sqlUpdate = `UPDATE MSTEAMS_SUB_EVENT SET LAST_RUN_AT = '${job.runAt}', RUN_AT = '${nextRunAtUTC}', COMPLETED = 1 WHERE ID = ${subEventId}`;
            //   await db.updateDataIntoDB(sqlUpdate, job?.createdById);
            // }
          }
          log.addLog(`incTitle: ${incTitle} end`);
          saveLog = true;
        } catch (err) {
          console.log(err);
          log.addLog(`Recurring inc error: ${err}`);
          processSafetyBotError(
            err,
            "",
            "",
            job.createdById,
            "error in recurr-job incId=" +
              job.INC_ID +
              " jobsToBeExecutedArr=" +
              JSON.stringify(jobsToBeExecutedArr),
          );
        }
      },
    );
    if (saveLog) {
      await log.saveLog();
    }
  }
    },
    { exitWhenSkipped: false },
  );

  //console.log("recurr job : end");
  // signal to parent that the job is done
  if (parentPort) parentPort.postMessage("done");
  else process.exit(0);
})();

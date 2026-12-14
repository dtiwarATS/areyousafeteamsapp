const {
  getUserLicenseDetails,
  getCompaniesData,
  getCompaniesDataBySuperUserId,
  parseCompanyData,
} = require("../db/dbOperations");
const Member = require("../models/Member");
const Incident = require("../models/Incident");
const sql = require("mssql");
const { getActivePoolPromise } = require("../db/dbContext");
const db = require("../db");
const { getCron, getNextRecurrenceRunAtUTC } = require("../utils");
const { formatedDate } = require("../utils/index");
const {
  ConnectorClient,
  MicrosoftAppCredentials,
} = require("botframework-connector");
const { processSafetyBotError } = require("../models/processError");
const {
  getUsersConversationId,
  getConversationParameters,
} = require("../api/apiMethods");
const {
  validatePhoneNumber,
  isPhoneNumberEmpty,
} = require("../utils/phoneValidation");

const parseEventData = (
  result,
  updateRecurrMemebersResp = false,
  myfiledata = [],
) => {
  let parsedDataArr = [];
  //console.log("result >>", result);
  if (result != null && result.length > 0) {
    let resultObj = result[0];
    // TODO: need to improve this logic of parsing
    Object.keys(resultObj).forEach((rootKey) => {
      let data =
        resultObj[rootKey] !== "" ? JSON.parse(resultObj[rootKey]) : [];

      data.forEach((parsedData) => {
        // return empty array if value of selected_members is  ''
        let selectedMembers = parsedData.selected_members
          .split(",")
          .filter((word) => /\w/.test(word));

        const membersCount =
          parsedData?.m?.length != null ? parsedData.m.length : 0;
        let messageDeliveredCount = 0;
        let memberResponseData = parsedData.m.map((member) => {
          var MembersCityData = member?.mRecurr?.[0]?.tu?.[0] || [];
          member.COUNTRY = MembersCityData.userCountry
            ? MembersCityData.userCountry
            : "";
          member.CITY = MembersCityData.userCity
            ? MembersCityData.userCity
            : "";
          member.DEPARTMENT = MembersCityData.userDepartment
            ? MembersCityData.userDepartment
            : "";
          member.STATE = MembersCityData.userState
            ? MembersCityData.userState
            : "";
          if (
            member.mRecurr != null &&
            member.mRecurr.length == 1 &&
            parsedData.inc_type === "recurringIncident"
          ) {
            if (updateRecurrMemebersResp) {
              const recurrMemberResp = member.mRecurr[0];
              member.respId = recurrMemberResp.respRecurrId;
              member.response = recurrMemberResp.responseR;
              member.response_value = recurrMemberResp.response_valueR;
              member.comment = recurrMemberResp.commentR;
              member.is_message_delivered =
                recurrMemberResp.is_message_deliveredR;
              member.msgStatus = recurrMemberResp.msgStatusR;
              member.response_via = recurrMemberResp.response_viaR;
              member.timestamp = recurrMemberResp.timestampR;
              member.admin_name = recurrMemberResp.admin_nameR;
              member.is_marked_by_admin = recurrMemberResp.is_marked_by_adminR;
              member.SafetyCheckVisitorsQuestion1Response =
                recurrMemberResp.SafetyCheckVisitorsQuestion1Response;
              member.SafetyCheckVisitorsQuestion2Response =
                recurrMemberResp.SafetyCheckVisitorsQuestion2Response;
              member.SafetyCheckVisitorsQuestion3Response =
                recurrMemberResp.SafetyCheckVisitorsQuestion3Response;
              member.EnableSafetycheckForVisitors =
                recurrMemberResp.EnableSafetycheckForVisitors;
            }
            // else {
            //   member = {
            //     ...member,
            //     ...member.mRecurr[0]
            //   }
            // }
          }

          if (member.is_message_delivered) {
            messageDeliveredCount++;
          }

          return new Member(member);
        });
        // get all media data
        // const mydata = []
        // incidentMediafils:mydata.filter((data)=>data.IncId==parsedData.id)
        parsedData = {
          ...parsedData,
          selectedMembers: selectedMembers,
          m: memberResponseData,
          membersCount,
          selectedMembersCount: selectedMembers.length,
          messageDeliveredCount,
          incidentMediafiles: myfiledata.filter(
            (data) => data.inc_id == parsedData.id,
          ),
        };

        parsedDataArr.push(new Incident(parsedData));
        // console.log("parsedDataArr >>", parsedDataArr);
      });
    });
  }

  return parsedDataArr;
};

const getInc = async (incId, runAt = null, userAadObjId = null) => {
  try {
    let eventData = {};
    let selectQuery = "";
    if (
      runAt != null &&
      runAt != "" &&
      runAt != "undefined" &&
      runAt != "null"
    ) {
      selectQuery = `SELECT inc.id, inc.inc_name, inc.inc_desc, inc.inc_type, inc.channel_id, inc.team_id, inc.created_date,inc.inc_type_id,
      inc.selected_members, inc.created_by, inc.CREATED_BY_NAME, inc.GUIDANCE, inc.additionalInfo, inc.travelUpdate, inc.contactInfo, inc.situation,
      inc.isTestRecord, inc.isSavedAsDraft, inc.updatedOn, inc.template_name,
      m.user_id, m.user_name, mRecurr.is_message_delivered, 
      mRecurr.response, mRecurr.response_value, mRecurr.comment, m.timestamp, inc.OCCURS_EVERY, inc.EVENT_START_DATE, inc.EVENT_START_TIME,
      inc.EVENT_END_DATE, inc.EVENT_END_TIME, inc.INC_STATUS_ID,inc.EnableSendReminders,inc.SendRemindersCount,inc.SendRemindersTime, GLI.[STATUS],
      inc.RESPONSE_TYPE, inc.RESPONSE_OPTIONS
      FROM MSTeamsIncidents inc
      LEFT JOIN MSTeamsMemberResponses m ON inc.id = m.inc_id
      LEFT JOIN MSTeamsMemberResponsesRecurr mRecurr on mRecurr.memberResponsesId = m.id
      LEFT JOIN (SELECT ID, LIST_ITEM [STATUS] FROM GEN_LIST_ITEM) GLI ON GLI.ID = INC.INC_STATUS_ID
      where inc.id = ${incId} and convert(datetime, runAt) = convert(datetime, '${runAt}')
      FOR JSON AUTO , INCLUDE_NULL_VALUES`;
    } else {
      selectQuery = `SELECT inc.id, inc.inc_name, inc.inc_desc, inc.inc_type, inc.channel_id, inc.team_id, inc.created_date,inc.inc_type_id,
      inc.selected_members, inc.created_by, inc.CREATED_BY_NAME, inc.GUIDANCE, inc.additionalInfo, inc.travelUpdate, inc.contactInfo, inc.situation,
      inc.isTestRecord, inc.isSavedAsDraft, inc.updatedOn, inc.template_name,
      m.user_id, m.user_name, m.is_message_delivered, 
      m.response, m.response_value, m.comment, m.timestamp, inc.OCCURS_EVERY, inc.EVENT_START_DATE, inc.EVENT_START_TIME,
      inc.EVENT_END_DATE, inc.EVENT_END_TIME, inc.INC_STATUS_ID,inc.EnableSendReminders,inc.SendRemindersCount,inc.SendRemindersTime, GLI.[STATUS],
      inc.RESPONSE_TYPE, inc.RESPONSE_OPTIONS
      FROM MSTeamsIncidents inc
      LEFT JOIN MSTeamsMemberResponses m ON inc.id = m.inc_id
      LEFT JOIN (SELECT ID, LIST_ITEM [STATUS] FROM GEN_LIST_ITEM) GLI ON GLI.ID = INC.INC_STATUS_ID
      where inc.id = ${incId}
      FOR JSON AUTO , INCLUDE_NULL_VALUES`;
    }

    const result = await db.getDataFromDB(selectQuery, userAadObjId);
    let parsedResult = await parseEventData(result);
    if (parsedResult.length > 0) {
      eventData = parsedResult[0];
    }
    return Promise.resolve(eventData);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getInc incId=" + incId,
    );
  }
};

const getAllIncQuery = (teamId, aadObjuserId, orderBy) => {
  let orderBySql = "";
  if (orderBy != null && orderBy == "desc") {
    orderBySql =
      " order by inc.INC_STATUS_ID, CAST(inc.created_date as datetime) desc, CAST(inc.updatedOn as datetime) desc, inc.id desc , m.[timestamp] desc, m.user_name ";
  }

  let whereSql = "",
    userPrincipalleftJoin = "";
  if (teamId != null) {
    whereSql = ` where inc.team_id = '${teamId}' or inc.team_id='-1' `;
    //userPrincipalleftJoin = ` LEFT JOIN (select distinct userPrincipalName, user_id from MSTeamsTeamsUsers where team_id = '${teamId}') tu on tu.user_id = m.user_id `;
  }

  if (aadObjuserId != null) {
    whereSql = ` where  inc.team_id  in (select team_id from MSTeamsInstallationDetails where (user_obj_id = '${aadObjuserId}' OR super_users like '%${aadObjuserId}%' OR WHO_CAN_CREATE_INCIDENT like '%${aadObjuserId}%' ) AND uninstallation_date is null and team_id is not null and team_id <> '') or inc.team_id='-1' `;
    //userPrincipalleftJoin = ` LEFT JOIN (select distinct userPrincipalName, user_id from MSTeamsTeamsUsers) tu on tu.user_id = m.user_id `;
  }

  let selectQuery = `
  SELECT inc.id, inc.inc_name, inc.inc_desc, inc.inc_type, inc.channel_id, inc.team_id, inc.IS_DRILL as isDrill,
  inc.selected_members, inc.created_by, inc.created_date, inc.CREATED_BY_NAME, inc.EVENT_START_DATE, inc.EVENT_START_TIME, inc.inc_type_id, 
  inc.additionalInfo, inc.travelUpdate, inc.contactInfo, inc.situation, inc.isTestRecord, inc.isSavedAsDraft,inc.isSaveAsTemplate, inc.updatedOn, inc.template_name,inc.EnableSendReminders,inc.SendRemindersCount,inc.SendRemindersTime,
  m.id respId, m.user_id, m.user_name, m.is_message_delivered, m.response, m.response_value, m.response_via,
  m.SafetyCheckVisitorsQuestion1Response,
  m.SafetyCheckVisitorsQuestion2Response,
  m.SafetyCheckVisitorsQuestion3Response ,

  m.comment, m.timestamp, m.message_delivery_status msgStatus, m.[timestamp], m.is_marked_by_admin, m.admin_name,
  
  mRecurr.id respRecurrId, mRecurr.response responseR, mRecurr.response_value response_valueR, mRecurr.response_via response_viaR, mRecurr.comment commentR, mRecurr.admin_name admin_nameR,
  mRecurr.is_marked_by_admin is_marked_by_adminR, mRecurr.message_delivery_status msgStatusR, mRecurr.is_message_delivered is_message_deliveredR, 
  mRecurr.[timestamp] timestampR, inc.INC_STATUS_ID,
  COALESCE(
    (SELECT TOP 1 LAST_RUN_AT FROM MSTEAMS_SUB_EVENT WHERE INC_ID = inc.id),
    (SELECT TOP 1 r.runAt FROM MSTeamsMemberResponsesRecurr r
     INNER JOIN MSTeamsMemberResponses mr ON mr.id = r.memberResponsesId
     WHERE mr.inc_id = inc.id AND r.runAt IS NOT NULL
     ORDER BY CONVERT(DATETIME, r.runAt) DESC)
  ) lastRunAt,
      tu.COUNTRY AS userCountry,
      tu.CITY AS userCity,
      tu.STATE AS userState,
      tu.DEPARTMENT AS userDepartment,
  inc.RESPONSE_TYPE, inc.RESPONSE_OPTIONS
  FROM MSTeamsIncidents inc
  LEFT JOIN MSTeamsMemberResponses m ON inc.id = m.inc_id
  -- one location row per member (MSTeamsTeamsUsers has a row per team), preferring the incident team
  OUTER APPLY (
    SELECT TOP 1 tu1.COUNTRY, tu1.CITY, tu1.STATE, tu1.DEPARTMENT
    FROM MSTeamsTeamsUsers tu1
    WHERE tu1.user_id = m.user_id
    ORDER BY CASE WHEN tu1.team_id = inc.team_id THEN 0 ELSE 1 END
  ) tu
  LEFT JOIN MSTEAMS_SUB_EVENT mse on inc.id = mse.INC_ID
  Left join MSTeamsMemberResponsesRecurr mRecurr on mRecurr.memberResponsesId = m.id and mRecurr.runat = mse.LAST_RUN_AT
  
  ${whereSql} ${orderBySql}
  FOR JSON AUTO , INCLUDE_NULL_VALUES`;

  return selectQuery;
};

const getAllIncByTeamId = async (teamId, orderBy, userObjId) => {
  try {
    const selectQuery = getAllIncQuery(teamId, null, orderBy);
    const result = await db.getDataFromDB(selectQuery, userObjId);

    let parsedResult = await parseEventData(result, true);
    return Promise.resolve(parsedResult);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      userObjId,
      "error in getAllIncByTeamId orderBy=" + orderBy,
    );
  }
};

const getAllIncQueryByTenantId = (tenantId, orderBy, incidentId = null) => {
  let orderBySql = "";
  if (orderBy != null && orderBy == "desc") {
    orderBySql =
      " order by inc.INC_STATUS_ID, CAST(inc.created_date as datetime) desc, CAST(inc.updatedOn as datetime) desc, inc.id desc , m.[timestamp] desc, m.user_name ";
  }

  let whereSql = ` where inc.team_id in (
    select team_id from MSTeamsInstallationDetails
    where user_tenant_id = '${tenantId}'
      and uninstallation_date is null
      and team_id is not null and team_id <> ''
  )`;

  if (incidentId != null) {
    whereSql += ` and inc.id = ${incidentId}`;
  }

  const selectQuery1 = `
  SELECT inc.id, inc.inc_name, inc.inc_desc, inc.inc_type, inc.channel_id, inc.team_id, inc.IS_DRILL as isDrill,
  inc.selected_members, inc.created_by, inc.created_date, inc.CREATED_BY_NAME, inc.EVENT_START_DATE, inc.EVENT_START_TIME, inc.inc_type_id, 
  inc.additionalInfo, inc.travelUpdate, inc.contactInfo, inc.situation, inc.isTestRecord, inc.isSavedAsDraft,inc.isSaveAsTemplate, inc.updatedOn, inc.template_name,inc.EnableSendReminders,inc.SendRemindersCount,inc.SendRemindersTime,
  m.id respId, m.user_id, m.user_name, m.is_message_delivered, m.response, m.response_value, m.response_via,
  m.SafetyCheckVisitorsQuestion1Response,
  m.SafetyCheckVisitorsQuestion2Response,
  m.SafetyCheckVisitorsQuestion3Response ,

  m.comment, m.timestamp, m.message_delivery_status msgStatus, m.[timestamp], m.is_marked_by_admin, m.admin_name,
  
  mRecurr.id respRecurrId, mRecurr.response responseR, mRecurr.response_value response_valueR, mRecurr.response_via response_viaR, mRecurr.comment commentR, mRecurr.admin_name admin_nameR,
  mRecurr.is_marked_by_admin is_marked_by_adminR, mRecurr.message_delivery_status msgStatusR, mRecurr.is_message_delivered is_message_deliveredR, 
  mRecurr.[timestamp] timestampR, inc.INC_STATUS_ID,
  COALESCE(
    (SELECT TOP 1 LAST_RUN_AT FROM MSTEAMS_SUB_EVENT WHERE INC_ID = inc.id),
    (SELECT TOP 1 r.runAt FROM MSTeamsMemberResponsesRecurr r
     INNER JOIN MSTeamsMemberResponses mr ON mr.id = r.memberResponsesId
     WHERE mr.inc_id = inc.id AND r.runAt IS NOT NULL
     ORDER BY CONVERT(DATETIME, r.runAt) DESC)
  ) lastRunAt,
      tu.COUNTRY AS userCountry,
      tu.CITY AS userCity,
      tu.STATE AS userState,
      tu.DEPARTMENT AS userDepartment,
  inc.RESPONSE_TYPE, inc.RESPONSE_OPTIONS
  FROM MSTeamsIncidents inc
  LEFT JOIN MSTeamsMemberResponses m ON inc.id = m.inc_id
  -- one location row per member (MSTeamsTeamsUsers has a row per team), preferring the incident team
  OUTER APPLY (
    SELECT TOP 1 tu1.COUNTRY, tu1.CITY, tu1.STATE, tu1.DEPARTMENT
    FROM MSTeamsTeamsUsers tu1
    WHERE tu1.user_id = m.user_id
    ORDER BY CASE WHEN tu1.team_id = inc.team_id THEN 0 ELSE 1 END
  ) tu
  LEFT JOIN MSTEAMS_SUB_EVENT mse on inc.id = mse.INC_ID
  Left join MSTeamsMemberResponsesRecurr mRecurr on mRecurr.memberResponsesId = m.id and mRecurr.runat = mse.LAST_RUN_AT
  
  ${whereSql} ${orderBySql}
  FOR JSON AUTO , INCLUDE_NULL_VALUES`;

  return selectQuery1;
};

const getAllIncByTenantId = async (tenantId, orderBy) => {
  try {
    const selectQuery = getAllIncQueryByTenantId(tenantId, orderBy);
    const result = await db.getDataFromDB(selectQuery);
    const parsedResult = await parseEventData(result, true);
    return Promise.resolve(parsedResult);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in getAllIncByTenantId tenantId=" +
        tenantId +
        " orderBy=" +
        orderBy,
    );
  }
};

const getIncByTenantId = async (tenantId, incidentId, orderBy) => {
  try {
    const selectQuery = getAllIncQueryByTenantId(tenantId, orderBy, incidentId);
    const result = await db.getDataFromDB(selectQuery);
    const parsedResult = await parseEventData(result, true);
    return Promise.resolve(parsedResult);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in getIncByTenantId tenantId=" +
        tenantId +
        " incidentId=" +
        incidentId,
    );
  }
};

const getTeamInfoByTenantId = async (tenantId) => {
  try {
    const sqlTeamInfo = `SELECT team_id AS teamId, team_name AS teamName, user_id AS userid
      FROM MSTeamsInstallationDetails
      WHERE user_tenant_id = '${tenantId}' AND uninstallation_date IS NULL`;
    const result = await db.getDataFromDB(sqlTeamInfo);
    return Promise.resolve(result);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in getTeamInfoByTenantId tenantId=" + tenantId,
    );
  }
};

const getMessageActivityLogByIncidentId = async (incidentId, runAt = null) => {
  try {
    const pool = await getActivePoolPromise();
    const request = pool.request().input("incId", sql.Int, incidentId);

    let filterSql = "WHERE IncidentId = @incId";
    if (
      runAt != null &&
      runAt !== "" &&
      runAt !== "undefined" &&
      runAt !== "null"
    ) {
      request.input("runAt", sql.NVarChar(100), String(runAt));
      const nextRunRes = await pool
        .request()
        .input("incId", sql.Int, incidentId)
        .input("runAt", sql.NVarChar(100), String(runAt)).query(`
          SELECT TOP 1 Mmrr.runAt AS nextRunAt
          FROM MSTeamsMemberResponsesRecurr Mmrr
          INNER JOIN MSTeamsMemberResponses m ON m.id = Mmrr.memberResponsesId
          WHERE m.inc_id = @incId
            AND Mmrr.runAt IS NOT NULL
            AND CONVERT(DATETIME, Mmrr.runAt) > CONVERT(DATETIME, @runAt)
          ORDER BY CONVERT(DATETIME, Mmrr.runAt) ASC;
        `);
      const nextRunAt = nextRunRes?.recordset?.[0]?.nextRunAt;
      filterSql += " AND MessageSendDateTime >= CONVERT(DATETIME, @runAt)";
      if (nextRunAt != null && nextRunAt !== "") {
        request.input("nextRunAt", sql.NVarChar(100), String(nextRunAt));
        filterSql += " AND MessageSendDateTime < CONVERT(DATETIME, @nextRunAt)";
      }
    }

    const result = await request.query(
      `SELECT *
       FROM vw_MessageActivityLogWithUser
       ${filterSql}
       ORDER BY MessageSendDateTime DESC`,
    );
    return Promise.resolve(result?.recordset || []);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in getMessageActivityLogByIncidentId incidentId=" + incidentId,
    );
    return Promise.resolve([]);
  }
};

const getTemplateList = async (userId) => {
  const sqlQuery = `select -1 as 'incId', 'None' as 'incTemplate' UNION select id incId,template_name 'incTemplate'  from MSTeamsIncidents where isSaveAsTemplate=1 and created_by='${userId}' or team_id='-1'`;
  const userResult = await db.getDataFromDB(sqlQuery, userId);
  return userResult;
};

const getAdmins = async (aadObjuserId, TeamID) => {
  console.log("came in method");
  try {
    const adminData = [];

    let userSql;
    if (TeamID != "null") {
      userSql = `select * from MSTeamsInstallationDetails where team_id='${TeamID}'`;
    } else {
      userSql = `select user_obj_id, super_users, team_id, team_name from msteamsinstallationdetails where team_id in
      (select team_id from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}') and uninstallation_date is null order by team_name`;
    }

    const userResult = await db.getDataFromDB(userSql, aadObjuserId);
    const teamsIds = [];
    if (userResult != null && userResult.length > 0) {
      userResult.map((usr) => {
        const superUsersArr = [];
        const userTeamId = usr.team_id;
        if (usr.user_obj_id != null) {
          if (!superUsersArr.includes(usr.user_obj_id)) {
            superUsersArr.push(usr.user_obj_id);
          }

          if (usr.super_users != null && usr.super_users.trim() != "") {
            let superUsers = usr.super_users.split(",");
            if (superUsers.length > 0) {
              superUsers.map((superUsr) => {
                superUsersArr.push(superUsr);
              });
            }
          }

          if (
            (aadObjuserId !== usr.user_obj_id ||
              (usr.super_users != null && usr.super_users.trim() != "")) &&
            !teamsIds.includes(userTeamId)
          ) {
            teamsIds.push({ userTeamId, superUsersArr });
          }
        }
      });
    }

    let allTeamsAdminsData = [];

    if (teamsIds && teamsIds.length > 0) {
      await Promise.all(
        teamsIds.map(async (teamObj) => {
          try {
            const teamId = teamObj.userTeamId;
            const superUsersArr = teamObj.superUsersArr;

            let selectQuery = "";
            if (superUsersArr.length > 0) {
              selectQuery = `SELECT distinct A.user_id,A.user_aadobject_id,A.LANGUAGE_ID,B.SOS_NOTIFICATION,B.INTEGRATION_CONFIGURE,B.SHOW_SOS_BUTTON as ALLOW_USERS_TO_SEND_SOS_REQUEST,B.created_date,B.FOLLOW_UP_INCIDENT_NOTIFICATION,B.SEND_INCIDENT_MESSAGES_VIA,B.PHONE_FIELD, B.serviceUrl, B.user_tenant_id, A.user_name, B.team_id, B.team_name,B.IS_APP_PERMISSION_GRANTED,B.SEND_EMAIL
                            FROM MSTEAMSTEAMSUSERS A 
                            LEFT JOIN MSTEAMSINSTALLATIONDETAILS B ON A.TEAM_ID = B.TEAM_ID
                            WHERE A.team_id in ('${teamId}') AND A.USER_AADOBJECT_ID <> '${aadObjuserId}' AND A.USER_AADOBJECT_ID IN ('${superUsersArr.join(
                              "','",
                            )}') and b.serviceUrl is not null and b.user_tenant_id is not null and b.uninstallation_date is null;`;
            } else {
              selectQuery = `select user_id, serviceUrl, user_tenant_id, user_name from msteamsinstallationdetails where team_id in
              (select team_id from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}') and uninstallation_date is null;`;
            }

            const result = await db.getDataFromDB(selectQuery, aadObjuserId);
            //console.log(result);
            if (result && result.length > 0) {
              allTeamsAdminsData = allTeamsAdminsData.concat(result);
            }
          } catch (err) {
            console.log(err);
          }
        }),
      );
      const usersQuery = ` select * from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}'; `;
      const userResult = await db.getDataFromDB(usersQuery, aadObjuserId);

      adminData.push(allTeamsAdminsData);
      adminData.push(userResult);
    }

    return Promise.resolve(adminData);
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, TeamID, "", aadObjuserId, "error in getAdmins");
  }
};

const addComment = async (assistanceId, comment, ts, aadObjuserId) => {
  try {
    let sqlUpdate = `UPDATE MSTeamsAssistance SET comments = '${comment.replaceAll(
      "'",
      "''",
    )}', comment_date = '${ts}' WHERE id = ${assistanceId}`;
    let res = await db.updateDataIntoDB(sqlUpdate, aadObjuserId);
    console.log(res);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      aadObjuserId,
      "error in addComment assistanceId=" +
        assistanceId +
        " comment=" +
        comment +
        " ts=" +
        ts,
    );
  }
};

const updateSosStatus = async (
  assistanceId,
  ts,
  closedbyuser,
  aadObjuserId = "",
) => {
  try {
    let sqlUpdate = `
 update MSTeamsAssistance
 set status='Closed',closed_by_user='${closedbyuser}',closed_at='${ts}'
 where id=${assistanceId}`;
    let res = await db.updateDataIntoDB(sqlUpdate, aadObjuserId);
    console.log(res);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      aadObjuserId,
      "error in updateSosStatus assistanceId=" +
        assistanceId +
        " comment=" +
        comment +
        " ts=" +
        ts,
    );
  }
};

const getAssistanceData = async (aadObjuserId) => {
  try {
    // Match all Teams user_ids for this AAD user (multi-team), not only TOP 1.
    // SOS create (incl. fast path) may persist a different team user_id than TOP 1.
    let selectQuery = `SELECT *,(select top 1 user_name from MSTeamsTeamsUsers tt where tt.user_aadobject_id = MSTeamsAssistance.closed_by_user and user_name is not null and user_name<>'') 'closed_by_user_name' from MSTeamsAssistance where user_id in (select user_id from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}') ORDER BY id`;

    const result = await db.getDataFromDB(selectQuery, aadObjuserId);
    return Promise.resolve(result);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      aadObjuserId,
      "error in getAssistanceData",
    );
  }
};

const getAllUserAssistanceData = async (userid, teamid, incidentId = null) => {
  try {
    const parsedIncidentId =
      incidentId != null && incidentId !== "" ? parseInt(incidentId, 10) : NaN;
    const incidentFilterA = Number.isFinite(parsedIncidentId)
      ? ` AND a.id = ${parsedIncidentId}`
      : "";
    let selectQuery = "";
    if (teamid && teamid != null && teamid != "null" && teamid != "NULL") {
      selectQuery = `
SELECT
    a.id,
    a.user_id,
    COALESCE(u.user_name, sg.alarm_name) AS UserName,
    u.CITY,
    u.COUNTRY,
    u.DEPARTMENT,
    a.sent_to_ids,
    u.user_aadobject_id,
    a.status,
    (select top 1 user_name from MSTeamsTeamsUsers where user_aadobject_id=a.FIRST_RESPONDER) as first_responder,
	a.FIRST_RESPONDER_RESPONDED_AT as responded_at,
    a.closed_by_user,
    (SELECT TOP 1 user_name 
     FROM MSTeamsTeamsUsers tt 
     WHERE tt.user_aadobject_id = a.closed_by_user 
       AND user_name IS NOT NULL 
       AND user_name <> '') AS closed_by_user_name,
    a.closed_at,
    a.comment_date AS real_comment_date,
    (
        SELECT TOP 1 ISNULL(mid.team_name, '') 
             + CASE WHEN mid.team_name IS NOT NULL AND mid.team_name <> '' 
                    THEN ' - ' ELSE '' END
             + REPLACE(COALESCE(ulist.UserList, ''), ', and ', ' and ')
        FROM (
            SELECT STRING_AGG(
                       CASE 
                          WHEN x.cnt > 1 AND x.rn = x.cnt THEN 'and ' + x.user_name
                          ELSE x.user_name
                       END, ', ') 
                       WITHIN GROUP (ORDER BY x.rn) AS UserList
            FROM (
                SELECT
                    u2.user_name,
                    ROW_NUMBER() OVER (ORDER BY s.ordinal) AS rn,
                    COUNT(*) OVER() AS cnt
                FROM STRING_SPLIT(a.sent_to_ids, ',', 1) s
                LEFT JOIN dbo.MSTeamsTeamsUsers u2
                       ON LTRIM(RTRIM(s.value)) = u2.user_id
                      AND u2.team_id = a.team_ids
            ) x
        ) ulist
        LEFT JOIN dbo.MSTeamsInstallationDetails mid
               ON mid.team_id = a.team_ids
    ) AS SentToUserNames,
    a.comments,
    CASE
        WHEN a.comments IS NOT NULL AND LEN(a.comments) > 0 
             THEN TRY_CONVERT(datetime, a.comment_date)
        ELSE TRY_CONVERT(datetime, a.requested_date)
    END AS requested_date,
    a.requested_date AS Real_requested_date,
    a.team_ids,

    -- 🔹 NEW COLUMN: Collect successful send channels with friendly names
    ISNULL((
        SELECT STRING_AGG(mal2.ChannelName, ', ')
        FROM (
            SELECT DISTINCT 
                CASE mal.MessageSentVia
                    WHEN 'SOS_TEAMS' THEN 'Teams'
                    WHEN 'SOS_SMS' THEN 'SMS'
                    WHEN 'SOS_WHATSAPP' THEN 'WhatsApp'
                    ELSE 'TEAMS'   -- default fallback
                END AS ChannelName
            FROM MessageActivityLog mal
            WHERE TRY_CONVERT(int, MAL.IncidentId) = a.id
              AND mal.DeliveryStatus = 'SEND_SUCCESS'
        ) mal2
    ), 'TEAMS') AS send_via

FROM dbo.MSTeamsAssistance a
LEFT JOIN dbo.MSTeamsTeamsUsers u
       ON u.user_id = a.user_id
      AND u.team_id = a.team_ids
-- Alarms & Sensors SOS: user_id = 'system:alarm:<public_id>', may be sent to several teams
OUTER APPLY (
    SELECT TOP 1 dg.name + ' (Alarm)' AS alarm_name
    FROM dbo.DEVICE_GROUP dg
    WHERE a.user_id = 'system:alarm:' + dg.public_id
) sg
WHERE (
        a.team_ids IN ('${teamid}')
        OR (sg.alarm_name IS NOT NULL
            AND ',' + REPLACE(a.team_ids, ' ', '') + ',' LIKE '%,${teamid},%')
      )
  ${incidentFilterA}
  AND LTRIM(RTRIM(ISNULL(COALESCE(u.user_name, sg.alarm_name), ''))) <> ''
ORDER BY Real_requested_date DESC, u.user_name;

 
`;
    } else {
      selectQuery = `
;WITH A AS (
    SELECT
        a.*,
        CASE
            WHEN a.comments IS NOT NULL AND LEN(a.comments) > 0
                THEN TRY_CONVERT(datetime2, a.comment_date)
            ELSE TRY_CONVERT(datetime2, a.requested_date)
        END AS sort_dt
    FROM dbo.MSTeamsAssistance a
    WHERE 1=1 ${incidentFilterA}
),
B AS (
    SELECT
        A.id,
        A.user_id,
        u.CITY,
        u.COUNTRY,
        u.DEPARTMENT,
        COALESCE(u.user_name, sg.alarm_name) AS UserName,
        A.sent_to_ids,
        u.user_aadobject_id,
        A.status,

        (SELECT TOP 1 tu.user_name
         FROM MSTeamsTeamsUsers tu
         WHERE tu.user_aadobject_id = A.FIRST_RESPONDER
        ) AS first_responder,

        A.FIRST_RESPONDER_RESPONDED_AT AS responded_at,
        A.closed_by_user,

        (SELECT TOP 1 tu.user_name
         FROM MSTeamsTeamsUsers tu
         WHERE tu.user_aadobject_id = A.closed_by_user
           AND tu.user_name IS NOT NULL
           AND tu.user_name <> ''
        ) AS closed_by_user_name,

        A.closed_at,
        A.comment_date AS real_comment_date,

        (
            SELECT STUFF((
                SELECT DISTINCT ', ' + u2.user_name
                FROM STRING_SPLIT(A.sent_to_ids, ',', 1) s
                JOIN MSTeamsTeamsUsers u2
                    ON LTRIM(RTRIM(s.value)) = u2.user_id
                FOR XML PATH(''), TYPE
            ).value('.', 'NVARCHAR(MAX)'), 1, 2, '')
        ) AS SentToUserNames,

        A.comments,
        CONVERT(varchar(23), A.sort_dt, 121) AS requested_date,
        A.requested_date AS Real_requested_date,
        A.team_ids,
        A.sort_dt,

        ISNULL((
            SELECT STRING_AGG(ChannelName, ', ')
            FROM (
                SELECT DISTINCT
                    CASE mal.MessageSentVia
                        WHEN 'SOS_TEAMS' THEN 'TEAMS'
                        WHEN 'SOS_SMS' THEN 'SMS'
                        WHEN 'SOS_WHATSAPP' THEN 'WHATSAPP'
                        ELSE 'TEAMS'
                    END AS ChannelName
                FROM MessageActivityLog mal
                WHERE TRY_CONVERT(int, mal.IncidentId) = A.id
                  AND mal.DeliveryStatus = 'SEND_SUCCESS'
            ) x
        ), 'TEAMS') AS send_via,

        -- 🔑 de-dup key
        ROW_NUMBER() OVER (PARTITION BY A.id ORDER BY A.sort_dt DESC) AS rn

    FROM A
    LEFT JOIN MSTeamsTeamsUsers u
        ON u.user_id = A.user_id
    OUTER APPLY (
        SELECT TOP 1 dg.name + ' (Alarm)' AS alarm_name
        FROM dbo.DEVICE_GROUP dg
        WHERE A.user_id = 'system:alarm:' + dg.public_id
    ) sg
)

SELECT *
FROM B
WHERE rn = 1
  AND (
        user_aadobject_id = '${userid}'
        OR EXISTS (
            SELECT 1
            FROM MSTeamsInstallationDetails mid
            WHERE mid.uninstallation_date IS NULL
              AND EXISTS (
                    SELECT 1
                    FROM STRING_SPLIT(B.team_ids, ',', 1) t
                    WHERE LTRIM(RTRIM(t.value)) = mid.team_id
              )
              AND (
                    mid.user_obj_id = '${userid}'
                    OR (',' + mid.super_users + ',' LIKE '%,' + '${userid}' + ',%')
              )
        )
    )
ORDER BY sort_dt DESC;


`;
    }

    const result = await db.getDataFromDB(selectQuery, userid);
    return Promise.resolve(result);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      aadObjuserId,
      "error in getAllUserAssistanceData",
    );
  }
};

const getAllIncByUserId = async (aadObjuserId, orderBy) => {
  try {
    const selectQuery = getAllIncQuery(null, aadObjuserId, orderBy);
    const result = await db.getDataFromDB(selectQuery, aadObjuserId);
    const myfiledata = [];
    let parsedResult = await parseEventData(result, true, myfiledata);
    return Promise.resolve(parsedResult);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      aadObjuserId,
      "error in getAllIncByUserId orderBy=" + orderBy,
    );
  }
};

const getIncGuidance = async (incId) => {
  try {
    let eventData = {};
    let selectQuery = `SELECT Guidance  FROM MSTeamsIncidents inc where inc.id = ${incId}`;

    const result = await db.getDataFromDB(selectQuery);
    if (result.length > 0) {
      eventData = result[0].Guidance;
    }
    return Promise.resolve(eventData);
  } catch (err) {
    console.log(err);
  }
};

const createNewInc = async (
  incObj,
  selectedMembersResp,
  memberChoises,
  userAadObjId,
  responseSelectedTeams,
  teamIds,
  incId,
  tempincid,
) => {
  let newInc = null;
  try {
    if (
      incObj.selectedMembers.length === 0 &&
      memberChoises &&
      memberChoises.length > 0
    ) {
      const selectedMembers = memberChoises.map((m) => {
        return m.value;
      });
      incObj.selectedMembers = selectedMembers;
    }
    let incidentValues = Object.keys(incObj).map((key) => incObj[key]);
    if (incId && incId > 0) {
      let updateQuery = db.getUpdateDataIntoDBQuery(
        "MSTeamsIncidents",
        incidentValues,
        "id",
        incId,
        userAadObjId,
      );
      updateQuery += `update MSTeamsIncidents set LAST_UPDATED_BY='${userAadObjId}' where id=${incId}`;
      if (updateQuery != null) {
        const result = await db.updateDataIntoDB(updateQuery, userAadObjId);
        if (result != null) {
          const selectQuery = `delete from MSTeamsIncResponseSelectedUsers where inc_id = ${incId}
                                delete from MSTeamsIncResponseSelectedTeams where incId = ${incId}
                               SELECT * FROM MSTeamsIncidents WHERE id = ${incId};`;
          const incResult = await db.getDataFromDB(selectQuery, userAadObjId);
          if (incResult != null && incResult.length > 0) {
            newInc = new Incident(incResult[0]);
          }
        }
      }
    } else {
      const res = await db.insertDataIntoDB("MSTeamsIncidents", incidentValues);
      if (res && res.length > 0) {
        newInc = new Incident(res[0]);
      }
    }
    if (newInc != null) {
      if (tempincid != null) {
        const updatefilequerry = `update filesdata set inc_id=${newInc.incId} where inc_id=${tempincid}`;
        const res = await db.updateDataIntoDB(updatefilequerry);
      }
      if (selectedMembersResp && selectedMembersResp != "") {
        await saveIncResponseSelectedUsers(
          newInc.incId,
          selectedMembersResp,
          memberChoises,
          userAadObjId,
        );
        incObj.responseSelectedUsers = selectedMembersResp;
      }
      if (responseSelectedTeams && responseSelectedTeams != "") {
        await saveIncResponseSelectedTeams(
          newInc.incId,
          responseSelectedTeams,
          teamIds,
          userAadObjId,
        );
        incObj.responseSelectedTeams = responseSelectedTeams;
      }
    }
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in createNewInc incObj=" + JSON.stringify(incObj),
    );
  }
  return Promise.resolve(newInc);
};

const saveInc = async (actionData, companyData, memberChoises, serviceUrl) => {
  // const { inc_title: title, inc_created_by: createdBy } = actionData;
  if (actionData.guidance != undefined)
    actionData.guidance = actionData.guidance.replace(/\n/g, "\n\n");

  let selectedMembers = actionData.selected_members;
  if (
    (selectedMembers == null || selectedMembers.length == 0) &&
    companyData.teamId != null
  ) {
    try {
      var credentials = new MicrosoftAppCredentials(
        process.env.MicrosoftAppId,
        process.env.MicrosoftAppPassword,
      );
      var connectorClient = new ConnectorClient(credentials, {
        baseUri: serviceUrl,
      });

      const allTeamMembers =
        await connectorClient.conversations.getConversationMembers(
          companyData.teamId,
        );
      if (allTeamMembers != null && allTeamMembers.length > 0) {
        selectedMembers = allTeamMembers.map((m) => {
          return m.id;
        });
      }
    } catch (err) {
      console.log(err);
    }
  }

  let incObj = {
    incTitle: actionData.inc_title,
    incDesc: "",
    incType: "onetime",
    channelId: companyData.teamId,
    teamId: companyData.teamId,
    selectedMembers: selectedMembers || "",
    incCreatedBy: actionData.inc_created_by.id,
    createdDate: new Date(Date.now()).toISOString(),
    occursEvery: "",
    startDate: "",
    startTime: "",
    endDate: "",
    endTime: "",
    incCreatedByName: actionData.inc_created_by.name,
    guidance: actionData.guidance ? actionData.guidance : "",
    incStatusId: 1,
  };
  let newInc = createNewInc(
    incObj,
    actionData.selected_members_response,
    memberChoises,
  );
  return Promise.resolve(newInc);
};

const saveRecurrInc = async (
  actionData,
  companyData,
  memberChoises,
  serviceUrl,
) => {
  if (actionData.guidance != undefined)
    actionData.guidance = actionData.guidance.replace(/\n/g, "\n\n");
  let incObj = {
    incTitle: actionData.inc_title,
    incDesc: "",
    incType: "recurringIncident",
    channelId: companyData.teamId,
    teamId: companyData.teamId,
    selectedMembers: actionData.selected_members || "",
    incCreatedBy: actionData.inc_created_by.id,
    createdDate: new Date(Date.now()).toISOString(),
    occursEvery: actionData.eventDays.toString(),
    startDate: actionData.startDate,
    startTime: actionData.startTime,
    endDate: actionData.endDate,
    endTime: actionData.endTime,
    incCreatedByName: actionData.inc_created_by.name,
    guidance: actionData.guidance ? actionData.guidance : "",
    incStatusId: 1,
  };
  // console.log("incObj >> ", incObj);
  let incidentValues = Object.keys(incObj).map((key) => incObj[key]);
  // console.log("incidentValues >> ", incidentValues);
  const res = await db.insertDataIntoDB("MSTeamsIncidents", incidentValues);

  let newInc = createNewInc(
    incObj,
    actionData.selected_members_response,
    memberChoises,
  );
  return Promise.resolve(newInc);
};

const saveRecurrSubEventInc = async (actionData, companyData, userTimeZone) => {
  let newInc = {};
  try {
    const incData = actionData.incident;
    const tz =
      userTimeZone && String(userTimeZone).trim()
        ? String(userTimeZone).trim()
        : "UTC";
    let cron = getCron(incData.startTime, incData.occursEvery);
    let nextRunAtUTC = getNextRecurrenceRunAtUTC(
      cron,
      tz,
      incData.startDate,
      incData.startTime,
    );

    let incSubEventObj = {
      incId: incData.incId,
      subEventType: "recurringIncident",
      cron,
      nextRunAtUTC,
      timezone: tz,
      completed: false,
    };

    let incidentEventValues = Object.keys(incSubEventObj).map(
      (key) => incSubEventObj[key],
    );
    const res = await db.insertDataIntoDB(
      "MSTEAMS_SUB_EVENT",
      incidentEventValues,
    );
  } catch (error) {
    console.log(error);
  }

  return Promise.resolve(newInc);
};

const deleteInc = async (incId, userAadObjId) => {
  let incName = null;
  try {
    pool = await getActivePoolPromise();

    const query = `
      DELETE FROM MSTeamsMemberResponses
      WHERE inc_id = @incId;

      DECLARE @Deleted TABLE (inc_name NVARCHAR(MAX));

      DELETE FROM MSTeamsIncidents
      OUTPUT DELETED.inc_name INTO @Deleted
      WHERE id = @incId;

      SELECT * FROM @Deleted;
    `;

    const res = await pool
      .request()
      .input("incId", sql.Int, incId)
      .query(query);

    if (res.recordset.length > 0) {
      incName = res.recordset[0].inc_name;
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in deleteInc incId=" + incId,
    );
  }
  return Promise.resolve(incName);
};

/**
 * Normalize Recurr/LAST_RUN_AT values (Date or string) to a comparable string.
 */
const toRunAtString = (value) => {
  if (value == null || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
};

/**
 * Delete a single recurring occurrence (Recurr rows for runAt).
 * If no occurrences remain, deletes the whole incident series.
 * Returns { deletedSeries, incName?, remainingCount? }.
 */
const deleteOccurrence = async (incId, runAt, userAadObjId) => {
  try {
    if (
      incId == null ||
      runAt == null ||
      runAt === "" ||
      runAt === "undefined" ||
      runAt === "null"
    ) {
      return { deletedSeries: false, error: "Missing incId or runAt" };
    }

    pool = await getActivePoolPromise();
    const parsedIncId = Number(incId);
    const requestedRunAt = toRunAtString(runAt);

    const allRunRes = await pool.request().input("incId", sql.Int, parsedIncId)
      .query(`
        SELECT Mmrr.runAt
        FROM MSTeamsMemberResponsesRecurr Mmrr
        INNER JOIN MSTeamsMemberResponses m ON m.id = Mmrr.memberResponsesId
        WHERE m.inc_id = @incId AND Mmrr.runAt IS NOT NULL
        GROUP BY Mmrr.runAt
        ORDER BY CONVERT(DATETIME, Mmrr.runAt) DESC;
      `);

    const allRunAts = (allRunRes?.recordset || [])
      .map((row) => toRunAtString(row.runAt))
      .filter(Boolean);

    const exactRunAt = allRunAts.find(
      (stored) =>
        stored === requestedRunAt || areRunAtEqual(stored, requestedRunAt),
    );

    if (!exactRunAt) {
      return { deletedSeries: false, error: "Occurrence not found" };
    }

    await pool
      .request()
      .input("incId", sql.Int, parsedIncId)
      .input("runAt", sql.NVarChar(100), exactRunAt).query(`
        DELETE Mmrr
        FROM MSTeamsMemberResponsesRecurr Mmrr
        INNER JOIN MSTeamsMemberResponses m ON m.id = Mmrr.memberResponsesId
        WHERE m.inc_id = @incId
          AND (
            Mmrr.runAt = @runAt
            OR (
              TRY_CONVERT(DATETIME, Mmrr.runAt) IS NOT NULL
              AND TRY_CONVERT(DATETIME, @runAt) IS NOT NULL
              AND TRY_CONVERT(DATETIME, Mmrr.runAt) = TRY_CONVERT(DATETIME, @runAt)
            )
          );
      `);

    const remainingRunAts = allRunAts.filter(
      (stored) =>
        stored !== exactRunAt && !areRunAtEqual(stored, requestedRunAt),
    );
    if (remainingRunAts.length === 0) {
      // Last occurrence only — clear run data but keep the recurring incident on the list.
      // Use "Delete incident" to remove the entire series.
      await pool.request().input("incId", sql.Int, parsedIncId).query(`
          UPDATE MSTEAMS_SUB_EVENT
          SET LAST_RUN_AT = NULL
          WHERE INC_ID = @incId;
        `);
      return {
        deletedSeries: false,
        remainingCount: 0,
        lastOccurrenceDeleted: true,
      };
    }

    const lastRunRes = await pool.request().input("incId", sql.Int, parsedIncId)
      .query(`
        SELECT TOP 1 LAST_RUN_AT AS lastRunAt
        FROM MSTEAMS_SUB_EVENT
        WHERE INC_ID = @incId;
      `);
    const currentLastRunAt = toRunAtString(
      lastRunRes?.recordset?.[0]?.lastRunAt,
    );

    if (
      areRunAtEqual(currentLastRunAt, requestedRunAt) ||
      currentLastRunAt === exactRunAt
    ) {
      const newLastRunAt = remainingRunAts[0];
      await pool
        .request()
        .input("incId", sql.Int, parsedIncId)
        .input("lastRunAt", sql.NVarChar(100), String(newLastRunAt)).query(`
          UPDATE MSTEAMS_SUB_EVENT
          SET LAST_RUN_AT = @lastRunAt
          WHERE INC_ID = @incId;
        `);
    }

    return {
      deletedSeries: false,
      remainingCount: remainingRunAts.length,
    };
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in deleteOccurrence incId=" + incId + " runAt=" + runAt,
    );
    return { deletedSeries: false, error: "Failed to delete occurrence" };
  }
};

const addMemberResponseDetails = async (respDetailsObj) => {
  try {
    console.log("test addMemberResponseDetails");
    const responseVia = (
      respDetailsObj.responseVia ||
      respDetailsObj.response_via ||
      "TEAMS"
    )
      .toString()
      .replace(/'/g, "''");
    const recurrRespQuery = `insert into MSTeamsMemberResponsesRecurr(memberResponsesId, runAt, is_message_delivered, response, response_value, comment, conversationId, activityId, message_delivery_status, message_delivery_error, response_via) 
          values(${respDetailsObj.memberResponsesId}, '${respDetailsObj.runAt}', ${respDetailsObj.isDelivered}, 0, NULL, NULL, '${respDetailsObj.conversationId}', '${respDetailsObj.activityId}', ${respDetailsObj.status}, '${respDetailsObj.error}', '${responseVia}')`;

    //console.log("insert query => ", recurrRespQuery);
    await pool.request().query(recurrRespQuery);
  } catch (err) {
    console.log();
  }
};

const addMembersIntoIncData = async (
  incId,
  allMembers,
  requesterId,
  userAadObjId,
) => {
  let incData = null;
  try {
    // One set-based insert per 1000 members (instead of one statement per
    // member), retried on transient errors; members already present for this
    // incident are skipped so a repeated call never creates duplicates.
    const rows = [];
    const seen = new Set();
    for (const member of allMembers || []) {
      const memberid = member?.id || member?.value;
      if (!memberid || seen.has(memberid)) continue;
      seen.add(memberid);
      rows.push({
        u: String(memberid),
        n: String(member.name || member.title || ""),
      });
    }
    const chunkSize = 1000;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize);
      await db.executeWithRetry(
        `INSERT INTO MSTeamsMemberResponses (inc_id, user_id, user_name, is_message_delivered, response, response_value, comment, [timestamp])
         SELECT @incId, j.userId, j.userName, 0, 0, NULL, NULL, NULL
         FROM OPENJSON(@json) WITH (userId varchar(255) '$.u', userName nvarchar(255) '$.n') j
         WHERE NOT EXISTS (SELECT 1 FROM MSTeamsMemberResponses r
                           WHERE r.inc_id = @incId AND r.user_id = j.userId);`,
        {
          incId: { type: sql.Int, value: Number(incId) },
          json: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(chunk) },
        },
        { label: `addMembersIntoIncData inc=${incId}` },
      );
    }

    // const selectQuery = `SELECT inc.id, inc.inc_name, inc.inc_desc, inc.inc_type, inc.channel_id, inc.team_id, inc.selected_members, inc.created_by,
    //   m.user_id, m.user_name, m.is_message_delivered, m.response, m.response_value,
    //   m.comment, m.timestamp FROM MSTeamsIncidents inc
    //   LEFT JOIN MSTeamsMemberResponses m
    //   ON inc.id = m.inc_id
    //   where inc.id = ${incId}
    //   FOR JSON AUTO , INCLUDE_NULL_VALUES`;

    // const result = await db.getDataFromDB(selectQuery, userAadObjId);
    // let parsedResult = await parseEventData(result);
    // if (parsedResult.length > 0) {
    //   incData = parsedResult[0];
    // }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in addMembersIntoIncData incId=" +
        incId +
        " allMembers=" +
        allMembers,
    );
  }

  return Promise.resolve(incData);
};

const updateIncResponseData = async (
  incidentId,
  userId,
  responseValue,
  incData,
  respTimestamp,
  userAadObjId = "",
  responseVia = "Teams",
) => {
  pool = await getActivePoolPromise();
  const via =
    typeof responseVia === "string" && responseVia.trim()
      ? responseVia.trim().replace(/'/g, "''")
      : "Teams";
  let updateRespRecurrQuery = null;
  if (
    incData != null &&
    (incData.incType == "recurringIncident" || incData.runAt != null)
  ) {
    updateRespRecurrQuery =
      `UPDATE MSTeamsMemberResponsesRecurr SET response = 1, response_value = ${responseValue}, timestamp = '${respTimestamp}', response_via = '${via}' WHERE convert(datetime, runAt) = convert(datetime, '${incData.runAt}' )` +
      `and memberResponsesId = (select top 1 ID from MSTeamsMemberResponses ` +
      `WHERE INC_ID = ${incidentId} AND (user_id = '${userId}' or user_id = '${userAadObjId}'))` +
      ` and convert(datetime, runAt) = (select convert(datetime, LAST_RUN_AT) from MSTEAMS_SUB_EVENT where INC_ID = ${incidentId})`;
  } else {
    updateRespRecurrQuery = `UPDATE MSTeamsMemberResponses SET response = 1 , response_value = ${responseValue}, timestamp = '${respTimestamp}', response_via = '${via}' WHERE inc_id = ${incidentId} AND (user_id = '${userId}' or user_id = '${userAadObjId}')`;
  }

  if (updateRespRecurrQuery != null) {
    console.log("update query >> ", updateRespRecurrQuery);
    // a user's safety response must not be lost to a transient DB error
    await db.executeWithRetry(
      updateRespRecurrQuery,
      {},
      { label: `updateIncResponseData inc=${incidentId}` },
    );
  }

  return Promise.resolve();
};

const updateIncResponseComment = async (
  incidentId,
  userId,
  commentText = "",
  incData,
  userAadObjId = "",
  respTimestamp = null,
) => {
  pool = await getActivePoolPromise();

  const escapedComment = String(commentText || "").replace(/'/g, "''");
  const escapeId = (id) => String(id).replace(/'/g, "''");
  const escapedTimestamp =
    typeof respTimestamp === "string" &&
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(respTimestamp.trim())
      ? respTimestamp.trim().replace(/'/g, "''")
      : null;
  const timestampSql = escapedTimestamp
    ? `, timestamp = '${escapedTimestamp}'`
    : "";

  const idSet = new Set();
  if (userId != null && String(userId).trim() !== "") {
    idSet.add(String(userId).trim());
  }
  if (userAadObjId != null && String(userAadObjId).trim() !== "") {
    idSet.add(String(userAadObjId).trim());
  }

  // Resolve Teams roster user_id from AAD (same approach as SMS comment updates)
  if (userAadObjId && String(userAadObjId).trim() !== "") {
    try {
      const resolveResult = await pool.request().query(`
        SELECT DISTINCT user_id
        FROM MSTeamsTeamsUsers
        WHERE user_aadobject_id = '${escapeId(userAadObjId)}'
          AND team_id = (SELECT team_id FROM MSTeamsIncidents WHERE id = ${incidentId})
      `);
      (resolveResult?.recordset || []).forEach((row) => {
        if (row?.user_id) idSet.add(String(row.user_id));
      });
    } catch (err) {
      console.log("updateIncResponseComment resolve user_id error", err);
    }
  }

  if (idSet.size === 0) {
    console.log("updateIncResponseComment: no user ids to match", {
      incidentId,
      userId,
      userAadObjId,
    });
    return Promise.resolve();
  }

  const userIdMatch = Array.from(idSet)
    .map((id) => `user_id = '${escapeId(id)}'`)
    .join(" OR ");

  // Match updateIncResponseData: recurring when type is recurring OR runAt is present
  const isRecurringPath =
    incData != null &&
    (incData.incType == "recurringIncident" || incData.runAt != null);

  if (isRecurringPath && incData.runAt != null) {
    const incStatusId = await getIncStatus(incidentId, incData.runAt);
    if (incStatusId == -1 || incStatusId == 2) {
      return Promise.resolve({ ignored: true, reason: "occurrence_closed" });
    }
  }

  // Always update parent row (one-time dashboard reads m.comment)
  const mainQuery = `UPDATE MSTeamsMemberResponses SET comment = '${escapedComment}'${timestampSql} WHERE inc_id = ${incidentId} AND (${userIdMatch})`;
  console.log("updateIncResponseComment main >> ", mainQuery);
  const mainResult = await pool.request().query(mainQuery);
  console.log(
    "updateIncResponseComment main rowsAffected >> ",
    mainResult?.rowsAffected,
  );

  // Recurring dashboard overwrites with commentR — update Recurr as well
  if (isRecurringPath) {
    let recurrQuery;
    if (incData.runAt != null) {
      recurrQuery =
        `UPDATE MSTeamsMemberResponsesRecurr SET comment = '${escapedComment}'${timestampSql} WHERE convert(datetime, runAt) = convert(datetime, '${incData.runAt}') ` +
        `AND memberResponsesId IN (SELECT ID FROM MSTeamsMemberResponses WHERE INC_ID = ${incidentId} AND (${userIdMatch}))`;
    } else {
      recurrQuery =
        `UPDATE MSTeamsMemberResponsesRecurr SET comment = '${escapedComment}'${timestampSql} ` +
        `WHERE memberResponsesId IN (SELECT ID FROM MSTeamsMemberResponses WHERE INC_ID = ${incidentId} AND (${userIdMatch}))`;
    }
    console.log("updateIncResponseComment recurr >> ", recurrQuery);
    const recurrResult = await pool.request().query(recurrQuery);
    console.log(
      "updateIncResponseComment recurr rowsAffected >> ",
      recurrResult?.rowsAffected,
    );
  }

  return Promise.resolve();
};

const safteyvisiterresponseupdate = async (
  incidentId,
  userId,
  commentText = "",
  incData,
  qestionNumber,
  dataToBeUpdated,
) => {
  pool = await getActivePoolPromise();

  let query = null;

  if (qestionNumber == 1) {
    query = `UPDATE MSTeamsMemberResponses SET SafetyCheckVisitorsQuestion1Response = '${dataToBeUpdated}' WHERE inc_id = ${incidentId} AND user_id = '${userId}'`;
  } else if (qestionNumber == 2) {
    query = `UPDATE MSTeamsMemberResponses SET SafetyCheckVisitorsQuestion2Response = '${dataToBeUpdated}' WHERE inc_id = ${incidentId} AND user_id = '${userId}'`;
  } else if (qestionNumber == 3) {
    query = `UPDATE MSTeamsMemberResponses SET SafetyCheckVisitorsQuestion3Response = '${dataToBeUpdated}' WHERE inc_id = ${incidentId} AND user_id = '${userId}'`;
  }
  console.log("update query >> ", query);
  await pool.request().query(query);

  return Promise.resolve();
};

const getAllInc = async (teamId) => {
  try {
    let eventData = [];
    const selectQuery = `SELECT inc.id, case inc.inc_type when 'recurringIncident' then inc.inc_name + ' (Recurring Incident)' else  inc.inc_name end inc_name, inc.inc_desc, inc.inc_type, inc.channel_id, inc.team_id, inc.selected_members, inc.created_by,
    m.user_id, m.user_name, m.is_message_delivered, m.response, m.response_value, 
    m.comment, m.timestamp FROM MSTeamsIncidents inc
    LEFT JOIN MSTeamsMemberResponses m
    ON inc.id = m.inc_id
	  WHERE inc.team_id = '${teamId}'
    ORDER BY inc.id DESC
    FOR JSON AUTO , INCLUDE_NULL_VALUES`;

    const result = await db.getDataFromDB(selectQuery);
    let parsedResult = await parseEventData(result);
    if (parsedResult.length > 0) {
      eventData = parsedResult;
    }
    return Promise.resolve(eventData);
  } catch (err) {
    console.log(err);
  }
};

const getCompanyData = async (teamId) => {
  let companyDataObj = {};
  let companyDataSql = `SELECT top 1  ind.*, sd.SubscriptionType FROM MSTeamsInstallationDetails ind
left join MSTeamsSubscriptionDetails sd on sd.id = ind.SubscriptionDetailsId where team_id = '${teamId}'`;
  const result = await db.getDataFromDB(companyDataSql);
  if (result != null && result.length > 0) {
    companyDataObj = {
      userId: result[0].user_id,
      userTenantId: result[0].user_tenant_id,
      userObjId: result[0].user_obj_id,
      userName: result[0].user_name,
      email: result[0].email,
      teamId: result[0].team_id,
      teamName: result[0].team_name,
      superUser: [],
      createdDate: result[0].created_date,
      welcomeMessageSent: result[0].welcomeMessageSent,
      serviceUrl: result[0].serviceUrl,
      IS_APP_PERMISSION_GRANTED: result[0].IS_APP_PERMISSION_GRANTED,
      PHONE_FIELD: result[0].PHONE_FIELD,
      send_whatsapp: result[0].SEND_WHATSAPP,
      WHATSAPP_TOKEN: result[0].WHATSAPP_TOKEN,
      WHATSAPP_PHONE_NUMBER_ID: result[0].WHATSAPP_PHONE_NUMBER_ID,
      SEND_EMAIL: result[0].SEND_EMAIL,
      LANGUAGE: result[0].LANGUAGE,
      INTEGRATION_CONFIGURE: result[0].INTEGRATION_CONFIGURE,
      ALLOW_USERS_TO_SEND_SOS_REQUEST: result[0].SHOW_SOS_BUTTON,
      SENT_WHATSAPP_COUNT: result[0].SENT_WHATSAPP_COUNT,
      SubscriptionType: result[0].SubscriptionType,
      SENT_VOICE_CALL_COUNT: result[0].SENT_VOICE_CALL_COUNT,
      sent_sms_count: result[0].sent_sms_count,
    };
  }
  return companyDataObj;
};

const getLastRunAt = async (incId) => {
  const sqlLastRunAt = `SELECT LAST_RUN_AT lastRunAt FROM MSTEAMS_SUB_EVENT WHERE INC_ID = ${incId}`;
  const result = await db.getDataFromDB(sqlLastRunAt);
  let lastRunAt = null;
  if (result != null && result.length > 0) {
    lastRunAt = result[0].lastRunAt;
  }
  return Promise.resolve(lastRunAt);
};

const areRunAtEqual = (a, b) => {
  if (a == null || b == null || a === "" || b === "") return false;
  const aTime = new Date(a).getTime();
  const bTime = new Date(b).getTime();
  if (!Number.isNaN(aTime) && !Number.isNaN(bTime)) {
    return aTime === bTime;
  }
  return String(a).trim() === String(b).trim();
};

const getRecurringOccurrences = async (incId, month = null, year = null) => {
  try {
    let filterSql = "";
    if (month != null && month !== "" && !Number.isNaN(Number(month))) {
      filterSql += ` AND MONTH(CONVERT(DATETIME, Mmrr.runAt)) = ${Number(month)}`;
    }
    if (year != null && year !== "" && !Number.isNaN(Number(year))) {
      filterSql += ` AND YEAR(CONVERT(DATETIME, Mmrr.runAt)) = ${Number(year)}`;
    }

    const sql = `
      SELECT Mmrr.runAt
      FROM MSTeamsMemberResponsesRecurr Mmrr
      INNER JOIN MSTeamsMemberResponses m ON m.id = Mmrr.memberResponsesId
      WHERE m.inc_id = ${incId} AND Mmrr.runAt IS NOT NULL ${filterSql}
      GROUP BY Mmrr.runAt
      ORDER BY CONVERT(DATETIME, Mmrr.runAt) DESC`;

    const result = await db.getDataFromDB(sql);
    let lastRunAt = await getLastRunAt(incId);
    const incStatusId = await getIncStatus(incId);
    const incidentClosed = incStatusId === 2;

    const runAtList = (result || [])
      .map((row) => row.runAt)
      .filter((runAt) => runAt != null && runAt !== "");

    // If LAST_RUN_AT is missing, treat newest Recurr runAt as latest
    if (!lastRunAt && runAtList.length > 0) {
      lastRunAt = runAtList[0];
    }

    const occurrences = runAtList.map((runAt) => {
      const isLatest = areRunAtEqual(runAt, lastRunAt);
      const status = isLatest && !incidentClosed ? "Ongoing" : "Closed";
      return {
        runAt,
        status,
        isLatest,
      };
    });

    return {
      lastRunAt,
      incidentStatusId: incStatusId,
      occurrences,
    };
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in getRecurringOccurrences incId=" + incId,
    );
    return { lastRunAt: null, incidentStatusId: -1, occurrences: [] };
  }
};

const getRecurringOccurrencesBatch = async (
  incIds,
  month = null,
  year = null,
) => {
  const emptyResult = {};
  try {
    const ids = (Array.isArray(incIds) ? incIds : [])
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id) && id > 0);
    if (ids.length === 0) {
      return emptyResult;
    }

    const uniqueIds = [...new Set(ids)];
    const idList = uniqueIds.join(",");

    let filterSql = "";
    if (month != null && month !== "" && !Number.isNaN(Number(month))) {
      filterSql += ` AND MONTH(CONVERT(DATETIME, Mmrr.runAt)) = ${Number(month)}`;
    }
    if (year != null && year !== "" && !Number.isNaN(Number(year))) {
      filterSql += ` AND YEAR(CONVERT(DATETIME, Mmrr.runAt)) = ${Number(year)}`;
    }

    const [runAtRows, lastRunRows, statusRows] = await Promise.all([
      db.getDataFromDB(`
        SELECT m.inc_id AS incId, Mmrr.runAt
        FROM MSTeamsMemberResponsesRecurr Mmrr
        INNER JOIN MSTeamsMemberResponses m ON m.id = Mmrr.memberResponsesId
        WHERE m.inc_id IN (${idList}) AND Mmrr.runAt IS NOT NULL ${filterSql}
        GROUP BY m.inc_id, Mmrr.runAt
        ORDER BY m.inc_id, CONVERT(DATETIME, Mmrr.runAt) DESC`),
      db.getDataFromDB(`
        SELECT INC_ID AS incId, LAST_RUN_AT AS lastRunAt
        FROM MSTEAMS_SUB_EVENT
        WHERE INC_ID IN (${idList})`),
      db.getDataFromDB(`
        SELECT id AS incId, inc_status_id AS incidentStatusId
        FROM MSTeamsIncidents
        WHERE id IN (${idList})`),
    ]);

    const lastRunByInc = {};
    (lastRunRows || []).forEach((row) => {
      lastRunByInc[Number(row.incId)] = row.lastRunAt || null;
    });

    const statusByInc = {};
    (statusRows || []).forEach((row) => {
      statusByInc[Number(row.incId)] = Number(row.incidentStatusId);
    });

    const runAtsByInc = {};
    uniqueIds.forEach((id) => {
      runAtsByInc[id] = [];
    });
    (runAtRows || []).forEach((row) => {
      const id = Number(row.incId);
      if (!runAtsByInc[id]) runAtsByInc[id] = [];
      if (row.runAt != null && row.runAt !== "") {
        runAtsByInc[id].push(row.runAt);
      }
    });

    const byIncId = {};
    uniqueIds.forEach((incId) => {
      const runAtList = runAtsByInc[incId] || [];
      let lastRunAt = lastRunByInc[incId] || null;
      if (!lastRunAt && runAtList.length > 0) {
        lastRunAt = runAtList[0];
      }
      const incStatusId = statusByInc[incId] != null ? statusByInc[incId] : -1;
      const incidentClosed = incStatusId === 2;
      const occurrences = runAtList.map((runAt) => {
        const isLatest = areRunAtEqual(runAt, lastRunAt);
        const status = isLatest && !incidentClosed ? "Ongoing" : "Closed";
        return { runAt, status, isLatest };
      });
      byIncId[String(incId)] = {
        lastRunAt,
        incidentStatusId: incStatusId,
        occurrences,
      };
    });

    return byIncId;
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in getRecurringOccurrencesBatch",
    );
    return emptyResult;
  }
};

const getIncByOccurrenceRunAt = async (incId, runAt, userAadObjId = null) => {
  try {
    if (
      runAt == null ||
      runAt === "" ||
      runAt === "undefined" ||
      runAt === "null"
    ) {
      return null;
    }
    const escapedRunAt = String(runAt).replace(/'/g, "''");
    const selectQuery = `
      SELECT inc.id, inc.inc_name, inc.inc_desc, inc.inc_type, inc.channel_id, inc.team_id, inc.IS_DRILL as isDrill,
      inc.selected_members, inc.created_by, inc.created_date, inc.CREATED_BY_NAME, inc.EVENT_START_DATE, inc.EVENT_START_TIME, inc.inc_type_id, 
      inc.additionalInfo, inc.travelUpdate, inc.contactInfo, inc.situation, inc.isTestRecord, inc.isSavedAsDraft,inc.isSaveAsTemplate, inc.updatedOn, inc.template_name,inc.EnableSendReminders,inc.SendRemindersCount,inc.SendRemindersTime,
      m.id respId, m.user_id, m.user_name, m.is_message_delivered, m.response, m.response_value, m.response_via,
      m.SafetyCheckVisitorsQuestion1Response,
      m.SafetyCheckVisitorsQuestion2Response,
      m.SafetyCheckVisitorsQuestion3Response ,
      m.comment, m.timestamp, m.message_delivery_status msgStatus, m.[timestamp], m.is_marked_by_admin, m.admin_name,
      mRecurr.id respRecurrId, mRecurr.response responseR, mRecurr.response_value response_valueR, mRecurr.response_via response_viaR, mRecurr.comment commentR, mRecurr.admin_name admin_nameR,
      mRecurr.is_marked_by_admin is_marked_by_adminR, mRecurr.message_delivery_status msgStatusR, mRecurr.is_message_delivered is_message_deliveredR, 
      mRecurr.[timestamp] timestampR, inc.INC_STATUS_ID,
      (SELECT TOP 1 LAST_RUN_AT FROM MSTEAMS_SUB_EVENT WHERE INC_ID = inc.id) lastRunAt,
          tu.COUNTRY AS userCountry,
          tu.CITY AS userCity,
          tu.STATE AS userState,
          tu.DEPARTMENT AS userDepartment,
      inc.RESPONSE_TYPE, inc.RESPONSE_OPTIONS
      FROM MSTeamsIncidents inc
      LEFT JOIN MSTeamsMemberResponses m ON inc.id = m.inc_id
      LEFT JOIN MSTeamsTeamsUsers tu ON tu.user_id = m.user_id
      LEFT JOIN MSTeamsMemberResponsesRecurr mRecurr on mRecurr.memberResponsesId = m.id
        AND CONVERT(DATETIME, mRecurr.runAt) = CONVERT(DATETIME, '${escapedRunAt}')
      WHERE inc.id = ${incId}
      FOR JSON AUTO , INCLUDE_NULL_VALUES`;

    const result = await db.getDataFromDB(selectQuery, userAadObjId);
    const parsedResult = await parseEventData(result, true);
    if (parsedResult != null && parsedResult.length > 0) {
      return parsedResult[0];
    }
    return null;
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getIncByOccurrenceRunAt incId=" + incId + " runAt=" + runAt,
    );
    return null;
  }
};

const verifyDuplicateInc = async (teamId, incTitle) => {
  try {
    if (teamId != null && teamId != "") {
      const sqlLastRunAt = `SELECT INC_NAME FROM MSTEAMSINCIDENTS WHERE INC_NAME = '${incTitle.replaceApostrophe()}' AND TEAM_ID = '${teamId}' AND (isSaveAsTemplate != 1 or isSaveAsTemplate is null)`;
      const result = await db.getDataFromDB(sqlLastRunAt);
      return result != null && result.length > 0;
    }
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      "",
      "error in verifyDuplicateInc incTitle=" + incTitle,
    );
  }
  return false;
};

const saveIncResponseSelectedUsers = async (
  incId,
  userIds,
  memberChoises,
  userAadObjId,
) => {
  try {
    if (
      incId != null &&
      userIds != null &&
      userIds != "" &&
      userIds.split(",").length > 0
    ) {
      let query = "";
      const userIdsArr = userIds.split(",");
      for (let u = 0; u < userIdsArr.length; u++) {
        const userId = userIdsArr[u];
        let userName = "";
        if (memberChoises != null) {
          const usrObj = memberChoises.find((m) => m.value == userId);
          if (usrObj != null) {
            userName = usrObj.title;
          }
        }
        query += `insert into MSTeamsIncResponseSelectedUsers(inc_id, user_id, user_name) values(${incId}, '${userId}', N'${userName.replace(
          /'/g,
          "''",
        )}');`;
      }
      //console.log("insert query => ", query);
      if (query != "") {
        await db.insertData(query, userAadObjId);
        //await pool.request().query(query);
      }
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in saveIncResponseSelectedUsers incId=" +
        incId +
        " userIds=" +
        userIds +
        " memberChoises=" +
        memberChoises,
    );
  }
};

const saveIncResponseSelectedTeams = async (
  incId,
  channelIds,
  teamIds,
  userAadObjId,
) => {
  try {
    if (
      incId != null &&
      channelIds != null &&
      channelIds != "" &&
      channelIds.split(",").length > 0
    ) {
      let query = "";
      const channelIdsArr = channelIds.split(",");
      for (let c = 0; c < channelIdsArr.length; c++) {
        const channelId = channelIdsArr[c];
        let teamId = "",
          teamName = "",
          channelName = "";
        if (teamIds != null) {
          const teamObj = teamIds.find((m) => m.channelId == channelId);
          if (teamObj != null) {
            teamId = teamObj.teamId;
            teamName = teamObj.teamName;
            channelName = teamObj.channelName;
          }
        }
        query += `insert into MSTeamsIncResponseSelectedTeams(incId, teamId, teamName, channelId, channelName) values(${incId}, '${teamId}', N'${teamName.replace(
          /'/g,
          "''",
        )}', '${channelId}', N'${channelName.replace(/'/g, "''")}');`;
      }
      //console.log("insert query => ", query);
      if (query != "") {
        await db.insertData(query, userAadObjId);
        //await pool.request().query(query);
      }
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamIds,
      "",
      userAadObjId,
      "error in saveIncResponseSelectedTeams incId=" +
        incId +
        " channelIds=" +
        channelIds,
    );
  }
};

const saveIncResponseUserTS = async (respUserTSquery, userAadObjId) => {
  try {
    if (respUserTSquery != null && respUserTSquery != "") {
      console.log("insert query => ", respUserTSquery);
      await pool.request().query(respUserTSquery);
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in saveIncResponseUserTS respUserTSquery=" + respUserTSquery,
    );
  }
};

const getIncResponseSelectedUsersList = async (incId, userAadObjId) => {
  try {
    console.log("inside getIncResponseSelectedUsersList", { incId });
    const sql = `
WITH IncidentUsers AS
(
    SELECT
        id,
        inc_id,
        user_id,
        user_name
    FROM MSTeamsIncResponseSelectedUsers
    WHERE inc_id = ${incId}
),
MatchedUsers AS
(
    SELECT
        mtu.user_id AS matched_user_id,
        mtu.LANGUAGE_ID,
        mtu.conversationId,
        mtu.id
    FROM MSTeamsTeamsUsers mtu
    INNER JOIN IncidentUsers iu
        ON mtu.user_id = iu.user_id

    UNION ALL

    SELECT
        mtu.user_aadobject_id AS matched_user_id,
        mtu.LANGUAGE_ID,
        mtu.conversationId,
        mtu.id
    FROM MSTeamsTeamsUsers mtu
    INNER JOIN IncidentUsers iu
        ON mtu.user_aadobject_id = iu.user_id
),
RankedUsers AS
(
    SELECT
        matched_user_id,
        LANGUAGE_ID,
        conversationId,
        ROW_NUMBER() OVER (
            PARTITION BY matched_user_id
            ORDER BY id DESC
        ) AS rn
    FROM MatchedUsers
)
SELECT
    iu.id,
    iu.inc_id,
    iu.user_id,
    iu.user_name,
    ru.LANGUAGE_ID,
    ru.conversationId
FROM IncidentUsers iu
LEFT JOIN RankedUsers ru
    ON ru.matched_user_id = iu.user_id
    AND ru.rn = 1;
      `;
    const result = await db.getDataFromDB(sql, userAadObjId);
    console.log("after getIncResponseSelectedUsersList", { incId, sql });
    return Promise.resolve(result);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getIncResponseSelectedUsersList incId=" + incId,
    );
  }
};

const getIncResponseSelectedChannelList = async (incId, userAadObjId) => {
  try {
    const sql = `select id, incId, channelId from MSTeamsIncResponseSelectedTeams where incId = ${incId};`;
    const result = await db.getDataFromDB(sql, userAadObjId);
    return Promise.resolve(result);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getIncResponseSelectedChannelList incId=" + incId,
    );
  }
};

const getUserTenantDetails = async (incId, userAadObjId) => {
  try {
    const sql =
      `select top 1 user_tenant_id, serviceUrl from msteamsinstallationdetails where team_id ` +
      ` in (select team_id from MSTeamsIncidents where id = ${incId})`;
    const result = await db.getDataFromDB(sql, userAadObjId);
    let tenantDetails = null;
    if (result != null && result.length > 0) {
      tenantDetails = result[0];
    }
    return Promise.resolve(tenantDetails);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId + "error in getUserTenantDetails incId=" + incId,
    );
  }
};

const getIncResponseUserTS = async (incId, runAt) => {
  try {
    let runAtFilter = "";
    if (runAt != null) {
      runAtFilter = ` and convert(datetime, a.runAt) = convert(datetime, '${runAt}' )`;
    }
    const sql =
      `SELECT A.conversationId, A.activityId FROM MSTEAMSINCRESPONSEUSERTS A` +
      ` LEFT JOIN MSTEAMSINCRESPONSESELECTEDUSERS B ON A.INCRESPONSESELECTEDUSERID = B.ID` +
      ` WHERE B.INC_ID = ${incId} ${runAtFilter};`;
    const result = await db.getDataFromDB(sql);
    return Promise.resolve(result);
  } catch (err) {
    console.log(err);
  }
};

const getRecurrenceMembersResponse = async (incId) => {
  try {
    const recurrMembersRespQuery =
      "SELECT distinct inc.id, m.user_id, m.user_name , mr.is_message_delivered, mr.response, mr.response_value, " +
      "mr.comment, m.timestamp " +
      "FROM MSTeamsIncidents inc " +
      "LEFT JOIN MSTeamsMemberResponses m  ON inc.id = m.inc_id " +
      "LEFT JOIN MSTEAMS_SUB_EVENT mse on inc.id = mse.INC_ID " +
      "left join MSTeamsMemberResponsesRecurr mr on mr.memberResponsesId = m.id and mr.runat = mse.LAST_RUN_AT " +
      "where inc.id = " +
      incId;

    const result = await db.getDataFromDB(recurrMembersRespQuery);
    if (result != null && result.length > 0) {
      let memberResponseData = result.map((member) => {
        return new Member(member);
      });
      return Promise.resolve(memberResponseData);
    }
    return Promise.resolve(null);
  } catch (err) {
    console.log(err);
  }
};

const updateIncStatus = async (incId, incStatus, userAadObjId) => {
  let isupdated = false;
  try {
    pool = await getActivePoolPromise();
    let incStatusId = 1;
    if (incStatus == "Closed") {
      incStatusId = 2;
    }
    const query = `UPDATE MSTEAMSINCIDENTS SET INC_STATUS_ID = ${incStatusId}, updatedOn = CONVERT(VARCHAR(23), GETDATE(), 121) WHERE ID = ${incId}`;
    const updateResult = await db.updateDataIntoDB(query, userAadObjId);
    isupdated = updateResult != null && updateResult.rowsAffected.length > 0;
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in updateIncStatus incId=" + incId + " incStatus" + incStatus,
    );
  }
  return Promise.resolve(isupdated);
};

const getIncStatus = async (incId, runAt = null) => {
  let incStatusId = -1;
  const hasRunAt =
    runAt != null && runAt !== "" && runAt !== "undefined" && runAt !== "null";

  // Optional runAt: treat old occurrence as Closed (2) via LAST_RUN_AT join
  const sql = hasRunAt
    ? `SELECT TOP 1
         CASE
           WHEN inc.INC_STATUS_ID = 2 THEN 2
           WHEN mse.LAST_RUN_AT IS NULL THEN inc.INC_STATUS_ID
           WHEN CONVERT(DATETIME, mse.LAST_RUN_AT) = CONVERT(DATETIME, '${String(
             runAt,
           ).replace(/'/g, "''")}') THEN inc.INC_STATUS_ID
           ELSE 2
         END AS inc_status_id
       FROM MSTeamsIncidents inc
       LEFT JOIN MSTEAMS_SUB_EVENT mse ON mse.INC_ID = inc.id
       WHERE inc.id = ${incId}`
    : `select inc_status_id from MSTeamsIncidents where id = ${incId}`;

  const result = await db.getDataFromDB(sql);
  if (result != null && result.length > 0) {
    incStatusId = Number(result[0]["inc_status_id"]);
  }
  return Promise.resolve(incStatusId);
};

const saveServiceUrl = async (installationIds, serviceUrl) => {
  let isupdated = false;
  try {
    pool = await getActivePoolPromise();
    const sqlUpdateServiceUrl = `update msteamsinstallationdetails set serviceUrl = '${serviceUrl}' where id in (${installationIds}) and (serviceUrl is null or serviceUrl = '') `;
    console.log(sqlUpdateServiceUrl);
    const updateResult = await db.updateDataIntoDB(sqlUpdateServiceUrl);
    isupdated = updateResult != null && updateResult.rowsAffected.length > 0;
  } catch (err) {
    console.log(err);
  }
  return Promise.resolve(isupdated);
};

const getUserTenantDetailsByTeamId = async (teamId) => {
  let tenantDetails = null;
  try {
    const sql = `select serviceUrl, user_tenant_id from MSTeamsInstallationDetails where team_id = '${teamId}'`;
    const result = await db.getDataFromDB(sql);
    if (result != null && result.length > 0) {
      tenantDetails = result[0];
    }
    return Promise.resolve(tenantDetails);
  } catch (err) {
    console.log(err);
  }
};

const getUserTenantDetailsByUserAadObjectId = async (userAadObjectId) => {
  let tenantDetails = null;
  try {
    let sql =
      `select top 1 user_tenant_id, serviceUrl from msteamsinstallationdetails where team_id  in ` +
      ` (select team_id from MSTeamsTeamsUsers where user_aadobject_id = ${userAadObjectId})`;
    let result = await db.getDataFromDB(sql, userAadObjectId);
    if (result != null && result.length > 0) {
      tenantDetails = result[0];
    } else {
      sql = `select top 1 user_tenant_id, serviceUrl from msteamsinstallationdetails where user_obj_id  = '${userAadObjectId}' `;
      result = await db.getDataFromDB(sql, userAadObjectId);
      if (result != null && result.length > 0) {
        tenantDetails = result[0];
      } else {
        sql = `select top 1 user_tenant_id, serviceUrl from msteamsinstallationdetails where super_users  like '%${userAadObjectId}%' `;
        result = await db.getDataFromDB(sql, userAadObjectId);
        if (result != null && result.length > 0) {
          tenantDetails = result[0];
        }
      }
    }
    return Promise.resolve(tenantDetails);
  } catch (err) {
    console.log(err);
  }
};

const getAllTeamsIdByTenantId = async (tenantId) => {
  let teamsIds = null;
  try {
    const sqlTeamsId = `select id, team_id from MSTeamsInstallationDetails WHERE user_tenant_id = '${tenantId}' and team_id is not null AND team_id <> ''`;
    const result = await db.getDataFromDB(sqlTeamsId);
    if (result != null && result.length > 0) {
      teamsIds = result;
    }
    return Promise.resolve(teamsIds);
  } catch (err) {
    console.log(err);
  }
};

const updateUserInfoFlag = async (installationIds) => {
  try {
    pool = await getActivePoolPromise();
    const sqlUpdateUserInfo = `update MSTeamsInstallationDetails set isUserInfoSaved = 1 where id in (${installationIds})`;
    console.log(sqlUpdateUserInfo);
    await db.updateDataIntoDB(sqlUpdateUserInfo);
  } catch (err) {
    console.log(err);
  }
};

const getTeamMemeberSqlQuery = (
  whereSql,
  userIdAlias = "value",
  userNameAlias = "title",
  superUsersLeftJoinQuery = null,
  incidentId = -1,
  resendSafetyCheck = false,
  CreateIncidentUsersLeftJoinQuery = null,
) => {
  return (
    ` SELECT distinct u.[USER_ID] [${userIdAlias}] , u.[USER_NAME] [${userNameAlias}], u.user_aadobject_id userAadObjId, ` +
    (superUsersLeftJoinQuery != null
      ? " CASE when tblAadObjId.useAadObjId is not null then 1 else 0 end isSuperUser "
      : " 0 isSuperUser ") +
    ` ,` +
    (CreateIncidentUsersLeftJoinQuery != null
      ? " CASE when tblAadObjId1.useAadObjId is not null then 1 else 0 end iscreateIncidentUser "
      : " 0 iscreateIncidentUser ") +
    `, u.conversationId,
    u.DYNAMIC_LOCATION,
    u.LANGUAGE_ID,
  case when inst.user_id is null then 0 else 1 end isAdmin , city, country, state, department,u.email,u.hasLicense
  FROM MSTEAMSTEAMSUSERS u
  left join MSTeamsInstallationDetails inst on u.user_id = inst.user_id and u.team_id = inst.team_id and inst.uninstallation_date is null ` +
    (superUsersLeftJoinQuery != null ? superUsersLeftJoinQuery : "") +
    (CreateIncidentUsersLeftJoinQuery != null
      ? CreateIncidentUsersLeftJoinQuery
      : "") +
    ` WHERE ${whereSql} and u.hasLicense = 1 
    ${
      resendSafetyCheck == "true"
        ? `and u.user_id in (select user_id from MSTeamsMemberResponses where inc_id=${incidentId} and response = 0)`
        : ""
    }  
    ORDER BY u.[USER_NAME]; `
  );
};

const getAllTeamMembersQuery = (
  teamId,
  userAadObjId,
  userIdAlias = "value",
  userNameAlias = "title",
  superUsersLeftJoinQuery = null,
  incidentId = -1,
  resendSafetyCheck = false,
  CreateIncidentUsersLeftJoinQuery = null,
) => {
  let whereSql = "";
  if (teamId != null) {
    whereSql = ` u.TEAM_ID = '${teamId}'`;
  } else if (userAadObjId != null) {
    whereSql = ` u.TEAM_ID in (SELECT top 1 team_id FROM MSTEAMSTEAMSUSERS WHERE USER_AADOBJECT_ID = '${userAadObjId}' order by id desc)`;
  }

  return getTeamMemeberSqlQuery(
    whereSql,
    userIdAlias,
    userNameAlias,
    superUsersLeftJoinQuery,
    incidentId,
    resendSafetyCheck,
    CreateIncidentUsersLeftJoinQuery,
  );
};

const getAllTeamMembersByTeamId = async (
  teamId,
  userIdAlias = "value",
  userNameAlias = "title",
  userAadObjId,
  superUsersLeftJoinQuery = null,
  CreateIncidentUsersLeftJoinQuery = null,
) => {
  try {
    const sqlTeamMembers = getAllTeamMembersQuery(
      teamId,
      null,
      userIdAlias,
      userNameAlias,
      superUsersLeftJoinQuery,
      -1,
      false,
      CreateIncidentUsersLeftJoinQuery,
    );
    const result = await db.getDataFromDB(sqlTeamMembers, userAadObjId);
    return Promise.resolve(result);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getAllTeamMembersByTeamId superUsersLeftJoinQuery=" +
        superUsersLeftJoinQuery,
    );
  }
};

const getIncResponseMembers = async (incId, teamId, userAadObjId) => {
  let result = null;
  try {
    const sqlWhere = ` u.team_id = '${teamId}' and u.user_id in (select user_id from MSTeamsIncResponseSelectedUsers where inc_id = ${incId})`;
    const sqlTeamMembers = getTeamMemeberSqlQuery(sqlWhere);
    result = await db.getDataFromDB(sqlTeamMembers, userAadObjId);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getIncResponseMembers incId=" + incId,
    );
  }
  return Promise.resolve(result);
};

const getIncSelectedMembers = async (selectedUsers, teamId, userAadObjId) => {
  let result = null;
  let sqlSelectedUser = "";
  try {
    if (selectedUsers && selectedUsers.length > 0) {
      selectedUsers = "'" + selectedUsers.split(",").join("','") + "'";
      sqlSelectedUser = ` and u.user_id in (${selectedUsers}) `;
    }
    const sqlWhere = ` u.team_id = '${teamId}' ` + sqlSelectedUser;
    const sqlTeamMembers = getTeamMemeberSqlQuery(sqlWhere);
    result = await db.getDataFromDB(sqlTeamMembers, userAadObjId);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getIncSelectedMembers selectedUsers=" + selectedUsers,
    );
  }
  return Promise.resolve(result);
};

const getAllTeamMembersByUserAadObjId = async (userAadObjId) => {
  try {
    const sqlTeamMembers = getAllTeamMembersQuery(null, userAadObjId);
    const result = await db.getDataFromDB(sqlTeamMembers, userAadObjId);
    return Promise.resolve(result);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getAllTeamMembersByUserAadObjId",
    );
  }
};

const getTeamIdByUserAadObjId = async (userAadObjId) => {
  let teamId = null;
  try {
    const teamIdSql = `SELECT top 1 team_id FROM MSTEAMSTEAMSUSERS WHERE USER_AADOBJECT_ID = '${userAadObjId}' order by id desc`;
    const result = await db.getDataFromDB(teamIdSql, userAadObjId);
    if (result != null && result.length > 0) {
      teamId = result[0]["team_id"];
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getTeamIdByUserAadObjId",
    );
  }
  return Promise.resolve(teamId);
};

const getUserInfo = async (teamId, useraadObjId) => {
  let result = null;
  try {
    const sqlUserInfo = `SELECT TOP 1 
    tu.*, 
    inst.SHOW_SOS_BUTTON as ALLOW_USERS_TO_SEND_SOS_REQUEST,
    inst.user_name AS adminName,  
    inst.team_name AS teamName,
    s.SETTING_NAME,
    s.SETTING_VALUE,
    s.DATETIME
FROM MSTeamsTeamsUsers tu
LEFT JOIN msteamsinstallationdetails inst 
    ON inst.team_id = tu.team_id

OUTER APPLY (
    SELECT TOP 1 *
    FROM [SETTINGS] s
    WHERE 
       s.USR_AAD_OBJ_ID = tu.user_aadobject_id
    ORDER BY s.DATETIME DESC
) s

where tu.team_id = '${teamId}' and tu.user_aadobject_id = '${useraadObjId}'`;
    result = await db.getDataFromDB(sqlUserInfo, useraadObjId);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      useraadObjId,
      "error in getUserInfo",
    );
  }
  return Promise.resolve(result);
};

const getUserInfoByTeamId = async (teamId) => {
  let result = null;
  try {
    const sqlUserInfo = `select * from MSTeamsTeamsUsers tu where tu.team_id = '${teamId}'`;
    result = await db.getDataFromDB(sqlUserInfo);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      useraadObjId,
      "error in getUserInfo",
    );
  }
  return Promise.resolve(result);
};

const getUserInfoByUserAadObjId = async (useraadObjId) => {
  let result = null;
  try {
    const sqlUserInfo = `select * from MSTeamsTeamsUsers where user_aadobject_id = '${useraadObjId}'`;
    result = await db.getDataFromDB(sqlUserInfo, useraadObjId);
  } catch (err) {
    console.log(err);
  }
  return Promise.resolve(result);
};

const getUserTeamInfo = async (userAadObjId) => {
  let result = null;
  try {
    const sqlTeamInfo = `SELECT  
          user_id AS userid,
          t.team_id AS teamId,
          team_name AS teamName,
          SOS_NOTIFICATION,
          EMERGENCY_CONTACTS,
          FOLLOW_UP_INCIDENT_NOTIFICATION,
          SEND_INCIDENT_MESSAGES_VIA,
          channelId,
          ISNULL(team_name, '') + ' - ' + ISNULL(channelName, '') AS channelName,
          user_tenant_id AS tenant_id,
          FILTER_ENABLED,
		  SEND_WHATSAPP,
		  send_sms,
		 IS_APP_PERMISSION_GRANTED,
     created_date,
     SHOW_SOS_BUTTON as ALLOW_USERS_TO_SEND_SOS_REQUEST,
     IsReminderEnabledBeforeAcknowledgement as ENABLE_SOS_FOLLOW_UPS,
     IsReminderEnabledAfterAcknowledgement as ENABLE_SOS_FOLLOW_UPS_SECTION2,
     MaxReminderCountBeforeAcknowledgement as SOS_FOLLOW_UP_COUNT,
     ReminderIntervalMinutesBeforeAcknowledgement as SOS_FOLLOW_UP_INTERVAL,
     NotifyInitiatorIfNoResponseBeforeAcknowledgement as NOTIFY_INITIATOR_IF_NO_RESPONSE,
     MaxReminderCountAfterAcknowledgement as SOS_FOLLOW_UP_COUNT_SECTION2,
     ReminderIntervalMinutesAfterAcknowledgement as SOS_FOLLOW_UP_INTERVAL_SECTION2,
     NotifyInitiatorAndResponderIfNoResponseAfterAcknowledgement as NOTIFY_ALL_RESPONDERS_IF_NO_RESPONSE,
INTEGRATION_CONFIGURE,
      serviceUrl,
      AVAILABLE_FOR,
      SMS_INFO_DISPLAY,
      SEND_EMAIL,
      LANGUAGE,
     PHONE_FIELD,
          s.UserLimit,
          s.SubscriptionType,
          
		  st.SETTING_VALUE AS DisableAIGenerateMessage
        INTO #CTE
        FROM MSTeamsInstallationDetails t
        LEFT JOIN MSTeamsSubscriptionDetails s ON t.SubscriptionDetailsId = s.ID 
        LEFT JOIN SETTINGS st 
    ON st.TEAM_ID = t.team_id 
    AND st.SETTING_NAME = 'DisableAIGenerateMessage'
        WHERE (user_obj_id = '${userAadObjId}' 
                  OR super_users like '%${userAadObjId}%' or WHO_CAN_CREATE_INCIDENT like '%${userAadObjId}%') 
          AND uninstallation_date IS NULL 
          AND t.team_id IS NOT NULL 
          AND t.team_id <> '';

         SELECT *
FROM (
    SELECT *,
           ROW_NUMBER() OVER (PARTITION BY teamId ORDER BY teamName) AS rn
    FROM #CTE
) x
WHERE rn = 1
ORDER BY teamName;

        SELECT * FROM MSTeamsSOSResponder WHERE team_id IN (SELECT teamId FROM #CTE);

        DROP TABLE #CTE;`;
    result = await db.getDataFromDB(sqlTeamInfo, userAadObjId, false);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getUserTeamInfo",
    );
  }
  return Promise.resolve(result);
};
const getUserTeamInfoData = async (userAadObjId) => {
  let result = null;
  try {
    const sqlTeamInfo = `SELECT  
          user_id AS userid,
          t.team_id AS teamId,
          team_name AS teamName,
          channelId,
          ISNULL(team_name, '') + ' - ' + ISNULL(channelName, '') AS channelName,
          user_tenant_id AS tenant_id,
          FILTER_ENABLED,
		  SEND_WHATSAPP,
		  send_sms,
      SEND_EMAIL,
      LANGUAGE,
      created_date,
		 IS_APP_PERMISSION_GRANTED,
     SHOW_SOS_BUTTON as ALLOW_USERS_TO_SEND_SOS_REQUEST,
     IsReminderEnabledBeforeAcknowledgement as ENABLE_SOS_FOLLOW_UPS,
     IsReminderEnabledAfterAcknowledgement as ENABLE_SOS_FOLLOW_UPS_SECTION2,
     MaxReminderCountBeforeAcknowledgement as SOS_FOLLOW_UP_COUNT,
     ReminderIntervalMinutesBeforeAcknowledgement as SOS_FOLLOW_UP_INTERVAL,
     NotifyInitiatorIfNoResponseBeforeAcknowledgement as NOTIFY_INITIATOR_IF_NO_RESPONSE,
     MaxReminderCountAfterAcknowledgement as SOS_FOLLOW_UP_COUNT_SECTION2,
     ReminderIntervalMinutesAfterAcknowledgement as SOS_FOLLOW_UP_INTERVAL_SECTION2,
     NotifyInitiatorAndResponderIfNoResponseAfterAcknowledgement as NOTIFY_ALL_RESPONDERS_IF_NO_RESPONSE,
     INTEGRATION_CONFIGURE,
          s.UserLimit,
          s.SubscriptionType,
    st.SETTING_VALUE AS DisableAIGenerateMessage
        INTO #CTE
        FROM MSTeamsInstallationDetails t
        LEFT JOIN MSTeamsSubscriptionDetails s ON t.SubscriptionDetailsId = s.ID 
        LEFT JOIN SETTINGS st 
    ON st.TEAM_ID = t.team_id 
    AND st.SETTING_NAME = 'DisableAIGenerateMessage'

        WHERE (user_obj_id = '${userAadObjId}' 
                  OR super_users like '%${userAadObjId}%' or WHO_CAN_CREATE_INCIDENT like '%${userAadObjId}%' ) 
          AND uninstallation_date IS NULL 
          AND t.team_id IS NOT NULL 
          AND t.team_id <> ''
		  AND IS_APP_PERMISSION_GRANTED IS NOT NULL;

        SELECT * FROM #CTE ORDER BY teamName;

        SELECT * FROM MSTeamsSOSResponder WHERE team_id IN (SELECT teamId FROM #CTE);

        DROP TABLE #CTE;`;
    result = await db.getDataFromDB(sqlTeamInfo, userAadObjId, false);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getUserTeamInfoData",
    );
  }
  return Promise.resolve(result);
};
const getFilterData = async (teamId, source) => {
  let result = null;
  let sqlTeamInfo = "";
  try {
    if (source === "manual") {
      sqlTeamInfo = `SELECT DISTINCT 
    MTU.CITY as city,
    MTU.COUNTRY as country
FROM MSTeamsTeamsUsers MTU
WHERE MTU.TEAM_ID = '${teamId}'
    AND (
        (MTU.COUNTRY IS NOT NULL AND MTU.COUNTRY <> '')
        OR
        (MTU.CITY IS NOT NULL AND MTU.CITY <> '')
    )

UNION

SELECT DISTINCT 
    LC.CITY as city,
    LC.COUNTRY as country
FROM LOCATION_CONFIGURATION LC
INNER JOIN MSTeamsInstallationDetails ID
    ON LC.TENENT_ID = ID.user_tenant_id
WHERE ID.TEAM_ID = '${teamId}'
    AND (
        (LC.COUNTRY IS NOT NULL AND LC.COUNTRY <> '')
        OR
        (LC.CITY IS NOT NULL AND LC.CITY <> '')
    )

ORDER BY COUNTRY, CITY;
      select distinct department, city, country from MSTeamsTeamsUsers where team_id = '${teamId}' and department is not null and department != '' order by department`;
      //result = await db.getDataFromDB(sqlTeamInfo, "", false);
    } else {
      sqlTeamInfo = `select distinct city, country from MSTeamsTeamsUsers where team_id = '${teamId}' and ((country is not null and country != '') or (city is not null and city != '')) order by country, city;
          select distinct department, city, country from MSTeamsTeamsUsers where team_id = '${teamId}' and department is not null and department != '' order by department`;
      //result = await db.getDataFromDB(sqlTeamInfo, "", false);
    }

    result = await db.getDataFromDB(sqlTeamInfo, "", false);
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, "", "", userAadObjId, "error in getFilterData");
  }
  return Promise.resolve(result);
};

const normalizeManualLocations = (locations) => {
  if (!Array.isArray(locations)) {
    return [];
  }

  return locations
    .map((row) => ({
      id: Number(row?.id ?? row?.ID) > 0 ? Number(row?.id ?? row?.ID) : null,
      country: String(
        row?.country ?? row?.COUNTRY ?? row?.Country ?? "",
      ).trim(),
      city: String(row?.city ?? row?.CITY ?? row?.City ?? "").trim(),
      state: String(row?.state ?? row?.STATE ?? row?.State ?? "").trim(),
      department: String(
        row?.department ?? row?.DEPARTMENT ?? row?.Department ?? "",
      ).trim(),
    }))
    .filter((row) => row.country && row.city);
};

const getManualLocations = async (tenantId) => {
  const pool = await getActivePoolPromise();
  const request = pool.request();
  request.input("tenantId", sql.NVarChar(sql.MAX), String(tenantId).trim());

  const query = `
    SELECT
      ID AS id,
      TENENT_ID AS tenantId,
      COUNTRY AS country,
      CITY AS city,
      STATE AS state,
      DEPARTMENT AS department,
      CREATED_DATE AS createdDate,
      LastUpdatedDateTime AS lastUpdatedDateTime,
      LAST_UPDATED_BY AS lastUpdatedBy
    FROM LOCATION_CONFIGURATION
    WHERE TENENT_ID = @tenantId
      AND (ISOffice365Location IS NULL OR ISOffice365Location = 0)
    ORDER BY COUNTRY, CITY
  `;

  const result = await request.query(query);
  return result.recordset || [];
};

const saveManualLocations = async (body) => {
  const tenantId = String(body?.tenantId || "").trim();
  const userAadObjId = body?.userAadObjId
    ? String(body.userAadObjId).trim()
    : null;

  if (!tenantId) {
    return {
      success: false,
      statusCode: 400,
      error: "tenantId is required",
    };
  }

  if (!Array.isArray(body?.locations)) {
    return {
      success: false,
      statusCode: 400,
      error: "locations must be an array",
    };
  }

  const locations = normalizeManualLocations(body.locations);
  const pool = await getActivePoolPromise();
  const transaction = new sql.Transaction(pool);
  let transactionStarted = false;
  let insertedCount = 0;
  let updatedCount = 0;

  try {
    await transaction.begin();
    transactionStarted = true;

    for (const location of locations) {
      const saveRequest = new sql.Request(transaction);
      saveRequest.input("tenantId", sql.NVarChar(sql.MAX), tenantId);
      saveRequest.input("country", sql.NVarChar(sql.MAX), location.country);
      saveRequest.input("city", sql.NVarChar(sql.MAX), location.city);
      saveRequest.input("state", sql.NVarChar(sql.MAX), location.state || null);
      saveRequest.input(
        "department",
        sql.NVarChar(sql.MAX),
        location.department || null,
      );
      saveRequest.input("userAadObjId", sql.NVarChar(sql.MAX), userAadObjId);

      if (location.id) {
        saveRequest.input("id", sql.Int, location.id);
        const updateResult = await saveRequest.query(`
          UPDATE LOCATION_CONFIGURATION
          SET COUNTRY = @country,
              CITY = @city,
              STATE = @state,
              DEPARTMENT = @department,
              LastUpdatedDateTime = GETDATE(),
              LAST_UPDATED_BY = @userAadObjId,
              ISOffice365Location = 0
          WHERE ID = @id
            AND TENENT_ID = @tenantId
        `);

        if ((updateResult.rowsAffected?.[0] || 0) > 0) {
          updatedCount += 1;
          continue;
        }
      }

      const insertRequest = new sql.Request(transaction);
      insertRequest.input("tenantId", sql.NVarChar(sql.MAX), tenantId);
      insertRequest.input("country", sql.NVarChar(sql.MAX), location.country);
      insertRequest.input("city", sql.NVarChar(sql.MAX), location.city);
      insertRequest.input(
        "state",
        sql.NVarChar(sql.MAX),
        location.state || null,
      );
      insertRequest.input(
        "department",
        sql.NVarChar(sql.MAX),
        location.department || null,
      );
      insertRequest.input("userAadObjId", sql.NVarChar(sql.MAX), userAadObjId);

      await insertRequest.query(`
        INSERT INTO LOCATION_CONFIGURATION
          (TENENT_ID, COUNTRY, CITY, STATE, DEPARTMENT, CREATED_BY, LastUpdatedDateTime, ISOffice365Location)
        VALUES
          (@tenantId, @country, @city, @state, @department, @userAadObjId, GETDATE(), 0)
      `);
      insertedCount += 1;
    }

    await transaction.commit();
    return {
      success: true,
      count: locations.length,
      insertedCount,
      updatedCount,
    };
  } catch (err) {
    if (transactionStarted) {
      await transaction.rollback();
    }
    throw err;
  }
};

const deleteManualLocation = async (id) => {
  const locationId = Number(id);

  if (!Number.isInteger(locationId) || locationId <= 0) {
    return {
      success: false,
      statusCode: 400,
      error: "id is required",
    };
  }

  const pool = await getActivePoolPromise();
  const request = pool.request();
  request.input("id", sql.Int, locationId);

  const result = await request.query(`
    DELETE FROM LOCATION_CONFIGURATION
    WHERE ID = @id
  `);

  const rowsAffected = result.rowsAffected?.[0] || 0;
  if (rowsAffected > 0) {
    return { success: true };
  }

  return {
    success: false,
    statusCode: 404,
    error: "Manual location not found",
  };
};

const normalizeLocationKeyPart = (value) => String(value ?? "").trim();

const buildOffice365LocationKey = (country, city, state) =>
  `${normalizeLocationKeyPart(country)}|${normalizeLocationKeyPart(city)}|${normalizeLocationKeyPart(state)}`;

// Bulk-update city/country/state/department on MSTeamsTeamsUsers.
// Writes Graph location/department values for many users in one set-based
// statement per 500 users, touching only rows whose values actually changed
// (binary compare, so case-only changes are still written). Retries transient
// errors and deadlocks via executeWithRetry. Returns { updatedCount } = rows
// that really changed.
const bulkUpdateMSTeamsTeamsUserProfiles = async (users, tenantId = null) => {
  if (!Array.isArray(users) || users.length === 0) {
    return { updatedCount: 0 };
  }

  // one entry per user, stable order
  const byId = new Map();
  for (const user of users) {
    if (user?.id) byId.set(String(user.id), user);
  }
  const rows = [...byId.values()]
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((user) => ({
      id: String(user.id),
      city: user.city || "",
      country: user.country || "",
      state: user.state || "",
      department: user.department || "",
    }));

  const tid = tenantId ? String(tenantId).trim() : "";
  const tenantFilter = tid ? "AND u.tenantid = @tenantId" : "";
  const batchSize = 500;
  let updatedCount = 0;

  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const inputs = {
      json: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(batch) },
    };
    if (tid) inputs.tenantId = { type: sql.NVarChar(100), value: tid };

    const result = await db.executeWithRetry(
      `UPDATE u
       SET u.city = j.city,
           u.country = j.country,
           u.state = j.state,
           u.department = j.department,
           u.LAST_UPDATED_BY = 'SYSTEM'
       FROM MSTeamsTeamsUsers u
       INNER JOIN OPENJSON(@json) WITH (
         id varchar(256) '$.id',
         city nvarchar(400) '$.city',
         country nvarchar(400) '$.country',
         state nvarchar(400) '$.state',
         department nvarchar(400) '$.department'
       ) j ON u.user_aadobject_id = j.id
       WHERE 1 = 1
         ${tenantFilter}
         AND (ISNULL(u.city, N'') <> j.city COLLATE Latin1_General_BIN2
           OR ISNULL(u.country, N'') <> j.country COLLATE Latin1_General_BIN2
           OR ISNULL(u.state, N'') <> j.state COLLATE Latin1_General_BIN2
           OR ISNULL(u.department, N'') <> j.department COLLATE Latin1_General_BIN2);

       SELECT @@ROWCOUNT AS updatedCount;`,
      inputs,
      { label: "bulkUpdateMSTeamsTeamsUserProfiles" },
    );
    updatedCount += Number(result.recordset?.[0]?.updatedCount || 0);
  }

  return { updatedCount };
};

/**
 * Reconcile LOCATION_CONFIGURATION rows for a tenant from MSTeamsTeamsUsers
 * (ISOffice365Location = 1 only). Unique key: TENENT_ID + COUNTRY + CITY + STATE.
 */
const syncOffice365Locations = async (tenantId) => {
  const tid = String(tenantId || "").trim();
  if (!tid) {
    return { success: false, error: "tenantId is required" };
  }

  const pool = await getActivePoolPromise();
  const request = pool.request();
  request.input("tenantId", sql.NVarChar(sql.MAX), tid);

  try {
    await request.query(`
      ;WITH RankedDuplicates AS (
        SELECT
          ID,
          ROW_NUMBER() OVER (
            PARTITION BY
              TENENT_ID,
              LTRIM(RTRIM(ISNULL(COUNTRY, ''))),
              LTRIM(RTRIM(ISNULL(CITY, ''))),
              LTRIM(RTRIM(ISNULL(STATE, '')))
            ORDER BY ID
          ) AS rowNum
        FROM LOCATION_CONFIGURATION
        WHERE TENENT_ID = @tenantId
          AND ISOffice365Location = 1
      )
      DELETE lc
      FROM LOCATION_CONFIGURATION lc
      INNER JOIN RankedDuplicates rd ON lc.ID = rd.ID
      WHERE rd.rowNum > 1;
    `);

    const mergeResult = await pool
      .request()
      .input("tenantId", sql.NVarChar(sql.MAX), tid).query(`
        ;WITH DistinctLocations AS (
          SELECT DISTINCT
            LTRIM(RTRIM(ISNULL(tu.country, ''))) AS country,
            LTRIM(RTRIM(ISNULL(tu.city, ''))) AS city,
            LTRIM(RTRIM(ISNULL(tu.state, ''))) AS state
          FROM MSTeamsTeamsUsers tu
          INNER JOIN MSTeamsInstallationDetails id ON tu.team_id = id.team_id
          WHERE id.user_tenant_id = @tenantId
            AND (
              LTRIM(RTRIM(ISNULL(tu.country, ''))) <> ''
              OR LTRIM(RTRIM(ISNULL(tu.city, ''))) <> ''
              OR LTRIM(RTRIM(ISNULL(tu.state, ''))) <> ''
            )
        )
        MERGE LOCATION_CONFIGURATION AS target
        USING DistinctLocations AS source
        ON target.TENENT_ID = @tenantId
          AND target.ISOffice365Location = 1
          AND LTRIM(RTRIM(ISNULL(target.COUNTRY, ''))) = source.country
          AND LTRIM(RTRIM(ISNULL(target.CITY, ''))) = source.city
          AND LTRIM(RTRIM(ISNULL(target.STATE, ''))) = source.state
        WHEN MATCHED THEN
          UPDATE SET
            COUNTRY = source.country,
            CITY = source.city,
            STATE = source.state,
            LastUpdatedDateTime = GETDATE(),
            LAST_UPDATED_BY = 'SYSTEM'
        WHEN NOT MATCHED BY TARGET THEN
          INSERT (
            TENENT_ID,
            COUNTRY,
            CITY,
            STATE,
            DEPARTMENT,
            CREATED_BY,
            LAST_UPDATED_BY,
            LastUpdatedDateTime,
            ISOffice365Location
          )
          VALUES (
            @tenantId,
            source.country,
            source.city,
            source.state,
            NULL,
            'SYSTEM',
            'SYSTEM',
            GETDATE(),
            1
          )
        WHEN NOT MATCHED BY SOURCE
          AND target.TENENT_ID = @tenantId
          AND target.ISOffice365Location = 1 THEN
          DELETE;
      `);

    return {
      success: true,
      insertedCount: mergeResult.rowsAffected?.[0] || 0,
      updatedCount: mergeResult.rowsAffected?.[1] || 0,
      deletedCount: mergeResult.rowsAffected?.[2] || 0,
    };
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      "",
      `error in syncOffice365Locations for tenant ${tid}`,
    );
    throw err;
  }
};

const getSuperUsersByTeamId = async (teamId) => {
  let result = null;
  try {
    const sqlSuperUsers = `select top 1 super_users from MSTeamsInstallationDetails where team_id = '${teamId}' and super_users <> '' and super_users is not null`;
    result = await db.getDataFromDB(sqlSuperUsers);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      null,
      "error in getSuperUsersByTeamId",
    );
  }
  return Promise.resolve(result);
};
const getCreateIncidentUsersByTeamId = async (teamId) => {
  let result = null;
  try {
    const sqlSuperUsers = `select top 1 WHO_CAN_CREATE_INCIDENT from MSTeamsInstallationDetails where team_id = '${teamId}' and WHO_CAN_CREATE_INCIDENT <> '' and WHO_CAN_CREATE_INCIDENT is not null`;
    result = await db.getDataFromDB(sqlSuperUsers);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      null,
      "error in getCreateIncidentUsersByTeamId",
    );
  }
  return Promise.resolve(result);
};
const getenablecheck = async (teamId) => {
  let result = null;
  try {
    const getenablequery = `select EnableSafetycheckForVisitors,SafetycheckForVisitorsQuestion1,SafetycheckForVisitorsQuestion2,SafetycheckForVisitorsQuestion3 from MSTeamsInstallationDetails where team_id='${teamId}' `;
    result = await db.getDataFromDB(getenablequery);
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in getenablecheck");
  }
  return Promise.resolve(result);
};
const getSendSMS = async (teamId) => {
  let result = null;
  try {
    const qry = `select IS_APP_PERMISSION_GRANTED, send_sms, send_whatsapp, PHONE_FIELD, FILTER_ENABLED as filterEnabled from MSTeamsInstallationDetails where team_id='${teamId}' `;
    result = await db.getDataFromDB(qry);
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in getSendSMS");
  }
  return Promise.resolve(result);
};
const getEmergencyContactsList = async (teamId) => {
  let result = null;
  try {
    const qry = `select EMERGENCY_CONTACTS from MSTeamsInstallationDetails where team_id='${teamId}' `;
    result = await db.getDataFromDB(qry);
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in getEmergencyContacts");
  }
  return Promise.resolve(result);
};
const getEmergencyContacts = async (aadObjuserId, TeamID) => {
  console.log("Getting emergency contacts");
  try {
    const emergencyContactsData = [];

    let userSql;
    if (TeamID != "null") {
      userSql = `select * from MSTeamsInstallationDetails where team_id='${TeamID}'`;
    } else {
      userSql = `select user_obj_id, EMERGENCY_CONTACTS, team_id, team_name from msteamsinstallationdetails where team_id in
      (select team_id from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}') and uninstallation_date is null order by team_name`;
    }

    const userResult = await db.getDataFromDB(userSql, aadObjuserId);
    const teamsIds = [];
    if (userResult != null && userResult.length > 0) {
      userResult.map((usr) => {
        const emergencyContactsArr = [];
        const userTeamId = usr.team_id;
        if (usr.user_obj_id != null) {
          if (
            usr.EMERGENCY_CONTACTS != null &&
            usr.EMERGENCY_CONTACTS.trim() != ""
          ) {
            let emergencyContacts = usr.EMERGENCY_CONTACTS.split(",");
            if (emergencyContacts.length > 0) {
              emergencyContacts.map((contact) => {
                emergencyContactsArr.push(contact);
              });
            }
          }

          if (
            (aadObjuserId !== usr.user_obj_id ||
              (usr.EMERGENCY_CONTACTS != null &&
                usr.EMERGENCY_CONTACTS.trim() != "")) &&
            !teamsIds.includes(userTeamId)
          ) {
            teamsIds.push({ userTeamId, emergencyContactsArr });
          }
        }
      });
    }

    let allTeamsEmergencyContactsData = [];

    if (teamsIds && teamsIds.length > 0) {
      await Promise.all(
        teamsIds.map(async (teamObj) => {
          try {
            const teamId = teamObj.userTeamId;
            const emergencyContactsArr = teamObj.emergencyContactsArr;

            let selectQuery = "";
            if (emergencyContactsArr.length > 0) {
              selectQuery = `SELECT distinct A.user_id, B.serviceUrl, B.user_tenant_id, A.user_name, B.team_id, B.team_name
                            FROM MSTEAMSTEAMSUSERS A 
                            LEFT JOIN MSTEAMSINSTALLATIONDETAILS B ON A.TEAM_ID = B.TEAM_ID
                            WHERE A.team_id in ('${teamId}') AND A.USER_AADOBJECT_ID <> '${aadObjuserId}' AND A.USER_AADOBJECT_ID IN ('${emergencyContactsArr.join(
                              "','",
                            )}') and b.serviceUrl is not null and b.user_tenant_id is not null and b.uninstallation_date is null;`;

              const result = await db.getDataFromDB(selectQuery, aadObjuserId);
              if (result && result.length > 0) {
                allTeamsEmergencyContactsData =
                  allTeamsEmergencyContactsData.concat(result);
              }
            }
          } catch (err) {
            console.log(err);
          }
        }),
      );
      const usersQuery = ` select * from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}'; `;
      const userResult = await db.getDataFromDB(usersQuery, aadObjuserId);

      emergencyContactsData.push(allTeamsEmergencyContactsData);
      emergencyContactsData.push(userResult);
    }

    return Promise.resolve(emergencyContactsData);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      TeamID,
      "",
      aadObjuserId,
      "error in getEmergencyContacts",
    );
  }
};

/**
 * SOS responder rules for ONE team (unchanged behaviour, shared by user SOS and alarm SOS):
 *   1. responder row matching city + country
 *   2. row matching city
 *   3. row matching country with an empty city
 *   4. the team's All/All row (only when the team has responder rows)
 *   5. when the team has NO responder rows: EMERGENCY_CONTACTS, else super_users
 *   6. still nobody: the installer (user_obj_id)
 * @param usr                   MSTeamsInstallationDetails row (user_obj_id, super_users, EMERGENCY_CONTACTS)
 * @param respDetailsForCurTeam MSTeamsSOSResponder rows of this team
 * @returns array of AAD object ids
 */
const pickSosContactIds = (usr, respDetailsForCurTeam, usercity, usercountry) => {
  let contactsArr = [];
  let fieldToUse = null;
  let responders = null;
  if (respDetailsForCurTeam && respDetailsForCurTeam.length > 0) {
    let respDetails = respDetailsForCurTeam.filter((r) => {
      return usercity == r.CITY && usercountry == r.COUNTRY;
    });
    if (respDetails && respDetails.length > 0) {
      responders = respDetails[0].RESPONDER ? respDetails[0].RESPONDER : null;
    } else {
      let respDetails = respDetailsForCurTeam.filter((r) => {
        return usercity == r.CITY;
      });
      if (respDetails && respDetails.length > 0) {
        responders = respDetails[0].RESPONDER ? respDetails[0].RESPONDER : null;
      } else {
        respDetails = respDetailsForCurTeam.filter((r) => {
          return usercountry == r.COUNTRY && (r.CITY == "" || r.CITY == null);
        });
        if (respDetails && respDetails.length > 0) {
          responders = respDetails[0].RESPONDER ? respDetails[0].RESPONDER : null;
        }
      }
    }
  }
  if (responders && responders.trim() !== "") {
    let responderArr = JSON.parse(responders);
    fieldToUse = responderArr.map((r) => r).join(",");
  } else if (respDetailsForCurTeam && respDetailsForCurTeam.length > 0) {
    let allRespDetails = respDetailsForCurTeam.filter((r) => r.CITY === "All" && r.COUNTRY === "All");
    if (allRespDetails && allRespDetails.length > 0) {
      responders = allRespDetails[0].RESPONDER ? allRespDetails[0].RESPONDER : null;
    }
    if (responders && responders.trim() !== "") {
      let responderArr = JSON.parse(responders);
      fieldToUse = responderArr.map((r) => r).join(",");
    }
  } else if (usr.EMERGENCY_CONTACTS && usr.EMERGENCY_CONTACTS.trim() !== "") {
    fieldToUse = usr.EMERGENCY_CONTACTS;
  } else if (usr.super_users && usr.super_users.trim() !== "") {
    fieldToUse = usr.super_users;
  }

  if (fieldToUse) {
    let contacts = fieldToUse.split(",");
    contactsArr = contacts.filter((c) => c && c.trim() !== "");
  }

  // Always include user_obj_id if present
  if (contactsArr.length == 0 && usr.user_obj_id && !contactsArr.includes(usr.user_obj_id)) {
    contactsArr.push(usr.user_obj_id);
  }
  return contactsArr;
};

/**
 * Responders for an SOS raised by an Alarms & Sensors device group: the same rules as a
 * user SOS, applied to EVERY team of the tenant with the group's country/city, de-duplicated.
 * Returns admin rows shaped like getAdminsOrEmergencyContacts()[0].
 */
const getSystemSosAdmins = async (tenantId, country, city) => {
  const tenantInput = { tenantId: { type: sql.VarChar(255), value: tenantId } };
  const teams = (
    await db.executeWithRetry(
      `SELECT team_id, user_obj_id, super_users, EMERGENCY_CONTACTS
       FROM MSTeamsInstallationDetails
       WHERE user_tenant_id = @tenantId AND uninstallation_date IS NULL AND ISNULL(isDeleted, 0) = 0`,
      tenantInput,
      { label: "getSystemSosAdmins.teams" },
    )
  ).recordset;
  if (!teams.length) return [];
  const responderRows = (
    await db.executeWithRetry(
      `SELECT r.* FROM MSTeamsSOSResponder r
       WHERE r.TEAM_ID IN (SELECT team_id FROM MSTeamsInstallationDetails
                           WHERE user_tenant_id = @tenantId AND uninstallation_date IS NULL)`,
      tenantInput,
      { label: "getSystemSosAdmins.responders" },
    )
  ).recordset;

  const byTeam = [];
  teams.forEach((usr) => {
    const rows = responderRows.filter((r) => r.TEAM_ID === usr.team_id);
    const ids = pickSosContactIds(usr, rows, city || "All", country || "All");
    if (ids.length) byTeam.push({ teamId: usr.team_id, ids });
  });

  const seen = new Set();
  const admins = [];
  for (const t of byTeam) {
    const inputs = { teamId: { type: sql.VarChar(255), value: t.teamId } };
    const idParams = t.ids.map((id, i) => {
      inputs[`id${i}`] = { type: sql.VarChar(255), value: String(id).trim() };
      return `@id${i}`;
    });
    const rows = (
      await db.executeWithRetry(
        `SELECT distinct A.user_id,A.email,A.user_aadobject_id,A.conversationId,A.LANGUAGE_ID, B.serviceUrl,B.SOS_NOTIFICATION,B.INTEGRATION_CONFIGURE,B.SHOW_SOS_BUTTON as ALLOW_USERS_TO_SEND_SOS_REQUEST,B.created_date,B.FOLLOW_UP_INCIDENT_NOTIFICATION,B.SEND_INCIDENT_MESSAGES_VIA,B.PHONE_FIELD, B.user_tenant_id, A.user_name, B.team_id, B.team_name,B.IS_APP_PERMISSION_GRANTED,B.SEND_EMAIL
         FROM MSTEAMSTEAMSUSERS A
         LEFT JOIN MSTEAMSINSTALLATIONDETAILS B ON A.TEAM_ID = B.TEAM_ID
         WHERE A.team_id = @teamId AND A.USER_AADOBJECT_ID IN (${idParams.join(",")})
           AND B.serviceUrl IS NOT NULL AND B.user_tenant_id IS NOT NULL AND B.uninstallation_date IS NULL`,
        inputs,
        { label: "getSystemSosAdmins.users" },
      )
    ).recordset;
    rows.forEach((r) => {
      if (seen.has(r.user_aadobject_id)) return; // one card per person across teams
      seen.add(r.user_aadobject_id);
      admins.push(r);
    });
  }
  return admins;
};

const getAdminsOrEmergencyContacts = async (aadObjuserId, TeamID) => {
  console.log("Getting admins or emergency contacts");
  try {
    const resultData = [];

    let userSql;
    if (TeamID != "null") {
      userSql = `select * from MSTeamsInstallationDetails where team_id='${TeamID}'; 
      select * from MSTeamsSOSResponder where team_id='${TeamID}';
      select team_id, country, city, department,DYNAMIC_LOCATION as dynamicLocation from MSTeamsTeamsUsers where team_id = '${TeamID}' and user_aadobject_id = '${aadObjuserId}';`;
    } else {
      userSql = `select user_obj_id, super_users, EMERGENCY_CONTACTS, team_id, team_name from msteamsinstallationdetails where team_id in
      (select team_id from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}') and uninstallation_date is null order by team_name;
      select * from MSTeamsSOSResponder where team_id in (select team_id from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}');
      select team_id, country, city, department,DYNAMIC_LOCATION as dynamicLocation from MSTeamsTeamsUsers where team_id in (select team_id from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}') and user_aadobject_id = '${aadObjuserId}';`;
    }

    const dataResult = await db.getDataFromDB(userSql, aadObjuserId, false);
    const userResult = dataResult ? dataResult[0] : null;
    const responderDetails = dataResult ? dataResult[1] : null;
    const userDetails = dataResult ? dataResult[2] : null;
    const teamsIds = [];
    let userdynamicLocation;
    if (userResult != null && userResult.length > 0) {
      userResult.map((usr) => {
        let contactsArr = [];
        let usercity;
        let usercountry;
        const userTeamId = usr.team_id;
        let userDetail = null,
          respDetailsForCurTeam = null;
        if (userDetails && userDetails.length > 0) {
          userDetail = userDetails.find((u) => u.team_id === userTeamId);
        }
        if (responderDetails && responderDetails.length > 0) {
          respDetailsForCurTeam = responderDetails.filter(
            (r) => r.TEAM_ID === userTeamId,
          );
        }
        if (userDetail && userDetail.dynamicLocation) {
          userdynamicLocation = userDetail.dynamicLocation.split(", ");
          usercity = userdynamicLocation[0].trim();
          usercountry = userdynamicLocation[1].trim();
        } else {
          // usercity = userDetail?.city ?? userDetail?.city?.trim();
          // usercountry = userDetail?.country ?? userDetail?.country?.trim();
          usercity = userDetail?.city?.trim() || null;

          usercountry = userDetail?.country?.trim() || null;
        }
        contactsArr = pickSosContactIds(usr, respDetailsForCurTeam, usercity, usercountry);

        if (
          contactsArr.length > 0 &&
          !teamsIds.some((t) => t.userTeamId === userTeamId)
        ) {
          teamsIds.push({ userTeamId, contactsArr });
        }
      });
    }

    let allTeamsContactsData = [];

    if (teamsIds && teamsIds.length > 0) {
      await Promise.all(
        teamsIds.map(async (teamObj) => {
          try {
            const teamId = teamObj.userTeamId;
            const contactsArr = teamObj.contactsArr;

            let selectQuery = "";
            if (contactsArr.length > 0) {
              selectQuery = `SELECT distinct A.user_id,A.email,A.user_aadobject_id,A.conversationId,A.LANGUAGE_ID, B.serviceUrl,B.SOS_NOTIFICATION,B.INTEGRATION_CONFIGURE,B.SHOW_SOS_BUTTON as ALLOW_USERS_TO_SEND_SOS_REQUEST,B.created_date,B.FOLLOW_UP_INCIDENT_NOTIFICATION,B.SEND_INCIDENT_MESSAGES_VIA,B.PHONE_FIELD, B.user_tenant_id, A.user_name, B.team_id, B.team_name,B.IS_APP_PERMISSION_GRANTED,B.SEND_EMAIL
                            FROM MSTEAMSTEAMSUSERS A 
                            LEFT JOIN MSTEAMSINSTALLATIONDETAILS B ON A.TEAM_ID = B.TEAM_ID
                            WHERE A.team_id in ('${teamId}') AND A.USER_AADOBJECT_ID <> '${aadObjuserId}' AND A.USER_AADOBJECT_ID IN('${contactsArr.join(
                              "','",
                            )} ') and b.serviceUrl is not null and b.user_tenant_id is not null and b.uninstallation_date is null;`;

              const result = await db.getDataFromDB(selectQuery, aadObjuserId);
              if (result && result.length > 0) {
                allTeamsContactsData = allTeamsContactsData.concat(result);
              }
            }
          } catch (err) {
            console.log(err);
          }
        }),
      );
      const usersQuery = ` select * from msteamsteamsusers where user_aadobject_id = '${aadObjuserId}'; `;
      const userResult = await db.getDataFromDB(usersQuery, aadObjuserId);

      resultData.push(allTeamsContactsData);
      resultData.push(userResult);
    }

    return Promise.resolve(resultData);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      TeamID,
      "",
      aadObjuserId,
      "error in getAdminsOrEmergencyContacts",
    );
  }
};

const deleteSOSResponder = async (teamId, city, country, department) => {
  let result = null;
  let sql = "";
  try {
    if (department && department !== "" && department != "null") {
      sql = `Delete from MSTeamsSOSResponder where TEAM_ID = '${teamId}' and DEPARTMENT = '${department.replace(
        /'/g,
        "''",
      )}'`;
    } else if (city && city !== "" && city != "null") {
      sql = `Delete from MSTeamsSOSResponder where TEAM_ID = '${teamId}' and CITY = '${city.replace(
        /'/g,
        "''",
      )}'`;
    } else if (country && country !== "" && country != "null") {
      sql = `Delete from MSTeamsSOSResponder where TEAM_ID = '${teamId}' and COUNTRY = '${country.replace(
        /'/g,
        "''",
      )}'`;
    }
    console.log({ sql });
    await db.getDataFromDB(sql);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in deleteSOSResponder");
  }
  return Promise.resolve(result);
};
const saveSOSResponder = async (teamId, rowsToSave) => {
  let result = null;
  let rows = JSON.parse(rowsToSave);
  let sql = "";
  try {
    rows.map((row) => {
      if (row.department) {
        sql += `
        IF NOT EXISTS (SELECT * FROM MSTeamsSOSResponder WHERE TEAM_ID = '${teamId}' AND DEPARTMENT = N'${row.department?.replace(
          /'/g,
          "''",
        )}')
        BEGIN
        Insert into MSTeamsSOSResponder (TEAM_ID, DEPARTMENT, RESPONDER) VALUES ('${teamId}', N'${row.department?.replace(
          /'/g,
          "''",
        )}', N'${JSON.stringify(row.users).replace(/'/g, "''")}');
        END
        ELSE
        BEGIN
        Update MSTeamsSOSResponder SET RESPONDER = N'${JSON.stringify(
          row.users,
        ).replace(
          /'/g,
          "''",
        )}' WHERE TEAM_ID = '${teamId}' AND DEPARTMENT = N'${row.department?.replace(
          /'/g,
          "''",
        )}';
        END;`;
      } else if (row.city) {
        sql += `
        IF NOT EXISTS (SELECT * FROM MSTeamsSOSResponder WHERE TEAM_ID = '${teamId}' AND CITY = N'${row.city?.replace(
          /'/g,
          "''",
        )}')
        BEGIN
        Insert into MSTeamsSOSResponder (TEAM_ID, ${
          row.country ? "COUNTRY," : ""
        } CITY, RESPONDER) VALUES ('${teamId}', ${
          row.country ? "N'" + row.country.replace(/'/g, "''") + "', " : ""
        } N'${row.city.replace(/'/g, "''")}', N'${JSON.stringify(
          row.users,
        ).replace(/'/g, "''")}');
        END
        ELSE
        BEGIN
        Update MSTeamsSOSResponder SET RESPONDER = N'${JSON.stringify(
          row.users,
        ).replace(
          /'/g,
          "''",
        )}' WHERE TEAM_ID = '${teamId}' AND CITY = N'${row.city?.replace(
          /'/g,
          "''",
        )}';
        END;`;
      } else if (row.country) {
        sql += `
        IF NOT EXISTS (SELECT * FROM MSTeamsSOSResponder WHERE TEAM_ID = '${teamId}' AND COUNTRY = N'${row.country?.replace(
          /'/g,
          "''",
        )}')
        BEGIN
        Insert into MSTeamsSOSResponder (TEAM_ID, COUNTRY, RESPONDER) VALUES ('${teamId}', N'${row.country.replace(
          /'/g,
          "''",
        )}', N'${JSON.stringify(row.users).replace(/'/g, "''")}');
        END
        ELSE
        BEGIN
        Update MSTeamsSOSResponder SET RESPONDER = N'${JSON.stringify(
          row.users,
        ).replace(
          /'/g,
          "''",
        )}' WHERE TEAM_ID = '${teamId}' AND COUNTRY = N'${row.country?.replace(
          /'/g,
          "''",
        )}' AND CITY IS NULL;
        END;`;
      }
    });
    console.log({ sql });
    await db.getDataFromDB(sql);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in saveSOSResponder");
  }
  return Promise.resolve(result);
};

const setSendSMS = async (teamId, sendSMS, phoneField) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set send_sms = '${sendSMS}', PHONE_FIELD = '${phoneField}' where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in setSendSMS");
  }
  return Promise.resolve(result);
};
const setfields = async (tenantId, sendSMS, phoneField, userAadObjId) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set SMS_INFO_DISPLAY = '${sendSMS}', PHONE_FIELD = '${phoneField}',LAST_UPDATED_BY = '${userAadObjId}' where user_tenant_id='${tenantId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, tenantId, "", "", "error in setfields");
  }
  return Promise.resolve(result);
};

const SavesmsInfoDisplay = async (teamId, displaymsg) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set SMS_INFO_DISPLAY = '${displaymsg}' where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in setSendSMS");
  }
  return Promise.resolve(result);
};

const saveFilterChecked = async (teamId, filterEnabled) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set FILTER_ENABLED = '${filterEnabled}' where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in saveFilterChecked");
  }
  return Promise.resolve(result);
};

const manageColumns = async (teamId, settingName, value, userId) => {
  let result = null;
  try {
    const safeTeamId = teamId;
    const safeSettingName = settingName;
    const safeValue = value;
    const safeUserId = userId;
    let query = "";
    if (safeSettingName == "DisableAIGenerateMessage") {
      query = `IF EXISTS (SELECT * FROM SETTINGS WHERE TEAM_ID = '${safeTeamId}' AND SETTING_NAME = '${safeSettingName}')
      BEGIN
      UPDATE SETTINGS SET SETTING_VALUE = N'${safeValue}', LAST_UPDATED_BY = '${safeUserId}' WHERE TEAM_ID = '${safeTeamId}' AND SETTING_NAME = '${safeSettingName}';
      END
      ELSE
      BEGIN
      INSERT INTO SETTINGS (TEAM_ID, USR_AAD_OBJ_ID, SETTING_NAME, SETTING_VALUE) VALUES
      ('${safeTeamId}', '${safeUserId}', '${safeSettingName}', N'${safeValue}')
      END`;
    } else {
      query = `IF EXISTS (SELECT * FROM SETTINGS WHERE TEAM_ID = '${safeTeamId}' AND SETTING_NAME = '${safeSettingName}' AND USR_AAD_OBJ_ID='${safeUserId}')
      BEGIN
      UPDATE SETTINGS SET SETTING_VALUE = N'${safeValue}', LAST_UPDATED_BY = '${safeUserId}' WHERE TEAM_ID = '${safeTeamId}' AND SETTING_NAME = '${safeSettingName}' AND USR_AAD_OBJ_ID='${safeUserId}';
      END
      ELSE
      BEGIN
      INSERT INTO SETTINGS (TEAM_ID, USR_AAD_OBJ_ID, SETTING_NAME, SETTING_VALUE) VALUES
      ('${safeTeamId}', '${safeUserId}', '${safeSettingName}', N'${safeValue}')
      END`;
    }
    await db.getDataFromDB(query, userId);
    result = "success";
  } catch (err) {
    console.log(err);
    //processSafetyBotError(err, teamId, "", userId, "error in manageColumns");
  }
  return Promise.resolve(result);
};

const saveSafetyCheckFilter = async (body) => {
  const {
    id,
    tenantId,
    filterName,
    filterJson,
    createdByUserId,
    updatedByUserId,
    userAadObjId,
  } = body;
  const isUpdate = id != null && !isNaN(Number(id)) && Number(id) > 0;
  const pool = await getActivePoolPromise();
  const sql = require("mssql");
  const request = pool.request();
  request.input("tenantId", sql.NVarChar(50), tenantId);
  request.input("filterName", sql.NVarChar(75), filterName);
  request.input("filterJson", sql.NVarChar(sql.MAX), filterJson);

  if (isUpdate) {
    request.input("id", sql.Int, Number(id));
    request.input(
      "updatedByUserId",
      sql.NVarChar(100),
      userAadObjId || updatedByUserId || createdByUserId || null,
    );
    const updateQuery = `
      UPDATE SavedSafetyCheckFilters
      SET FilterName = @filterName,
          FilterJson = @filterJson,
          UpdatedByUserId = @updatedByUserId,
          UpdatedOn = GETDATE()
      WHERE Id = @id AND TenantId = @tenantId
    `;
    const result = await request.query(updateQuery);
    if (
      result.rowsAffected &&
      result.rowsAffected[0] !== undefined &&
      result.rowsAffected[0] > 0
    ) {
      return { success: true, id: Number(id) };
    }
    return {
      success: false,
      statusCode: 404,
      error: "Filter not found or not updated",
    };
  } else {
    request.input("createdByUserId", sql.NVarChar(100), createdByUserId);
    const insertQuery = `
      INSERT INTO SavedSafetyCheckFilters (TenantId, FilterName, FilterJson, CreatedByUserId)
      OUTPUT INSERTED.Id
      VALUES (@tenantId, @filterName, @filterJson, @createdByUserId)
    `;
    const result = await request.query(insertQuery);
    const insertedId =
      result.recordset && result.recordset[0] ? result.recordset[0].Id : null;
    if (insertedId != null) {
      return { success: true, id: insertedId };
    }
    return { success: false, statusCode: 500, error: "Error saving filter" };
  }
};

const getSavedSafetyCheckFilters = async (tenantId) => {
  const pool = await getActivePoolPromise();
  const sql = require("mssql");
  const request = pool.request();
  request.input("tenantId", sql.NVarChar(50), tenantId);
  const query = `
    SELECT Id, FilterName, FilterJson, CreatedOn, UpdatedOn
    FROM SavedSafetyCheckFilters
    WHERE TenantId = @tenantId
    ORDER BY UpdatedOn DESC, CreatedOn DESC
  `;
  const result = await request.query(query);
  return result.recordset || [];
};

const deleteSavedSafetyCheckFilter = async (id) => {
  const pool = await getActivePoolPromise();
  const sql = require("mssql");
  const request = pool.request();
  request.input("id", sql.Int, Number(id));
  const deleteQuery = `
    DELETE FROM SavedSafetyCheckFilters
    WHERE Id = @id
  `;
  const result = await request.query(deleteQuery);
  const rowsAffected =
    result.rowsAffected && result.rowsAffected[0] !== undefined
      ? result.rowsAffected[0]
      : 0;
  if (rowsAffected > 0) {
    return { success: true };
  }
  return { success: false, statusCode: 404, error: "Filter not found" };
};

const setSendEmail = async (teamId, sendemail) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set SEND_EMAIL = '${sendemail}' where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in saveFilterChecked");
  }
  return Promise.resolve(result);
};
const updateLastAccessDateTime = async (teamId, userAadObjId) => {
  const team = typeof teamId === "string" ? teamId.trim() : "";
  const user = typeof userAadObjId === "string" ? userAadObjId.trim() : "";
  if (!team && !user) {
    return { success: false, error: "teamId or userAadObjId required" };
  }
  try {
    const pool = await getActivePoolPromise();
    const request = pool.request();
    let installWhere = "uninstallation_date IS NULL";
    let userWhere = "";
    if (team) {
      request.input("teamId", sql.NVarChar(256), team);
      installWhere += " AND team_id = @teamId";
      userWhere += " AND team_id = @teamId";
    }
    if (user) {
      request.input("userAadObjId", sql.NVarChar(256), user);
      if (!team) {
        installWhere += " AND user_obj_id = @userAadObjId";
      }
      userWhere +=
        " AND (user_aadobject_id = @userAadObjId OR user_id = @userAadObjId)";
    }
    const userUpdateSql = user
      ? `
      UPDATE MSTeamsTeamsUsers
      SET LAST_ACCESS_DATE_TIME = GETDATE()
      WHERE 1 = 1 ${userWhere};
    `
      : "";
    const result = await request.query(`
      UPDATE MSTeamsInstallationDetails
      SET LAST_ACCESS_DATE_TIME = GETDATE()
      WHERE ${installWhere};
      ${userUpdateSql}
    `);
    const rowsAffected = (result.rowsAffected || []).reduce(
      (total, count) => total + (count || 0),
      0,
    );
    return { success: true, rowsAffected };
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      team,
      "",
      user,
      "error in updateLastAccessDateTime",
    );
    throw err;
  }
};
const setSendWhatsapp = async (teamId, sendWhatsapp, phoneField) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set send_whatsapp = '${sendWhatsapp}', PHONE_FIELD = '${phoneField}' where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in setSendWhatsapp");
  }
  return Promise.resolve(result);
};
const setavailableforapp = async (
  AVAILABLE_FOR,
  tenantId,
  teamId,
  userAadObjId,
) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set AVAILABLE_FOR = '${AVAILABLE_FOR}', LAST_UPDATED_BY = '${userAadObjId}' where user_tenant_id='${tenantId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in setavailableforapp");
  }
  return Promise.resolve(result);
};
const SosNotificationFor = async (SOS_NOTIFICATION_FOR, teamId) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set SOS_NOTIFICATION = '${SOS_NOTIFICATION_FOR}' where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in SosNotificationFor");
  }
  return Promise.resolve(result);
};
const followUpIncidentNotificationFor = async (
  SOS_NOTIFICATION_FOR,
  teamId,
) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set FOLLOW_UP_INCIDENT_NOTIFICATION = '${SOS_NOTIFICATION_FOR}' where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in SosNotificationFor");
  }
  return Promise.resolve(result);
};

const IncidentMessagesNotificationFor = async (
  SOS_NOTIFICATION_FOR,
  teamId,
) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set SEND_INCIDENT_MESSAGES_VIA = '${SOS_NOTIFICATION_FOR}' where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in SosNotificationFor");
  }
  return Promise.resolve(result);
};

const setSuperAdmin = async (superAdmins, teamId, userAadObjId) => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set super_users = '${superAdmins}', LAST_UPDATED_BY = '${userAadObjId}' where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in setSuperAdmin");
  }
  return Promise.resolve(result);
};
const getUserLanguageIdByAadObjId = async (userAadObjId) => {
  const attributeTranslationService = require("../utils/attributeTranslationService");
  const DEFAULT_LANGUAGE_ID = attributeTranslationService.DEFAULT_LANGUAGE_ID;
  try {
    if (!userAadObjId) {
      await attributeTranslationService.loadLanguage(DEFAULT_LANGUAGE_ID);
      return DEFAULT_LANGUAGE_ID;
    }
    const sql = `SELECT TOP 1 LANGUAGE_ID FROM MSTeamsTeamsUsers WHERE user_aadobject_id = '${userAadObjId}' ORDER BY id DESC`;
    const result = await db.getDataFromDB(sql, userAadObjId);
    const languageId =
      result?.[0]?.LANGUAGE_ID != null && result?.[0]?.LANGUAGE_ID !== ""
        ? result[0].LANGUAGE_ID
        : DEFAULT_LANGUAGE_ID;
    await attributeTranslationService.loadLanguage(languageId);
    return languageId;
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getUserLanguageIdByAadObjId",
    );
    return DEFAULT_LANGUAGE_ID;
  }
};

const setLanguagePreference = async (
  language,
  teamId,
  tenantid,
  userAadObjId,
  languageId,
) => {
  let result = null;
  try {
    //const qry = `update MSTeamsInstallationDetails set LANGUAGE = '${language}', LAST_UPDATED_BY = '${userAadObjId}' where user_tenant_id='${tenantid}' `;
    const qry = `update MSTeamsTeamsUsers set LANGUAGE_ID = '${languageId}', LAST_UPDATED_BY = '${userAadObjId}' where user_aadobject_id='${userAadObjId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      "",
      "error in setLanguagePreference",
    );
  }
  return Promise.resolve(result);
};
const setDynamicLocation = async (userid, location, source) => {
  let result = null;
  try {
    const locStr = location == null ? "" : String(location);
    const inputs = {
      location: { type: sql.NVarChar(500), value: locStr },
      userid: { type: sql.NVarChar(256), value: String(userid || "") },
    };
    let qry = `update MSTeamsTeamsUsers set DYNAMIC_LOCATION = @location, LAST_UPDATED_BY = @userid where user_aadobject_id=@userid; `;
    if (source === "manual") {
      const locationArr = locStr.split(", ");
      inputs.city = {
        type: sql.NVarChar(256),
        value: locationArr[0] != null ? String(locationArr[0]) : "",
      };
      inputs.country = {
        type: sql.NVarChar(256),
        value: locationArr[1] != null ? String(locationArr[1]) : "",
      };
      qry += `update MSTeamsTeamsUsers set city = @city, country = @country, LAST_UPDATED_BY = @userid where user_aadobject_id=@userid;`;
    }
    await db.executeWithRetry(qry, inputs, { label: "setDynamicLocation" });
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, "", "", userid, "error in setDynamicLocation");
  }
  return Promise.resolve(result);
};
const SaveAiTotalToken = async (userid, totaltoken) => {
  let result = null;

  try {
    const qry = `
      UPDATE MSTeamsInstallationDetails
      SET 
        AI_TOKENS_USED = 
          CAST(ISNULL(CAST(AI_TOKENS_USED AS BIGINT), 0) + ${totaltoken} AS NVARCHAR(MAX)),
        LAST_UPDATED_BY = '${userid}'
      WHERE user_tenant_id IN (
        SELECT user_tenant_id
        FROM MSTeamsInstallationDetails
        WHERE team_id IN (
          SELECT team_id
          FROM MSTeamsTeamsUsers
          WHERE user_aadobject_id = '${userid}'
        )
      )
    `;

    console.log({ qry });

    await db.getDataFromDB(qry);

    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, "", "", userid, "error in SaveAiTotalToken");
  }

  return Promise.resolve(result);
};
const getSosBeforeAcknowledgementSettings = async (teamId) => {
  let result = null;
  try {
    const sqlQuery = `
      SELECT 
        IsReminderEnabledBeforeAcknowledgement,
        MaxReminderCountBeforeAcknowledgement,
        ReminderIntervalMinutesBeforeAcknowledgement,
        NotifyInitiatorIfNoResponseBeforeAcknowledgement,
        BeforeAcknowledgementInitiatorMessage,
        serviceUrl,
        user_tenant_id
      FROM MSTeamsInstallationDetails
      WHERE team_id = '${teamId}'
        AND uninstallation_date IS NULL
    `;
    const res = await db.getDataFromDB(sqlQuery);
    if (res && res.length > 0) {
      result = res[0];
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      "",
      "error in getSosBeforeAcknowledgementSettings",
    );
  }
  return Promise.resolve(result);
};

const updateSosBeforeAcknowledgementReminder = async (
  assistanceId,
  reminderCount,
  lastReminderSentAt,
) => {
  let result = null;
  try {
    const lastReminderValue = lastReminderSentAt
      ? `'${lastReminderSentAt}'`
      : "NULL";
    const updateQuery = `
      UPDATE MSTeamsAssistance 
      SET BeforeAcknowledgementReminderCount = ${reminderCount},
          BeforeAcknowledgementLastReminderSentAt = ${lastReminderValue},
          LastUpdatedDateTime = GETDATE()
      WHERE id = ${assistanceId}
    `;
    await db.updateDataIntoDB(updateQuery);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      `error in updateSosBeforeAcknowledgementReminder assistanceId=${assistanceId}`,
    );
  }
  return Promise.resolve(result);
};

const shouldNotifyInitiatorBeforeAcknowledgement = async (
  assistanceId,
  teamId,
) => {
  let result = false;
  try {
    const sqlQuery = `
      SELECT 
        a.BeforeAcknowledgementReminderCount,
        a.FIRST_RESPONDER,
        a.FIRST_RESPONDER_RESPONDED_AT,
        t.MaxReminderCountBeforeAcknowledgement,
        t.NotifyInitiatorIfNoResponseBeforeAcknowledgement
      FROM MSTeamsAssistance a
      CROSS APPLY STRING_SPLIT(a.team_ids, ',', 1) ts
      INNER JOIN MSTeamsInstallationDetails t ON (
        t.team_id = LTRIM(RTRIM(ts.value))
        AND t.team_id = '${teamId}'
        AND t.uninstallation_date IS NULL
      )
      WHERE a.id = ${assistanceId}
    `;
    const res = await db.getDataFromDB(sqlQuery);
    if (res && res.length > 0) {
      const data = res[0];
      const reminderCount = data.BeforeAcknowledgementReminderCount || 0;
      const maxCount = data.MaxReminderCountBeforeAcknowledgement || 0;
      const shouldNotify =
        data.NotifyInitiatorIfNoResponseBeforeAcknowledgement;

      // Check if all reminders sent and no response
      result =
        reminderCount >= maxCount &&
        !data.FIRST_RESPONDER &&
        !data.FIRST_RESPONDER_RESPONDED_AT &&
        shouldNotify === 1;
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      `error in shouldNotifyInitiatorBeforeAcknowledgement assistanceId=${assistanceId}`,
    );
  }
  return Promise.resolve(result);
};

const getSosAfterAcknowledgementSettings = async (teamId) => {
  let result = null;
  try {
    const sqlQuery = `
      SELECT 
        MaxReminderCountAfterAcknowledgement,
        ReminderIntervalMinutesAfterAcknowledgement,
        NotifyInitiatorAndResponderIfNoResponseAfterAcknowledgement,
        INTEGRATION_CONFIGURE,
        serviceUrl,
        user_tenant_id
      FROM MSTeamsInstallationDetails
      WHERE team_id = '${teamId}'
        AND uninstallation_date IS NULL
    `;
    const res = await db.getDataFromDB(sqlQuery);
    if (res && res.length > 0) {
      result = res[0];
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      "",
      "error in getSosAfterAcknowledgementSettings",
    );
  }
  return Promise.resolve(result);
};

const updateSosAfterAcknowledgementReminder = async (
  assistanceId,
  reminderCount,
  lastReminderSentAt,
) => {
  let result = null;
  try {
    const lastReminderValue = lastReminderSentAt
      ? `'${lastReminderSentAt}'`
      : "NULL";
    const updateQuery = `
      UPDATE MSTeamsAssistance 
      SET AfterAcknowledgementReminderCount = ${reminderCount},
          AfterAcknowledgementLastReminderSentAt = ${lastReminderValue},
          LastUpdatedDateTime = GETDATE()
      WHERE id = ${assistanceId}
    `;
    await db.updateDataIntoDB(updateQuery);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      `error in updateSosAfterAcknowledgementReminder assistanceId=${assistanceId}`,
    );
  }
  return Promise.resolve(result);
};

const updateSosAfterAcknowledgementResponse = async (
  assistanceId,
  status,
  respondedByUserId,
) => {
  let result = null;
  try {
    const updateQuery = `
      UPDATE MSTeamsAssistance 
      SET AfterAcknowledgementResponseStatus = '${status}',
          AfterAcknowledgementRespondedByUserId = '${respondedByUserId}',
          AfterAcknowledgementRespondedAt = GETDATE(),
          LastUpdatedDateTime = GETDATE()
      WHERE id = ${assistanceId}
    `;
    await db.updateDataIntoDB(updateQuery);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      `error in updateSosAfterAcknowledgementResponse assistanceId=${assistanceId}`,
    );
  }
  return Promise.resolve(result);
};

const getAllSosResponders = async (assistanceId) => {
  let result = [];
  try {
    const sqlQuery = `
      SELECT sent_to_ids
      FROM MSTeamsAssistance
      WHERE id = ${assistanceId}
    `;
    const res = await db.getDataFromDB(sqlQuery);
    if (res && res.length > 0 && res[0].sent_to_ids) {
      const sentToIds = res[0].sent_to_ids;
      const responderIds = sentToIds
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id);

      if (responderIds.length > 0) {
        const responderIdsStr = responderIds.map((id) => `'${id}'`).join(",");
        const responderQuery = `
          WITH DistinctUsers AS (
            SELECT DISTINCT
              user_id,
              user_name,
              user_aadobject_id
            FROM MSTeamsTeamsUsers
            WHERE user_id IN (${responderIdsStr})
          )
          SELECT
            u.user_id,
            u.user_name,
            u.user_aadobject_id,
            t.serviceUrl,
            t.user_tenant_id
          FROM DistinctUsers u
          OUTER APPLY (
            SELECT TOP 1
              t.serviceUrl,
              t.user_tenant_id
            FROM MSTeamsTeamsUsers tu
            INNER JOIN MSTeamsInstallationDetails t
              ON t.team_id = tu.team_id
              AND t.uninstallation_date IS NULL
            WHERE tu.user_id = u.user_id
              AND t.serviceUrl IS NOT NULL
              AND t.user_tenant_id IS NOT NULL
            ORDER BY t.team_id
          ) t
          WHERE t.serviceUrl IS NOT NULL
            AND t.user_tenant_id IS NOT NULL
        `;
        const responders = await db.getDataFromDB(responderQuery);
        result = responders || [];
      }
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      `error in getAllSosResponders assistanceId=${assistanceId}`,
    );
  }
  return Promise.resolve(result);
};

const saveRefreshToken = async (teamId, refresh_token, field = "send_sms") => {
  let result = null;
  try {
    const qry = `update MSTeamsInstallationDetails set refresh_token = '${refresh_token}', ${field} = 1 where team_id='${teamId}' `;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in saveRefreshToken");
  }
  return Promise.resolve(result);
};
const saveAppPermission = async (
  teamId,
  IsAppPermissionGranted,
  tenantid,
  field = "send_sms",
) => {
  let result = null;
  try {
    let qry = "";

    // run only if field is not "null" and not empty
    if (field && field !== "null") {
      qry += `UPDATE MSTeamsInstallationDetails SET ${field} = 1 WHERE team_id='${teamId}'; `;
    }

    // always run second update
    qry += `UPDATE MSTeamsInstallationDetails 
        SET IS_APP_PERMISSION_GRANTED = '${IsAppPermissionGranted}' 
        WHERE user_tenant_id='${tenantid}';`;

    qry += `IF NOT EXISTS (
    SELECT 1
    FROM MSTeamsSOSResponder
    WHERE TEAM_ID = '${teamId}'
      AND COUNTRY = 'All'
      AND CITY = 'All'
)
BEGIN
    INSERT INTO MSTeamsSOSResponder (TEAM_ID, COUNTRY, CITY, RESPONDER)
    SELECT
        '${teamId}',
        'All',
        'All',
        '[' + STRING_AGG('"' + value + '"', ',') + ']'
    FROM (
        SELECT DISTINCT LTRIM(RTRIM(s.value)) AS value
        FROM MSTeamsInstallationDetails m
        CROSS APPLY STRING_SPLIT(m.super_users, ',') s
        WHERE m.team_id = '${teamId}'

        UNION

        SELECT DISTINCT user_obj_id
        FROM MSTeamsInstallationDetails
        WHERE team_id = '${teamId}'
    ) t;
END`;
    console.log({ qry });
    await db.getDataFromDB(qry);
    result = "success";
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in saveAppPermission");
  }
  return Promise.resolve(result);
};
const getremaindercheck = async (inc_id) => {
  let result = null;
  try {
    const getremaindercheck = `
    select MST.EnableSendReminders,MST.SendRemindersCount,MST.SendRemindersTime,MST.id,MSR.user_name,MSR.inc_id,MSR.is_message_delivered,MSR.response,MSR.response_value,MSR.timestamp,MSR.SendRemindersCounter from 
    [dbo].[MSTeamsIncidents] as MST
    inner join MSTeamsMemberResponses as MSR
    on MST.id=MSR.inc_id
    where inc_id=${inc_id} `;
    result = await db.getDataFromDB(getremaindercheck);
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in getremaindercheck");
  }
  return Promise.resolve(result);
};

const isWelcomeMessageSend = async (userObjId) => {
  let isWelcomeMessageSent = false;
  try {
    const sqlIsMessageSent = `IF EXISTS (select * from msteamsinstallationdetails where user_obj_id = '${userObjId}' and welcomeMessageSent = 1)
      BEGIN 
        UPDATE msteamsinstallationdetails SET welcomeMessageSent = 1 WHERE user_obj_id = '${userObjId}'; 
        SELECT cast('1' as bit) AS isWelcomeMessageSent ;
      END 
      ELSE 
      BEGIN
        UPDATE msteamsinstallationdetails SET welcomeMessageSent = 1 WHERE user_obj_id = '${userObjId}'; 
        SELECT cast('0' as bit) AS isWelcomeMessageSent; 
      END `;
    result = await db.getDataFromDB(sqlIsMessageSent, userObjId);
    if (result && result.length > 0) {
      isWelcomeMessageSent = result[0]["isWelcomeMessageSent"];
    }
  } catch (err) {
    console.log(err);
  }
  return Promise.resolve(isWelcomeMessageSent);
};

const updateMessageDeliveredStatus = async (
  incId,
  userId,
  isMessageDelivered,
  msgResp,
) => {
  try {
    let sqlUpdate = "";
    const status = msgResp?.status == null ? null : Number(msgResp?.status);
    const error = msgResp?.error == null ? null : msgResp?.error;
    if (
      msgResp.errorCode == "ConversationBlockedByUser" ||
      status == "User blocked the conversation with the bot."
    ) {
      let sqlUpdateBlockedByUser = `UPDATE MSTeamsTeamsUsers set BotBlockedByUser=1 where user_id='${userId}'`;
      db.getDataFromDB(sqlUpdateBlockedByUser, userId);
      isMessageDelivered = 0;
    }
    sqlUpdate = `update MSTeamsMemberResponses set is_message_delivered = ${isMessageDelivered}, message_delivery_status = ${status}, message_delivery_error = '${error}' where inc_id = ${incId} and user_id = '${userId}';`;
    db.getDataFromDB(sqlUpdate, userId);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userId,
      "error in updateMessageDeliveredStatus incId=" +
        incId +
        " isMessageDelivered=" +
        isMessageDelivered +
        " msgResp=" +
        JSON.stringify(msgResp),
    );
  }
};

const addError = async (
  botName,
  errorMessage,
  errorDetails,
  teamName,
  userName,
  date,
) => {
  try {
    const sqlInsert = `INSERT INTO SYS_ERROR_LOGGER (BOT_NAME, ERROR_MESSAGE, ERROR_DETAILS, USER_NAME, TEAM_NAME, ERROR_DATE) VALUES
    ('${botName}', '${errorMessage}', '${errorDetails}', '${userName}', '${teamName}','${date}')`;
    await db.insertData(sqlInsert);
  } catch (err) {
    console.log(err);
  }
};

const hasValidLicense = async (aadUserObjId) => {
  let hasLicense = false;
  try {
    const licenseDetails = await getUserLicenseDetails(aadUserObjId);
    hasLicense = licenseDetails?.hasLicense === true;
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      aadUserObjId,
      "error in hasValidLicense",
    );
  }
  return Promise.resolve(hasLicense);
};

const updateSubscriptionType = async (
  licenseType,
  tenantId,
  previousSubscriptionType,
) => {
  try {
    if (Number(licenseType) === 2 && tenantId != null) {
      let currentDate = new Date();
      const startDate = formatedDate("MM/dd/yyyy", currentDate);
      currentDate.setDate(currentDate.getDate() + 45);
      const expiryDate = formatedDate("MM/dd/yyyy", new Date(currentDate));
      const sqlUpdate = `Update MSTeamsSubscriptionDetails set SubscriptionType = 2, SubscriptionDate = '${startDate}', 
                          ExpiryDate = '${expiryDate}', TrialStartDate =  getDate() where TenantId = '${tenantId}';
                          
                          Update MSTeamsTeamsUsers set hasLicense = 1, isTrialExpired = null, previousSubscriptionType = '1'  where tenantid =  '${tenantId}';
                          `;
      await db.getDataFromDB(sqlUpdate);
    }
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in updateSubscriptionType licenseType=" +
        licenseType +
        " tenantId=" +
        tenantId,
    );
  }
};

const updateBeforeMessageSentFlag = async (
  id,
  userAadObjId,
  subcriptionMessage,
) => {
  try {
    let columnName = "";
    if (subcriptionMessage == "threeDayBeforeExpiry") {
      columnName = "isThreeDayBeforeMessageSent";
    } else if (subcriptionMessage == "fiveDayBeforeExpiry") {
      columnName = "isFiveDayBeforeMessageSent";
    } else if (subcriptionMessage == "sevenDayBeforeExpiry") {
      columnName = "isSevenDayBeforeMessageSent";
    }
    const sqlCheckLicense = `update MSTeamsSubscriptionDetails set ${columnName} = 1 where ID = ${id}`;
    await db.getDataFromDB(sqlCheckLicense, userAadObjId);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in updateBeforeMessageSentFlag id=" +
        id +
        " subcriptionMessage=" +
        subcriptionMessage,
    );
  }
};
const updatepostSentPostInstallationFlag = async (
  id,
  userAadObjId,
  subcriptionMessage,
) => {
  try {
    let columnName = "";
    if (subcriptionMessage == "twoDaysPostInstallation") {
      columnName = "twoDaysPostInstallation";
    } else if (subcriptionMessage == "sevenDaysPostInstallation") {
      columnName = "sevenDaysPostInstallation";
    } else if (subcriptionMessage == "fifteenDaysPostInstallation") {
      columnName = "fifteenDaysPostInstallation";
    }
    const sqlCheckLicense = `update MSTeamsInstallationDetails set ${columnName} = 1 where ID = ${id}`;
    await db.getDataFromDB(sqlCheckLicense, userAadObjId);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in updatepostSentPostInstallationFlag id=" +
        id +
        " subcriptionMessage=" +
        subcriptionMessage,
    );
  }
};

const updateremaindercounter = async (inc_id, user_id) => {
  try {
    let counter = 0;
    const counteradd = `update MSTeamsMemberResponses set SendRemindersCounter=SendRemindersCounter + 1, LastReminderSentAT = GETDATE() where inc_id=${inc_id} and user_id='${user_id}'`;
    await db.getDataFromDB(counteradd);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      user_id,
      "error in updateremaindercounter inc_id=" + inc_id,
    );
  }
};

const updateRecurrremaindercounter = async (id) => {
  try {
    let counter = 0;
    const counteradd = `update MSTeamsMemberResponsesRecurr set SendRemindersCounter=SendRemindersCounter + 1, LastReminderSentAT = GETDATE() where id=${id}`;
    await db.getDataFromDB(counteradd);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      user_id,
      "error in updateRecurrremaindercounter id=" + id,
    );
  }
};

const updateAfterExpiryMessageSentFlag = async (
  subscriptionId,
  userAadObjId,
) => {
  try {
    const sqlCheckLicense = `update MSTeamsSubscriptionDetails set isAfterExpiryMessageSent = 1 where ID = ${subscriptionId}`;
    await db.updateDataIntoDB(sqlCheckLicense, userAadObjId);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in updateAfterExpiryMessageSentFlag subscriptionId=" +
        subscriptionId,
    );
  }
};

const updateSubscriptionTypeToTypeOne = async (
  tenantId,
  subscriptionId,
  teamId,
  userObjId,
  previousSubscriptionType,
) => {
  try {
    const sqlUpdate = `update MSTeamsSubscriptionDetails set SubscriptionType = 1 where ID = ${subscriptionId};

    update MSTeamsTeamsUsers set hasLicense = 0, isTrialExpired = 1, previousSubscriptionType = '${previousSubscriptionType}' where user_aadobject_id in (
      select user_aadobject_id from MSTeamsTeamsUsers where hasLicense = 1 
      and tenantid = '${tenantId}' and team_id = '${teamId}'
      ) and tenantid = '${tenantId}';
    
      update MSTeamsTeamsUsers set hasLicense = 1 where user_aadobject_id in (
      select top 10 user_aadobject_id from MSTeamsTeamsUsers where tenantid = '${tenantId}'
      and team_id = '${teamId}'
      order by (case when user_aadobject_id = '${userObjId}' 
      then 0 else 1 end), user_name
      ) and tenantid = '${tenantId}';
      `;
    await db.updateDataIntoDB(sqlUpdate, userObjId);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userObjId,
      "error in updateSubscriptionTypeToTypeOne tenantId=" +
        tenantId +
        " subscriptionId=" +
        subscriptionId,
    );
  }
};

const updateSubcriptionProcessFlag = async (subscriptionId, userAadObjId) => {
  try {
    const sqlUpdate = `update MSTeamsSubscriptionDetails set isProcessed = 1, SubcriptionStartDate = getDate() where ID = ${subscriptionId};`;
    await db.updateDataIntoDB(sqlUpdate, userAadObjId);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in updateSubcriptionProcessFlag subscriptionId=" +
        subscriptionId +
        " userAadObjId=" +
        userAadObjId,
    );
  }
};

const getAllCompanyData = async () => {
  let result = null;
  try {
    const sqlAllCompanyData = `SELECT * FROM MSTEAMSINSTALLATIONDETAILS WHERE (ISUSERINFOSAVED = 0 OR ISUSERINFOSAVED IS NULL) 
                                and team_id is not null and team_id <> '' and email not like '%onmicrosoft.com%' 
                                and uninstallation_date is null and serviceUrl is not null`;
    result = await db.getDataFromDB(sqlAllCompanyData);
  } catch (err) {
    processSafetyBotError(err, "", "", "", "error in getAllCompanyData");
  }
  return Promise.resolve(result);
};

const updateDataIntoDB = async (sqlUpdate) => {
  try {
    await db.updateDataIntoDB(sqlUpdate);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in updateDataIntoDB sqlUpdate" + sqlUpdate,
    );
  }
};

const isUserPartOfOtherTeamsFn = async (userAadObjId) => {
  // Checks, is bot installed into other teams
  try {
    const sql = `select id from MSTeamsInstallationDetails where uninstallation_date is null and team_id in
    (select team_id from MSTeamsTeamsUsers where user_aadobject_id = '${userAadObjId}')`;
    const result = await db.getDataFromDB(sql);
    return result?.length > 0;
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in isUserPartOfOtherTeams",
    );
  }
  return false;
};

const isBotInstalledInTeam = async (userAadObjId) => {
  let companyData = null,
    isInstalledInTeam = true,
    isSuperUser = false;
  try {
    companyData = await getCompaniesData(userAadObjId);

    if (!companyData.teamId?.length) {
      isInstalledInTeam = false;
    }

    if (!isInstalledInTeam) {
      companyData = await getCompaniesDataBySuperUserId(userAadObjId, true);
      if (
        companyData != null &&
        companyData !== undefined &&
        companyData.teamId?.length > 0
      ) {
        isSuperUser = true;
        isInstalledInTeam = true;
      }
    }

    if (!isInstalledInTeam) {
      isInstalledInTeam = await isUserPartOfOtherTeamsFn(userAadObjId);
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in isBotInstalledInTeam",
    );
  }
  return { companyData, isInstalledInTeam, isSuperUser };
};

const updateConversationId = async (teamId, userObjId) => {
  try {
    let sqlTeamMembers = `select distinct top 1000 a.serviceUrl, a.user_tenant_id tenantId, b.user_id userId, b.user_name userName from MSTeamsInstallationDetails a
    left join MSTeamsTeamsUsers b on a.team_id = b.team_id
    where a.serviceUrl is not null and b.conversationId is null and b.user_id is not null `;

    if (teamId != null) {
      sqlTeamMembers += ` and b.team_id='${teamId}' `;
    }

    if (userObjId != null) {
      sqlTeamMembers += ` and b.user_aadobject_id='${userObjId}' `;
    }
    const dbPool = await db.getPoolPromise(userObjId);
    const result = await db.getDataFromDB(sqlTeamMembers);
    if (result != null && Array.isArray(result)) {
      let sqlUpdate = "";

      const updateConversation = (sql) => {
        if (sql != "") {
          sqlUpdate = "";
          console.log(sql);
          db.updateDataIntoDBAsync(sql, dbPool, userObjId)
            .then((resp) => {})
            .catch((err) => {
              sqlUpdate += sql;
              processSafetyBotError(
                err,
                "",
                "",
                userObjId,
                "error in updateConversationId sql=" + sql,
              );
            });
        }
      };
      let counter = 1,
        recurDelay = 1000;
      const fnRecursiveCall = (startIndex, endIndex) => {
        for (let i = startIndex; i < endIndex; i++) {
          try {
            const member = result[i];
            if (member) {
              const { serviceUrl, tenantId, userId, userName } = member;
              if (userId == null || userName == null) {
                counter++;
                continue;
              }
              const memberArr = [
                {
                  id: userId,
                  name: userName,
                },
              ];
              getUsersConversationId(
                tenantId,
                memberArr,
                serviceUrl,
                null,
                false,
              )
                .then((conversationId) => {
                  console.log({ i, conversationId });
                  if (conversationId != null && conversationId != "null") {
                    sqlUpdate += ` update MSTeamsTeamsUsers set conversationId = '${conversationId}' where user_id = '${userId}' and tenantid = '${tenantId}' and team_id='${teamId}'; `;
                  }
                  console.log({ i, counter });
                  if (
                    (counter > 0 && counter % 200 == 0) ||
                    counter == result.length
                  ) {
                    updateConversation(sqlUpdate);
                  }
                  counter++;
                })
                .catch((err) => {
                  counter++;
                  console.log(err);
                  processSafetyBotError(
                    err,
                    "",
                    "",
                    userObjId,
                    "error in getUsersConversationId",
                  );
                });
            }
          } catch (err) {
            console.log(err);
            processSafetyBotError(
              err,
              "",
              "",
              userObjId,
              "error in fnRecursiveCall startIndex=" +
                startIndex +
                " endIndex=" +
                endIndex,
            );
          }
        }
        if (endIndex < result.length) {
          startIndex = endIndex;
          endIndex = endIndex + 4;
          if (endIndex > result.length) {
            endIndex = result.length;
          }
          recurDelay = 1000;
          if (startIndex % 48 == 0) {
            console.log({ startIndex, endIndex });
            recurDelay = 50000;
          }
          setTimeout(() => {
            fnRecursiveCall(startIndex, endIndex);
            console.log("fnRecursiveCall End");
          }, recurDelay);
        }
      };
      let endIndex = result.length > 4 ? 4 : result.length;
      console.log("fnRecursiveCall start");
      fnRecursiveCall(0, endIndex);

      // let counter = 1;
      // result.map((item) => {
      //   setTimeout(async () => {
      //     try {
      //       const { serviceUrl, tenantId, userId, userName } = item;
      //       if (userId && userId != "") {
      //         const memberArr = [{
      //           id: userId,
      //           name: userName
      //         }];
      //         const conversationId = await getUsersConversationId(tenantId, memberArr, serviceUrl, null, false);
      //         console.log({ counter, conversationId });
      //         if (conversationId != null) {
      //           sqlUpdate += ` update MSTeamsTeamsUsers set conversationId = '${conversationId}' where user_id = '${userId}' and tenantid = '${tenantId}'; `;
      //         }
      //       }
      //     } catch (err) {
      //       console.log(err);
      //     } finally {
      //       if ((counter > 1 && counter % 200 == 0) || counter == result.length) {
      //         updateConversation(sqlUpdate);
      //       }
      //       counter++;
      //     }
      //   }, cdelay);
      //   cdelay += 500;
      // })
      // await Promise.all(
      //   result.map(async (item, index) => {
      //     const { serviceUrl, tenantId, userId, userName } = item;
      //     const memberArr = [{
      //       id: userId,
      //       name: userName
      //     }];
      //     const conversationId = await getUsersConversationId(tenantId, memberArr, serviceUrl);
      //     //console.log({ index, conversationId });
      //     if (conversationId != null) {
      //       sqlUpdate += ` update MSTeamsTeamsUsers set conversationId = '${conversationId}' where user_id = '${userId}' and tenantid = '${tenantId}'; `;
      //     }

      //     if (index > 0 && index % 200 == 0) {
      //       updateConversation(sqlUpdate);
      //     }
      //   })
      // );

      // if (sqlUpdate != "") {
      //   await db.updateDataIntoDB(sqlUpdate);
      // }
    }
  } catch (err) {
    console.log(err);
  }
};

const getRequiredDataToSendMessage = async (
  incId,
  teamId,
  userAadObjId,
  userIdAlias = "value",
  userNameAlias = "title",
  resendSafetyCheck = false,
) => {
  const result = {
    companyData: null,
    incData: null,
    allMembers: null,
  };

  try {
    const sqlTeamMembers = getAllTeamMembersQuery(
      teamId,
      null,
      userIdAlias,
      userNameAlias,
      null,
      incId,
      resendSafetyCheck,
    );

    const sql = ` SELECT top 1  ind.*, sd.SubscriptionType FROM MSTeamsInstallationDetails ind
left join MSTeamsSubscriptionDetails sd on sd.id = ind.SubscriptionDetailsId where team_id = '${teamId}';
    
    SELECT inc.id, inc.inc_name, inc.inc_desc, inc.inc_type, inc.channel_id, inc.team_id,
    inc.selected_members, inc.created_by, inc.GUIDANCE, inc.inc_type_id, inc.additionalInfo, inc.travelUpdate, inc.contactInfo, inc.situation,
    m.user_id, m.user_name, m.is_message_delivered, m.response, m.response_value, m.comment, m.timestamp, inc.OCCURS_EVERY, inc.EVENT_START_DATE, inc.EVENT_START_TIME,
    inc.EVENT_END_DATE, inc.EVENT_END_TIME, inc.INC_STATUS_ID,inc.EnableSendReminders,inc.SendRemindersCount,inc.SendRemindersTime, GLI.[STATUS],
    inc.RESPONSE_TYPE, inc.RESPONSE_OPTIONS
    FROM MSTeamsIncidents inc
    LEFT JOIN MSTeamsMemberResponses m ON inc.id = m.inc_id 
    LEFT JOIN (SELECT ID, LIST_ITEM [STATUS] FROM GEN_LIST_ITEM) GLI ON GLI.ID = INC.INC_STATUS_ID
    where inc.id = ${incId}
    FOR JSON AUTO , INCLUDE_NULL_VALUES;

    ${sqlTeamMembers};

    SELECT Guidance FROM MSTeamsIncidents inc where inc.id = ${incId};

    select id,inc_id,user_id, user_name from MSTeamsIncResponseSelectedUsers where inc_id = ${incId} 
    and user_id not in (select created_by from MSTeamsIncidents where id = ${incId});

    select * from filesdata where inc_id = ${incId}; 
    `;

    const data = await db.getDataFromDB(sql, userAadObjId, false);

    if (data != null && Array.isArray(data) && data.length == 6) {
      let companyData = data[0];
      companyData = parseCompanyData(companyData);

      let incData = data[1];
      let parsedResult = parseEventData(incData);
      if (parsedResult.length > 0) {
        incData = parsedResult[0];
      }

      let allMembers = data[2];

      let incGuidance = data[3];
      if (incGuidance.length > 0) {
        incGuidance = incGuidance[0].Guidance;
      }

      let incResponseSelectedUsersList = data[4];
      let incFilesData = data[5];
      return {
        companyData,
        incData,
        allMembers,
        incGuidance,
        incResponseSelectedUsersList,
        incFilesData,
      };
    }
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getRequiredDataToSendMessage incId=" + incId,
    );
  }

  return result;
};

const getSafetyCheckProgress = async (incId, incType, teamId, userAadObjId) => {
  let result = {
    progress: 0,
    deliveredMessageCount: 0,
    messageCount: 0,
  };
  try {
    let sql = "";
    if (incType == "onetime") {
      sql = `Select (select count(*) from MSTeamsMemberResponses where inc_id = ${incId}) messageCount, 
      (select count(*) from MSTeamsMemberResponses where inc_id = ${incId} and message_delivery_status is not null) deliveredMessageCount`;
    } else {
      sql = `with selects as
      (
      select a.id, a.message_delivery_status from MSTeamsMemberResponsesRecurr a
      left join MSTeamsMemberResponses b on a.memberResponsesId = b.id
      left join MSTEAMS_SUB_EVENT c on a.runAt = c.RUN_AT and b.inc_id = c.INC_ID
      where b.inc_id = ${incId}
      )
      Select (select count(*)from selects) messageCount, 
      (select count(*) from selects where message_delivery_status is not null) deliveredMessageCount`;
    }
    if (sql != "") {
      const data = await db.getDataFromDB(sql, userAadObjId);
      if (data != null && data.length > 0) {
        const { messageCount, deliveredMessageCount } = data[0];
        if (Number(deliveredMessageCount) > 0 && Number(messageCount) > 0) {
          result.progress = Math.round(
            (Number(deliveredMessageCount) / Number(messageCount)) * 100,
          );
        }
        result = {
          ...result,
          deliveredMessageCount,
          messageCount,
        };
      }
    }
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getSafetyCheckProgress incId=" + incId + " incType=" + incType,
    );
  }
  return Promise.resolve(result);
};

const updateConversationIdAsync = async (conversationId, userId, userName) => {
  if (conversationId != null && conversationId != "null") {
    try {
      pool = await getActivePoolPromise();
      const sqlUpdate = `update msteamsteamsusers set conversationId = '${conversationId}' where user_id = '${userId}'`;
      pool.request().query(sqlUpdate);
    } catch (err) {
      console.log(err);
      processSafetyBotError(
        err,
        "",
        userName,
        userId,
        "error in updateConversationIdAsync conversationId=" + conversationId,
      );
    }
  }
};

const getIncDataToCopyInc = async (
  incId,
  selectedUsers,
  teamId,
  userAadObjId,
) => {
  let result = null;
  try {
    let sqlSelectedUser = "";
    if (selectedUsers && selectedUsers.length > 0) {
      selectedUsers = "'" + selectedUsers.split(",").join("','") + "'";
      sqlSelectedUser = ` and u.user_id in (${selectedUsers}) `;
    }
    const sqlWhereSelectedMembers =
      ` u.team_id = '${teamId}' ` + sqlSelectedUser;
    const sqlSelectedMembers = getTeamMemeberSqlQuery(sqlWhereSelectedMembers);

    const sqlWhereResponseMembers = ` u.team_id = '${teamId}' and u.user_aadobject_id in (select user_id from MSTeamsIncResponseSelectedUsers where inc_id = ${incId})`;
    const sqlResponseMembers =
      ` SELECT distinct u.[USER_ID] [value] , u.[USER_NAME] [title], u.user_aadobject_id userAadObjId, 0 isSuperUser,0 iscreateIncidentUser` +
      `, u.conversationId,
    u.DYNAMIC_LOCATION,
    u.LANGUAGE_ID,
  case when inst.user_id is null then 0 else 1 end isAdmin , city, country, state, department,u.email,u.hasLicense
  FROM MSTEAMSTEAMSUSERS u
  left join MSTeamsInstallationDetails inst on u.user_id = inst.user_id and u.team_id = inst.team_id and inst.uninstallation_date is null ` +
      ` WHERE ${sqlWhereResponseMembers} and u.hasLicense = 1 
ORDER BY u.[USER_NAME]; `;

    const sqlSelectedTeams = ` select teamId, teamName , channelId, channelName from MSTeamsIncResponseSelectedTeams where incId = ${incId}; `;

    const sqlSelectedIncidentMediaFiles = ` select id,inc_id,[File_name] as 'name',File_size,Blob as 'blobdata' From filesdata where inc_id = ${incId}`;
    const sqlCopyData = `${sqlSelectedMembers} 
                          ${sqlResponseMembers}
                          ${sqlSelectedTeams} 
                          ${sqlSelectedIncidentMediaFiles}`;

    result = await db.getDataFromDB(sqlCopyData, userAadObjId, false);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getIncDataToCopyInc incId=" +
        incId +
        " selectedUsers=" +
        selectedUsers,
    );
  }
  return Promise.resolve(result);
};

const getNAReapSelectedTeams = async (
  teamId,
  userAadObjId,
  sqlWhere = null,
) => {
  try {
    if (sqlWhere == null) {
      sqlWhere = ` where a.tenantId in (select user_tenant_id from MSTeamsInstallationDetails where team_id = '${teamId}') `;
    }
    const sql = ` select a.id, a.teamId, a.teamName, a.channelId, a.channelName, b.serviceUrl
                  from MSTeamsNAResponseSelectedTeams a 
                  left join MSTeamsInstallationDetails b on a.teamId = b.team_id and a.channelId = b.channelId ${sqlWhere}  `;
    return await db.getDataFromDB(sql, userAadObjId);
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getNAReapSelectedTeams sqlWhere=" + sqlWhere,
    );
  }
  return null;
};

const getMembersCountForSubscriptionType1 = async (teamId, userAadObjId) => {
  let membersCount = 0;
  try {
    const sql = ` select count(id) membersCount from MSTeamsTeamsUsers where team_id = '${teamId}' and (
      select count(id) from MSTeamsSubscriptionDetails where id in (
      select SubscriptionDetailsId from MSTeamsInstallationDetails a where team_id = '${teamId}')
      and TrialStartDate is null and SubscriptionType = 1) > 0 `;
    const result = await db.getDataFromDB(sql, userAadObjId);
    if (result && result.length > 0) {
      membersCount = result[0]["membersCount"];
    }
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getMembersCountForSubscriptionType1",
    );
  }
  return membersCount;
};

const updateSafetyCheckStatus = async (
  respId,
  isRecurring,
  isSafe,
  respTimestamp,
  adminName,
  userAadObjId,
  resuserid,
  resusername,
  type,
) => {
  try {
    let sql = "",
      resp = 0,
      userRespValue = null,
      isMarkedByAdmin = null,
      adminAadObjId = null;
    if (isSafe === "false") {
      respTimestamp = null;
      adminName = null;
    } else {
      userRespValue = 1;
      resp = 1;
      respTimestamp = `'${respTimestamp}'`;
      adminName = `'${adminName}'`;
      isMarkedByAdmin = 1;
      adminAadObjId = `'${userAadObjId}'`;
    }
    if (isRecurring) {
      sql = `update MSTeamsMemberResponsesRecurr set response = ${resp} , response_value = ${userRespValue}, timestamp = ${respTimestamp},
      is_marked_by_admin = ${isMarkedByAdmin}, admin_aadObjId = ${adminAadObjId}, admin_name = ${adminName}
      where id = ${respId}
      and convert(datetime, runAt) = (select convert(datetime, LAST_RUN_AT) from MSTEAMS_SUB_EVENT mse
        inner join MSTeamsMemberResponses m on m.inc_id = mse.INC_ID
        inner join MSTeamsMemberResponsesRecurr r on r.memberResponsesId = m.id
        where r.id = ${respId})`;
    } else {
      sql = `update MSTeamsMemberResponses set response = ${resp} , response_value = ${userRespValue}, timestamp = ${respTimestamp},
      is_marked_by_admin = ${isMarkedByAdmin}, admin_aadObjId = ${adminAadObjId}, admin_name = ${adminName} where id = ${respId}`;
    }

    const batchQuery = `
  INSERT INTO MessageActivityLog (
    UserId,
    MessageSentVia,
    RecipientContact,
    IncidentId,
    DeliveryStatus,
    MessageType,
    MessageContent,
    UserResponse,
    FailureReason,
    EventDateTime,
    LogEntryCreatedAt,
    is_marked_by_admin,
    marked_by_user_id
  )
  SELECT 
    (SELECT TOP 1 user_aadobject_id 
     FROM MSTeamsTeamsUsers 
     WHERE user_id = '${resuserid}'),
    'TEAMS',
    '',
    (SELECT TOP 1 inc_id 
     FROM MSTeamsMemberResponses 
     WHERE id = ${respId}),
    'SAVE_BY_ADMIN',
    '',
    '',
    'I am safe',
    '',
    GETDATE(),
    GETDATE(),
    1,
    '${userAadObjId}';
`;

    await pool
      .request()
      .query(batchQuery)
      .then((res) => {
        UserSendLogQuery = [];
      });

    const result = await db.updateDataIntoDB(sql, userAadObjId);
    return result?.rowsAffected?.length > 0;
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in updateSafetyCheckStatus respId=" +
        respId +
        " isRecurring=" +
        isRecurring +
        " isSafe=" +
        isSafe +
        " respTimestamp=" +
        respTimestamp,
    );
  }
  return false;
};

const updateSafetyCheckStatusViaSMSLink = async (
  incId,
  resp,
  user_aadobject_id,
  team_id,
  viaSMS = "SMS",
  runat = null,
) => {
  try {
    let sql = "";
    if (
      runat != null &&
      runat != "" &&
      runat != "undefined" &&
      runat != "null"
    ) {
      sql = `update MSTeamsMemberResponsesRecurr set response = 1 , response_value = ${resp}, timestamp = '${formatedDate(
        "yyyy-MM-dd hh:mm:ss",
        new Date(),
      )}'
      , response_via = '${
        viaSMS == "SMS"
          ? "SMS"
          : viaSMS == "Email"
            ? "Email"
            : viaSMS == "VoiceCall"
              ? "VoiceCall"
              : viaSMS == "Mobile"
                ? "Mobile"
                : "whatsapp"
      }' 
       where runat = '${runat}' and 
      memberResponsesId = (select memberResponsesId from MSTeamsMemberResponsesRecurr where memberResponsesId in 
      (select id from MSTeamsMemberResponses where inc_id = ${incId} and 
      (user_id = (select top 1 USER_ID from MSTeamsTeamsUsers where user_aadobject_id = '${user_aadobject_id}' and team_id = '${team_id}')or user_id='${user_aadobject_id}')))
      and convert(datetime, runat) = (select convert(datetime, LAST_RUN_AT) from MSTEAMS_SUB_EVENT where INC_ID = ${incId})`;
    } else {
      sql = `update MSTeamsMemberResponses set response = 1 , response_value = ${resp}, timestamp = '${formatedDate(
        "yyyy-MM-dd hh:mm:ss",
        new Date(),
      )}', response_via = '${
        viaSMS == "SMS"
          ? "SMS"
          : viaSMS == "Email"
            ? "Email"
            : viaSMS == "VoiceCall"
              ? "VoiceCall"
              : "whatsapp"
      }'
      where inc_id = ${incId} and (user_id = (select top 1 USER_ID from MSTeamsTeamsUsers where user_aadobject_id = '${user_aadobject_id}'
      and team_id = '${team_id}') or user_id='${user_aadobject_id}')`;
    }
    const result = await db.updateDataIntoDB(sql, user_aadobject_id);
    return result?.rowsAffected?.length > 0;
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      user_aadobject_id,
      "error in updateSafetyCheckStatusViaSMSLink incId=" +
        incId +
        " response=" +
        resp +
        " respTimestamp=" +
        new Date().toString(),
    );
  }
  return false;
};

const saveSMSlogs = async (
  userid,
  status,
  SMS_TEXT,
  RAW_DATA,
  sid = null,
  error = null,
  eventid = "",
) => {
  try {
    const recurrRespQuery = `insert into MSTeamsSMSlogs(usr_id, status, sms_text, raw_data,TWILIO_ID,ERROR_DETAILS,EVENT_ID) 
          values('${userid}', '${status}', '${SMS_TEXT.replaceAll(
            "'",
            "''",
          )}', '${RAW_DATA}', '${sid ? sid.replaceAll("'", "''") : sid}', '${
            error ? error.replaceAll("'", "''") : error
          }','${eventid}')`;
    pool = await getActivePoolPromise();
    //console.log("insert query => ", recurrRespQuery);
    await pool.request().query(recurrRespQuery);
  } catch (err) {
    console.log();
  }
};
const saveAllTypelogs = async (
  USER_ID,
  USER_NAME,
  IS_FROM,
  PHONE_NUMBER,
  INCIDENT_ID,
  DELIVERY_STATUS,
  MESSAGE_TYPE,
  ACTION_TYPE,
  MESSAGE_CONTENT,
  INTERACTION_VALUE,
  ERROR_MESSAGE,
) => {
  try {
    const recurrRespQuery = `INSERT INTO MessageActivityLog (
    USER_ID,
    USER_NAME,
    IS_FROM,
    PHONE_NUMBER,
    INCIDENT_ID,
    DELIVERY_STATUS,
    MESSAGE_TYPE,
    ACTION_TYPE,
    MESSAGE_CONTENT,
    INTERACTION_VALUE,
    ERROR_MESSAGE,
    ACTION_TIME
)
          values('${USER_ID}', '${USER_NAME}', '${IS_FROM}', '${PHONE_NUMBER}', '${INCIDENT_ID}', '${DELIVERY_STATUS}','${MESSAGE_TYPE}','${ACTION_TYPE}','${MESSAGE_CONTENT}','${INTERACTION_VALUE}','${ERROR_MESSAGE}', GETDATE())`;
    pool = await getActivePoolPromise();
    //console.log("insert query => ", recurrRespQuery);
    await pool.request().query(recurrRespQuery);
  } catch (err) {
    console.log();
  }
};
// Buffered bulk insert for MessageActivityLog
// Optimized for high-volume Teams sends (1000+ users)

let UserSendLogQuery = [];
let isUserSendLogFlushInProgress = false;
let userSendLogFlushTimer = null;

const USER_SEND_LOG_FLUSH_MAX_ROWS = 200;
const USER_SEND_LOG_FLUSH_MAX_DELAY_MS = 1000;

const escapeSqlString = (value) => {
  if (value === null || value === undefined) return "";
  return String(value).replaceAll("'", "''");
};

const flushUserSendLogQueryBuffer = async () => {
  try {
    // Prevent parallel flushes
    if (isUserSendLogFlushInProgress) return;

    // Nothing to flush
    if (!UserSendLogQuery || UserSendLogQuery.length === 0) return;

    isUserSendLogFlushInProgress = true;

    // Take snapshot
    const bufferToFlush = [...UserSendLogQuery];

    // Clear main buffer immediately
    UserSendLogQuery = [];

    const valuesString = bufferToFlush
      .map(
        (log) =>
          `(
            '${escapeSqlString(log.USER_ID)}',
            '${escapeSqlString(log.IS_FROM)}',
            '${escapeSqlString(log.PHONE_NUMBER)}',
            '${escapeSqlString(log.INCIDENT_ID)}',
            '${escapeSqlString(log.DELIVERY_STATUS)}',
            '${escapeSqlString(log.MESSAGE_TYPE)}',
            '${escapeSqlString(log.MESSAGE_CONTENT)}',
            '${escapeSqlString(log.INTERACTION_VALUE)}',
            '${escapeSqlString(log.ERROR_MESSAGE)}',
            '${escapeSqlString(log.EventDateTime)}',
            GETDATE(),
            '${escapeSqlString(log.NOTIFICATION_CHARGES)}'
          )`,
      )
      .join(",");

    const batchQuery = `
      INSERT INTO MessageActivityLog (
        UserId,
        MessageSentVia,
        RecipientContact,
        IncidentId,
        DeliveryStatus,
        MessageType,
        MessageContent,
        UserResponse,
        FailureReason,
        EventDateTime,
        LogEntryCreatedAt,
        NOTIFICATION_CHARGES
      )
      VALUES ${valuesString};
    `;

    const pool = await getActivePoolPromise();

    // NON-BLOCKING DB write
    pool
      .request()
      .query(batchQuery)
      .catch((err) => {
        console.error("Error flushing saveAllTypeQuerylogs buffer:", err);

        // Re-queue failed logs
        UserSendLogQuery = [...bufferToFlush, ...UserSendLogQuery];
      });
  } catch (err) {
    console.error("Error in flushUserSendLogQueryBuffer:", err);
  } finally {
    isUserSendLogFlushInProgress = false;

    // Continue flushing remaining logs immediately
    if (UserSendLogQuery.length > 0) {
      setTimeout(() => {
        flushUserSendLogQueryBuffer();
      }, 100);
    }
  }
};

const saveAllTypeQuerylogs = (
  USER_ID,
  USER_NAME,
  IS_FROM,
  PHONE_NUMBER,
  INCIDENT_ID,
  DELIVERY_STATUS,
  MESSAGE_TYPE,
  ACTION_TYPE,
  MESSAGE_CONTENT,
  INTERACTION_VALUE,
  ERROR_MESSAGE,
  NOTIFICATION_CHARGES = "",
) => {
  try {
    // Push into memory buffer
    UserSendLogQuery.push({
      USER_ID,
      USER_NAME,
      IS_FROM,
      PHONE_NUMBER,
      INCIDENT_ID,
      DELIVERY_STATUS,
      MESSAGE_TYPE,
      ACTION_TYPE,
      MESSAGE_CONTENT,
      INTERACTION_VALUE,
      ERROR_MESSAGE,
      EventDateTime: new Date().toISOString().slice(0, -1),
      NOTIFICATION_CHARGES,
    });

    // Flush immediately if threshold reached
    if (UserSendLogQuery.length >= USER_SEND_LOG_FLUSH_MAX_ROWS) {
      if (userSendLogFlushTimer) {
        clearTimeout(userSendLogFlushTimer);
        userSendLogFlushTimer = null;
      }

      // FIRE AND FORGET
      flushUserSendLogQueryBuffer();

      return;
    }

    // Schedule delayed flush
    if (!userSendLogFlushTimer) {
      userSendLogFlushTimer = setTimeout(() => {
        userSendLogFlushTimer = null;

        // FIRE AND FORGET
        flushUserSendLogQueryBuffer();
      }, USER_SEND_LOG_FLUSH_MAX_DELAY_MS);
    }
  } catch (err) {
    console.error("Error in saveAllTypeQuerylogs:", err);
  }
};
const updateCommentViaSMSLink = async (userId, incId, comment) => {
  try {
    const recurrRespQuery = `update MSTeamsMemberResponses set comment = '${comment}' where inc_id = ${incId} and user_id = 
  (select user_id from MSTeamsTeamsUsers where user_aadobject_id = '${userId}' 
  and team_id = (select team_id from MSTeamsIncidents where id = ${incId}))`;
    pool = await getActivePoolPromise();
    //console.log("insert query => ", recurrRespQuery);
    await pool.request().query(recurrRespQuery);
  } catch (err) {
    console.log();
  }
};

const updateSentSMSCount = async (tenant_id, counter) => {
  try {
    const recurrRespQuery = `update MSTeamsInstallationDetails set sent_sms_count = ${counter}
where user_tenant_id = '${tenant_id}'`;

    //console.log("insert query => ", recurrRespQuery);
    await pool.request().query(recurrRespQuery);
  } catch (err) {
    console.log();
  }
};

const updateSentVoiceCallCount = async (tenant_id, counter) => {
  try {
    const recurrRespQuery = `update MSTeamsInstallationDetails set SENT_VOICE_CALL_COUNT = ${counter}
where user_tenant_id = '${tenant_id}'`;

    await pool.request().query(recurrRespQuery);
  } catch (err) {
    console.log();
  }
};

const updateSentWhatsappCount = async (tenant_id, counter) => {
  try {
    const recurrRespQuery = `update MSTeamsInstallationDetails set SENT_WHATSAPP_COUNT = ${counter}
where user_tenant_id = '${tenant_id}'`;

    await pool.request().query(recurrRespQuery);
  } catch (err) {
    console.log();
  }
};

const parsePhoneSourceFromIntegrationConfig = (raw) => {
  try {
    if (raw == null) return null;
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const source = parsed?.phone?.source;
    if (source === "office365" || source === "spreadsheet") return source;
    return null;
  } catch {
    return null;
  }
};

const getUsersForPhoneExport = async (tenantId) => {
  try {
    const pool = await getActivePoolPromise();
    const result = await pool
      .request()
      .input("tenantId", sql.NVarChar, tenantId).query(`
        WITH ranked AS (
          SELECT
            user_name,
            email,
            user_aadobject_id,
            PHONE_NUMBER,
            ROW_NUMBER() OVER (
              PARTITION BY user_aadobject_id
              ORDER BY id
            ) AS rn
          FROM MSTeamsTeamsUsers
          WHERE tenantid = @tenantId AND hasLicense = 1
        )
        SELECT
          user_name AS userName,
          email,
          user_aadobject_id AS userAadObjId,
          PHONE_NUMBER AS phoneNumber
        FROM ranked
        WHERE rn = 1
        ORDER BY user_name
      `);
    return result.recordset || [];
  } catch (err) {
    processSafetyBotError(
      err,
      tenantId,
      "",
      "",
      "error in getUsersForPhoneExport",
    );
    return [];
  }
};

const getUserPhonesFromDb = async (tenantId, userAadObjIds = []) => {
  try {
    if (
      !tenantId ||
      !Array.isArray(userAadObjIds) ||
      userAadObjIds.length === 0
    ) {
      return [];
    }

    const pool = await getActivePoolPromise();
    const request = pool.request().input("tenantId", sql.NVarChar, tenantId);
    const placeholders = userAadObjIds.map((id, index) => {
      const paramName = `aadId${index}`;
      request.input(paramName, sql.NVarChar, id);
      return `@${paramName}`;
    });

    const result = await request.query(`
      SELECT
        user_aadobject_id AS id,
        MAX(user_name) AS displayName,
        MAX(PHONE_NUMBER) AS PHONE_NUMBER
      FROM MSTeamsTeamsUsers
      WHERE tenantid = @tenantId
        AND user_aadobject_id IN (${placeholders.join(", ")})
      GROUP BY user_aadobject_id
    `);

    return (result.recordset || []).map((row) => {
      const phone = row.PHONE_NUMBER ? String(row.PHONE_NUMBER).trim() : "";
      const validation = validatePhoneNumber(phone);
      const normalizedPhone = validation.valid ? validation.normalized : phone;
      return {
        id: row.id,
        displayName: row.displayName,
        mobilePhone: normalizedPhone,
        businessPhones: normalizedPhone ? [normalizedPhone] : [],
      };
    });
  } catch (err) {
    processSafetyBotError(
      err,
      tenantId,
      "",
      "",
      "error in getUserPhonesFromDb",
    );
    return [];
  }
};

const buildTenantUserPhoneLookup = async (tenantId) => {
  const pool = await getActivePoolPromise();
  const result = await pool.request().input("tenantId", sql.NVarChar, tenantId)
    .query(`
      SELECT DISTINCT user_aadobject_id, email
      FROM MSTeamsTeamsUsers
      WHERE tenantid = @tenantId AND hasLicense = 1
    `);

  const byEmail = new Map();
  const byAadId = new Map();
  for (const row of result.recordset || []) {
    const aadId = String(row.user_aadobject_id || "").trim();
    const email = String(row.email || "")
      .trim()
      .toLowerCase();
    if (aadId) byAadId.set(aadId.toLowerCase(), aadId);
    if (email && aadId) byEmail.set(email, aadId);
  }
  return { byEmail, byAadId };
};

const PHONE_IMPORT_DB_BATCH_SIZE = 100;

const extractUpdatedRowCount = (result) => {
  for (const recordset of result.recordsets || []) {
    const row = recordset?.[0];
    if (row && row.updatedCount != null) {
      return Number(row.updatedCount) || 0;
    }
  }
  return Number(result.recordset?.[0]?.updatedCount || 0);
};

const bulkUpdateUserPhones = async (pool, tenantId, updates) => {
  if (!updates.length) {
    return 0;
  }

  let totalUpdated = 0;

  for (let i = 0; i < updates.length; i += PHONE_IMPORT_DB_BATCH_SIZE) {
    const batch = updates.slice(i, i + PHONE_IMPORT_DB_BATCH_SIZE);
    const request = pool.request();
    request.input("tenantId", sql.NVarChar, tenantId);

    const sourceSelects = batch.map((item, idx) => {
      request.input(`aad${idx}`, sql.NVarChar(64), item.aadId);
      request.input(`phone${idx}`, sql.NVarChar(50), item.phoneNumber);
      return `SELECT @aad${idx} AS user_aadobject_id, @phone${idx} AS phone_number`;
    });

    const result = await request.query(`
      UPDATE u
      SET u.PHONE_NUMBER = src.phone_number
      FROM MSTeamsTeamsUsers u
      INNER JOIN (
        ${sourceSelects.join(" UNION ALL ")}
      ) AS src ON u.user_aadobject_id = src.user_aadobject_id
      WHERE u.tenantid = @tenantId;

      SELECT @@ROWCOUNT AS updatedCount;
    `);

    totalUpdated += extractUpdatedRowCount(result);
  }

  return totalUpdated;
};

const importUserPhones = async (tenantId, rows = []) => {
  const summary = {
    updated: 0,
    cleared: 0,
    notFound: 0,
    invalid: 0,
    errors: [],
  };

  if (!tenantId || !Array.isArray(rows) || rows.length === 0) {
    return summary;
  }

  try {
    const { byEmail, byAadId } = await buildTenantUserPhoneLookup(tenantId);
    const updatesByAadId = new Map();

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex];
      const rowNumber = rowIndex + 1;
      const email = String(row?.email || "")
        .trim()
        .toLowerCase();
      const userAadObjId = String(
        row?.userAadObjId || row?.user_aadobject_id || "",
      ).trim();
      const phoneRaw = row?.phoneNumber ?? row?.phone ?? "";

      let matchedAadId = null;
      if (email && byEmail.has(email)) {
        matchedAadId = byEmail.get(email);
      } else if (userAadObjId) {
        const normalizedAad = userAadObjId.toLowerCase();
        if (byAadId.has(normalizedAad)) {
          matchedAadId = byAadId.get(normalizedAad);
        }
      }

      if (!matchedAadId) {
        summary.notFound += 1;
        if (summary.errors.length < 100) {
          summary.errors.push({
            row: rowNumber,
            email: row?.email || "",
            userAadObjId,
            error: "User not found in tenant",
          });
        }
        continue;
      }

      if (isPhoneNumberEmpty(phoneRaw)) {
        continue;
      }

      const validation = validatePhoneNumber(phoneRaw);
      if (!validation.valid) {
        summary.invalid += 1;
        if (summary.errors.length < 100) {
          summary.errors.push({
            row: rowNumber,
            email: row?.email || "",
            userAadObjId: matchedAadId,
            error: validation.error,
          });
        }
        continue;
      }

      updatesByAadId.set(matchedAadId.toLowerCase(), {
        aadId: matchedAadId,
        phoneNumber: validation.normalized,
      });
    }

    const updates = Array.from(updatesByAadId.values());
    if (updates.length > 0) {
      const pool = await getActivePoolPromise();
      summary.updated = await bulkUpdateUserPhones(pool, tenantId, updates);
    }
  } catch (err) {
    processSafetyBotError(err, tenantId, "", "", "error in importUserPhones");
    throw err;
  }

  return summary;
};

module.exports = {
  saveInc,
  deleteInc,
  deleteOccurrence,
  addMembersIntoIncData,
  updateIncResponseData,
  updateIncResponseComment,
  getAllInc,
  getInc,
  saveRecurrInc,
  saveRecurrSubEventInc,
  getCompanyData,
  addMemberResponseDetails,
  getLastRunAt,
  areRunAtEqual,
  getRecurringOccurrences,
  getRecurringOccurrencesBatch,
  getIncByOccurrenceRunAt,
  getIncGuidance,
  verifyDuplicateInc,
  getAllIncByTeamId,
  getAllIncByTenantId,
  getIncByTenantId,
  getTeamInfoByTenantId,
  getMessageActivityLogByIncidentId,
  saveIncResponseSelectedUsers,
  saveIncResponseUserTS,
  getIncResponseSelectedUsersList,
  getIncResponseUserTS,
  getRecurrenceMembersResponse,
  updateIncStatus,
  getIncStatus,
  getAllIncByUserId,
  getAdmins,
  addComment,
  updateSosStatus,
  getAssistanceData,
  getAllUserAssistanceData,
  getUserTenantDetails,
  saveServiceUrl,
  getAllTeamsIdByTenantId,
  updateUserInfoFlag,
  getAllTeamMembersByTeamId,
  getAllTeamMembersByUserAadObjId,
  getTeamIdByUserAadObjId,
  getUserInfo,
  createNewInc,
  getUserTeamInfo,
  getUserTeamInfoData,
  getFilterData,
  getManualLocations,
  saveManualLocations,
  deleteManualLocation,
  bulkUpdateMSTeamsTeamsUserProfiles,
  syncOffice365Locations,
  getSuperUsersByTeamId,
  getCreateIncidentUsersByTeamId,
  isWelcomeMessageSend,
  getUserInfoByUserAadObjId,
  getIncResponseMembers,
  getIncSelectedMembers,
  updateMessageDeliveredStatus,
  addError,
  hasValidLicense,
  updateSubscriptionType,
  updateBeforeMessageSentFlag,
  updateAfterExpiryMessageSentFlag,
  updateSubscriptionTypeToTypeOne,
  updateSubcriptionProcessFlag,
  getAllCompanyData,
  updateDataIntoDB,
  isBotInstalledInTeam,
  updateConversationId,
  getRequiredDataToSendMessage,
  getSafetyCheckProgress,
  updateConversationIdAsync,
  getIncDataToCopyInc,
  getIncResponseSelectedChannelList,
  getNAReapSelectedTeams,
  getMembersCountForSubscriptionType1,
  updateSafetyCheckStatus,
  getTemplateList,
  getenablecheck,
  getSendSMS,
  setSendSMS,
  setfields,
  SavesmsInfoDisplay,
  deleteSOSResponder,
  saveSOSResponder,
  saveFilterChecked,
  saveSafetyCheckFilter,
  getSavedSafetyCheckFilters,
  deleteSavedSafetyCheckFilter,
  manageColumns,
  setSendWhatsapp,
  setSendEmail,
  updateLastAccessDateTime,
  setavailableforapp,
  saveRefreshToken,
  saveAppPermission,
  safteyvisiterresponseupdate,
  updatepostSentPostInstallationFlag,
  updateremaindercounter,
  updateRecurrremaindercounter,
  getremaindercheck,
  updateSafetyCheckStatusViaSMSLink,
  saveSMSlogs,
  updateSentSMSCount,
  updateSentVoiceCallCount,
  updateSentWhatsappCount,
  updateCommentViaSMSLink,
  getEmergencyContacts,
  getAdminsOrEmergencyContacts,
  pickSosContactIds,
  getSystemSosAdmins,
  getEmergencyContactsList,
  getUserInfoByTeamId,
  saveAllTypelogs,
  saveAllTypeQuerylogs,
  SosNotificationFor,
  setSuperAdmin,
  getUserLanguageIdByAadObjId,
  setLanguagePreference,
  setDynamicLocation,
  getSosBeforeAcknowledgementSettings,
  updateSosBeforeAcknowledgementReminder,
  shouldNotifyInitiatorBeforeAcknowledgement,
  getSosAfterAcknowledgementSettings,
  updateSosAfterAcknowledgementReminder,
  updateSosAfterAcknowledgementResponse,
  getAllSosResponders,
  followUpIncidentNotificationFor,
  IncidentMessagesNotificationFor,
  SaveAiTotalToken,
  getUsersForPhoneExport,
  getUserPhonesFromDb,
  importUserPhones,
  parsePhoneSourceFromIntegrationConfig,
};

const { getActivePoolPromise } = require("./dbContext");
const db = require("../db");
const Company = require("../models/Company");
const repos = require("./repos");
const { tenantRepo, tenantUserRepo, teamRepo, accessRepo } = repos;
const { sql, q, one, json } = require("./repos/sql");

const nv = (v) => ({ type: sql.NVarChar(256), value: v == null || v === "" ? null : String(v) });
const nvMax = (v) => ({ type: sql.NVarChar(sql.MAX), value: v == null ? null : String(v) });
const normTeamId = (t) => (t && t !== "null" && t !== "NULL" && t !== "undefined" ? t : null);

/** Tenant where the user is installer/admin (and, with teamId, the team's tenant). Null if none. */
const adminTenantOf = async (aad, teamId) => {
  const r = await one(
    `SELECT TOP 1 a.TenantId FROM dbo.TenantAdmin a
     JOIN dbo.TenantUser u ON u.TenantUserId = a.TenantUserId
     JOIN dbo.Tenant t ON t.TenantId = a.TenantId
     WHERE u.AadObjectId = @aad AND t.Status <> 'Uninstalled'
       AND (@teamId IS NULL OR a.TenantId = (SELECT TenantId FROM dbo.Team WHERE TeamId = @teamId))
     ORDER BY CASE a.Role WHEN 'Owner' THEN 0 ELSE 1 END`,
    { aad: nv(aad), teamId: nv(normTeamId(teamId)) },
    "dbOperations.adminTenantOf",
  );
  return r?.TenantId || null;
};

const { processSafetyBotError } = require("../models/processError");
const { sendProactiveMessaageToUser } = require("../api/apiMethods");

/** SQL Server requires N-prefixed literals for Unicode (Korean, etc.). */
function toSqlNVarChar(value) {
  if (value == null || value === undefined) return "NULL";
  return `N'${String(value).replace(/'/g, "''")}'`;
}

const parseCompanyData = (result) => {
  let parsedCompanyObj = {};
  // console.log("result >>", result);
  try {
    if (result != undefined && result.length > 0) {
      let resultObj;
      if (result.length > 1) {
        for (i = 0; i < result.length; i++) {
          if (result[i].team_id != "") {
            resultObj = result[i];
          } else {
            resultObj = result[i];
          }
        }
      } else {
        resultObj = result[0];
      }

      // return empty array if value of super_users is ''
      let superUsers = resultObj?.super_users
        ?.split(",")
        .filter((word) => /\w/.test(word));

      resultObj = {
        ...resultObj,
        super_users: superUsers,
      };

      parsedCompanyObj = new Company(resultObj);
    }
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in parseCompanyData result=" + JSON.stringify(result),
    );
  }

  return parsedCompanyObj;
};

const isAdminUser = async (userObjId, teamid) => {
  try {
    return !!(await adminTenantOf(userObjId, teamid));
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, "", "", userObjId, "error in isAdminUser userObjId=" + userObjId);
  }
};

const isWhoCanCreateIncident = async (userObjId, teamid) => {
  try {
    const r = await one(
      `SELECT TOP 1 1 AS ok FROM dbo.TenantSetting s JOIN dbo.Tenant t ON t.TenantId = s.TenantId
       WHERE s.WhoCanCreateIncident LIKE '%' + @aad + '%' AND t.Status <> 'Uninstalled'
         AND (@teamId IS NULL OR s.TenantId = (SELECT TenantId FROM dbo.Team WHERE TeamId = @teamId))`,
      { aad: nv(userObjId), teamId: nv(normTeamId(teamid)) },
      "dbOperations.isWhoCanCreateIncident",
    );
    return !!r;
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, "", "", userObjId, "error in isWhoCanCreateIncident userObjId=" + userObjId);
  }
};
const verifyAdminUserForDashboardTab = async (userObjId, teamid = "") => {
  let isAdmin = false;
  let isWhoCanCreateInc = false;
  try {
    isAdmin = await isAdminUser(userObjId, teamid);
    if (!isAdmin) {
      isWhoCanCreateInc = await isWhoCanCreateIncident(userObjId, teamid);
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userObjId,
      "error in verifyAdminUserForDashboardTab userObjId=" + userObjId,
    );
  }
  return {
    isAdmin,
    isWhoCanCreateInc,
  };
};

const getInstallationData = async () => {
  try {
    return await q(
      `SELECT u.BotUserId AS id, u.DisplayName AS name, u.AadObjectId AS objectId, u.DisplayName AS givenName,
              u.Email AS email, u.Email AS userPrincipalName, u.TenantId AS tenantId, 'user' AS userRole,
              u.AadObjectId AS aadObjectId
       FROM dbo.Tenant t JOIN dbo.TenantUser u ON u.TenantId = t.TenantId AND u.AadObjectId = t.InstalledByAadObjectId
       WHERE t.Status <> 'Uninstalled' AND ISNULL(u.Email, '') NOT LIKE '%@M365x%' AND ISNULL(u.DisplayName, '') <> 'MOD Administrator'`,
      {},
      "dbOperations.getInstallationData",
    );
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, "", "", "", "error in getInstallationData");
  }
};

const getCompaniesDataBySuperUserId = async (superUserId, filterByTeamId = false) => {
  try {
    const tenantId = await adminTenantOf(superUserId, null);
    const row = tenantId ? await tenantRepo.getCompany(tenantId) : null;
    if (!row || (filterByTeamId && !row.team_id)) return {};
    return parseCompanyData([row]);
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, "", "", "", "error in getCompaniesDataBySuperUserId superUserId=" + superUserId);
  }
};



const getUserLicenseDetails = async (userAadObjId, teamId = null) => {
  let hasLicense = false,
    isTrialExpired = false,
    previousSubscriptionType = null,
    userName = null,
    userId = null;
  let adminUsrId = null,
    adminUsrName = null,
    teamName = null,
    adminAadObjId = null;
  try {
    teamId = normTeamId(teamId);
    const r = await one(
      `SELECT TOP 1 u.HasLicense AS hasLicense, sub.IsTrialExpired AS isTrialExpired,
              sub.PreviousSubscriptionType AS previousSubscriptionType, u.DisplayName AS user_name, u.BotUserId AS user_id,
              inst.BotUserId AS adminUsrId, inst.DisplayName AS adminUsrName, inst.AadObjectId AS adminAadObjId,
              COALESCE(tm.Name, t.DisplayName) AS teamName
       FROM dbo.TenantUser u
       JOIN dbo.Tenant t ON t.TenantId = u.TenantId AND t.Status <> 'Uninstalled'
       LEFT JOIN dbo.TenantSubscription sub ON sub.TenantId = t.TenantId AND sub.IsCurrent = 1
       LEFT JOIN dbo.TenantUser inst ON inst.TenantId = t.TenantId AND inst.AadObjectId = t.InstalledByAadObjectId
       OUTER APPLY (SELECT TOP 1 x.Name FROM dbo.Team x WHERE x.TenantId = t.TenantId
                      AND (x.TeamId = @teamId OR (@teamId IS NULL AND x.IsBotInstalled = 1))
                    ORDER BY CASE WHEN x.TeamId = @teamId THEN 0 ELSE 1 END, x.InstalledOn) tm
       WHERE u.AadObjectId = @aad AND u.IsActive = 1
         AND (@teamId IS NULL OR EXISTS (SELECT 1 FROM dbo.TeamMember m WHERE m.TeamId = @teamId AND m.TenantUserId = u.TenantUserId))
       ORDER BY u.UpdatedOn DESC`,
      { aad: nv(userAadObjId), teamId: nv(teamId) },
      "dbOperations.getUserLicenseDetails",
    );
    if (r) {
      hasLicense = r.hasLicense === true;
      isTrialExpired = r.isTrialExpired === true;
      previousSubscriptionType = r.previousSubscriptionType;
      userName = r.user_name;
      userId = r.user_id;
      ({ adminUsrId, adminUsrName, teamName, adminAadObjId } = r);
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, userName, userAadObjId, "error in getUserLicenseDetails");
  }
  return {
    hasLicense,
    isTrialExpired,
    previousSubscriptionType,
    userName,
    userId,
    userAadObjId,
    adminUsrId,
    adminUsrName,
    teamName,
    adminAadObjId,
  };
};

const getCompaniesData = async (userObjId, teamId = null, filterByTeamID = false) => {
  try {
    // filterByTeamID: legacy callers pass the TENANT id in "teamId" here.
    if (teamId && filterByTeamID) return parseCompanyData([await tenantRepo.getCompany(teamId)].filter(Boolean));
    teamId = normTeamId(teamId);
    // installer or admin of the team's tenant, else admin of any tenant (legacy super_users fallback)
    const tenantId = (await adminTenantOf(userObjId, teamId)) || (teamId ? await adminTenantOf(userObjId, null) : null);
    if (!tenantId) return {};
    return parseCompanyData([await tenantRepo.getCompany(tenantId, teamId)].filter(Boolean));
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", userObjId, "error in getCompaniesData");
  }
};

const getCompanyDataByTeamId = async (teamId, userAadObjId) => {
  let companyData = null;
  try {
    companyData = parseCompanyData([await tenantRepo.getCompanyByTeam(teamId)].filter(Boolean));
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", userAadObjId, "error in getCompanyDataByTeamId");
  }
  return companyData;
};

const getFilesByIncId = async (IncId, userAadObjId) => {
  let filesData = null;
  try {
    filesData = await q(
      `SELECT IncidentAttachmentId AS ID, IncidentId AS inc_id, FileName AS File_name, FileSize AS File_size, Blob,
              CreatedOn AS LastUpdatedDateTime
       FROM dbo.IncidentAttachment WHERE IncidentId = @incId`,
      { incId: { type: sql.Int, value: Number(IncId) } },
      "dbOperations.getFilesByIncId",
    );
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, "", "", userAadObjId, "error in getFilesByIncId IncId=" + IncId);
  }
  return filesData;
};

const removeTeamMember = async (teamId, userId) => {
  try {
    // userId = Teams bot user id (29:...). The user stays in the tenant; only the team link goes.
    await q(
      `DELETE m FROM dbo.TeamMember m JOIN dbo.TenantUser u ON u.TenantUserId = m.TenantUserId
       WHERE m.TeamId = @teamId AND u.BotUserId = @bot`,
      { teamId: nv(teamId), bot: nv(userId) },
      "dbOperations.removeTeamMember",
    );
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", userId, "error in removeTeamMember");
  }
};

const removeAllTeamMember = async (teamId) => {
  try {
    await q("DELETE FROM dbo.TeamMember WHERE TeamId = @teamId", { teamId: nv(teamId) }, "dbOperations.removeAllTeamMember");
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", null, "error in removeAllTeamMember");
  }
};



const addTeamMember = async (teamId, teamMembers, updateLicense = false, removeOldUsers = false) => {
  // updateLicense is kept for signature parity: seats are always rebalanced (first come, up to UserLimit).
  let isUserInfoSaved = false;
  try {
    const tenantId = teamMembers?.find((m) => m?.tenantId)?.tenantId || (await tenantRepo.getTenantIdByTeam(teamId));
    if (!tenantId) return false;
    const saved = await tenantUserRepo.upsertMembers(tenantId, teamMembers, { source: "TeamRoster" });
    if (teamId && (await teamRepo.getTeam(teamId))) {
      await teamRepo.linkMembers(teamId, saved.map((s) => s.TenantUserId), { replace: !!removeOldUsers });
    }
    await accessRepo.rebalanceSeats(tenantId);
    const users = teamId ? await tenantUserRepo.list(tenantId, { teamIds: [teamId] }) : [];
    isUserInfoSaved = { users: users.map((u) => ({ ...u, team_id: teamId })), isUserInfoSaved: true };
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", "", "error in addTeamMember");
  }
  return isUserInfoSaved;
};

const updateUserLicenseStatus = async (teamId, tenantId, userObjId) => {
  try {
    await accessRepo.rebalanceSeats(tenantId);
  } catch (err) {
    processSafetyBotError(err, teamId, "", userObjId, "error in updateUserLicenseStatus");
  }
};

const sendSetupMessageToAllMembers = async (members, companyDataObj) => {
  let tenantId = companyDataObj?.userTenantId;
  if (!tenantId && companyDataObj?.teamId) {
    try {
      tenantId = await tenantRepo.getTenantIdByTeam(companyDataObj.teamId);
    } catch (_) {}
  }
  if (!tenantId) {
    console.log(
      "sendSetupMessageToAllMembers: missing tenantId, skipping proactive setup messages",
      companyDataObj?.teamId,
    );
    return;
  }

  const installerName = companyDataObj?.userName || "Someone";
  const teamName = companyDataObj.teamName || "your team";

  // Create the Adaptive Card
  const setupCard = {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.4",
    body: [
      {
        type: "TextBlock",
        text: "👋 Hi there!",
        weight: "Bolder",
        size: "Medium",
      },
      {
        type: "TextBlock",
        text: `${installerName} just added the Safety Check app to your team **${teamName}**.`,
        wrap: true,
      },
      {
        type: "TextBlock",
        text: "To get started, click the button below, then select **Add** and **Open**.",
        wrap: true,
      },
      {
        type: "TextBlock",
        text: "This is a quick, one-time step.",
        wrap: true,
      },
    ],
    actions: [
      {
        type: "Action.OpenUrl",
        title: "Get Started",
        url: "https://teams.microsoft.com/l/app/884e521a-dadc-41e9-a8af-fcaa907e783e?source=app-details-dialog",
      },
    ],
  };
  const installerTeamsUserId = companyDataObj?.userId;
  const recipients = Array.isArray(members)
    ? members.filter((m) =>
        installerTeamsUserId ? m.id !== installerTeamsUserId : true,
      )
    : [];

  recipients.forEach(async (member) => {
    const userObj = {
      id: member.id,
      name: member.name,
    };
    await sendProactiveMessaageToUser(
      [userObj],
      setupCard,
      null,
      companyDataObj.serviceUrl,
      tenantId,
      null,
      null,
    );
  });
};

const updateTeamUserSetup = async (userId) => {
  try {
    await q(
      "UPDATE dbo.TenantUser SET SetupCompleted = 1, UpdatedOn = SYSUTCDATETIME() WHERE AadObjectId = @aad",
      { aad: nv(userId) },
      "dbOperations.updateTeamUserSetup",
    );
  } catch (err) {
    processSafetyBotError(err, "", "", userId, "error in updateTeamUserSetup");
  }
};

// The Free subscription (type 1, 10 users) is created once per tenant by tenantRepo.ensureTenant.
const addTypeOneSubscriptionDetails = async () => {};

// Rosters are saved during install now; nothing to flag. Kept for callers.
const updateIsUserInfoSaved = async () => {};

const insertCompanyData = async (companyDataObj, allMembersInfo, conversationType) => {
  const teamId = companyDataObj.teamId == null || companyDataObj.teamId == "" ? "" : companyDataObj.teamId;
  const tenantId = companyDataObj.userTenantId;
  try {
    const installer = {
      aadObjectId: companyDataObj.userObjId,
      id: companyDataObj.userId,
      name: companyDataObj.userName,
      email: companyDataObj.email,
    };
    const isTeam = conversationType !== "personal" && !!teamId;
    await tenantRepo.ensureTenant({
      tenantId,
      serviceUrl: companyDataObj.serviceUrl,
      source: isTeam ? "Team" : "Personal",
      installer,
    });
    const roster = isTeam && Array.isArray(allMembersInfo) ? allMembersInfo : [];
    const hasInstaller = roster.some((m) => (m.aadObjectId ?? m.objectId) === installer.aadObjectId);
    const saved = await tenantUserRepo.upsertMembers(tenantId, hasInstaller ? roster : [...roster, installer], {
      source: isTeam ? "TeamRoster" : "Personal",
      personalInstall: !isTeam,
    });
    const installerRow = saved.find((s) => s.AadObjectId === installer.aadObjectId);
    if (installerRow) await accessRepo.addOwner(tenantId, installerRow.TenantUserId, installer.aadObjectId);

    if (isTeam) {
      await teamRepo.upsertInstalled({
        teamId,
        tenantId,
        name: companyDataObj.teamName,
        channelId: companyDataObj.channelId,
        channelName: companyDataObj.channelName,
        serviceUrl: companyDataObj.serviceUrl,
        installedByAad: installer.aadObjectId,
      });
      await teamRepo.linkMembers(
        teamId,
        saved.filter((s) => s.AadObjectId !== installer.aadObjectId || hasInstaller).map((s) => s.TenantUserId),
        { replace: true },
      );
    }
    await accessRepo.rebalanceSeats(tenantId);

    if (isTeam && roster.length > 0) {
      const done = new Set(
        (await tenantUserRepo.list(tenantId, { teamIds: [teamId] })).filter((u) => u.SETUPCOMPLETED).map((u) => u.user_id),
      );
      const pending = roster.filter((m) => !done.has(m.id) && m?.id !== companyDataObj.userId);
      await sendSetupMessageToAllMembers(pending, companyDataObj);
    }

    const row = await tenantRepo.getCompany(tenantId, teamId || null);
    return row ? parseCompanyData([row]) : null;
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      companyDataObj.userObjId,
      "error in insertCompanyData companyDataObj=" + JSON.stringify(companyDataObj),
    );
  }
};

/** Bot removed from a team: unlink the team; the tenant stays installed while other installs remain. */
const deleteCompanyDataByuserAadObjId = async (userObjId, teamId) => {
  try {
    const tenantId = await teamRepo.markUninstalled(teamId, userObjId);
    if (tenantId) await tenantRepo.refreshInstallStatus(tenantId, userObjId);
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", userObjId, "error in deleteCompanyDataByuserAadObjId ");
  }
};

/**
 * Team deleted. Legacy deleted the team's incidents, settings and SOS rules; these are tenant-level
 * now and stay. Only the team is unlinked. The subscription is kept (Marketplace owns its lifecycle).
 */
const deleteCompanyData = async (teamId, userObjId) => {
  let isDelete = false;
  try {
    const tenantId = await teamRepo.markUninstalled(teamId, userObjId);
    if (tenantId) await tenantRepo.refreshInstallStatus(tenantId, userObjId);
    isDelete = true;
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", userObjId, "error in deleteCompanyData");
  }
  return isDelete;
};

const updateSuperUserData = async (userId, teamId, selectedUserStr = "") => {
  let isUpdated = false;
  try {
    const tenantId = await tenantRepo.getTenantIdByTeam(teamId);
    if (tenantId) {
      await accessRepo.setAdmins(tenantId, selectedUserStr, userId);
      isUpdated = true;
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", userId, "error in updateSuperUserData selectedUserStr=" + selectedUserStr);
  }
  return isUpdated;
};

const updateSuperUserDataByUserAadObjId = async (
  userId,
  teamId,
  selectedUserStr = "",
  EnableSafetycheckForVisitors,
  SafetycheckForVisitorsQuestion1,
  SafetycheckForVisitorsQuestion2,
  SafetycheckForVisitorsQuestion3,
  emergencyContactsStr,
  iscreateIncidentUser,
  EnableSOSFollowUps,
  SOSFollowUpCount,
  SOSFollowUpInterval,
  NotifyInitiatorIfNoResponse,
  SOSFollowUpCountSection2,
  SOSFollowUpIntervalSection2,
  NotifyAllRespondersIfNoResponse,
  SOSInitiatorMessage,
  SOSAllRespondersMessage,
  enableSOSFollowUpsSection2,
  integrationPanelDraft,
  AllowUsersToSendSosRequest,
) => {
  let isUpdated = false;
  try {
    // legacy: the caller must be the installer or an admin of the team's tenant
    const tenantId = await adminTenantOf(userId, teamId);
    if (!tenantId) return false;
    const num = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
    await tenantRepo.updateSettings(
      tenantId,
      {
        WHO_CAN_CREATE_INCIDENT: iscreateIncidentUser ?? null,
        EnableSafetycheckForVisitors: EnableSafetycheckForVisitors ? 1 : 0,
        SafetycheckForVisitorsQuestion1: SafetycheckForVisitorsQuestion1 ?? null,
        SafetycheckForVisitorsQuestion2: SafetycheckForVisitorsQuestion2 ?? null,
        SafetycheckForVisitorsQuestion3: SafetycheckForVisitorsQuestion3 ?? null,
        EMERGENCY_CONTACTS: emergencyContactsStr ?? null,
        IsReminderEnabledBeforeAcknowledgement: EnableSOSFollowUps ? 1 : 0,
        MaxReminderCountBeforeAcknowledgement: num(SOSFollowUpCount),
        ReminderIntervalMinutesBeforeAcknowledgement: num(SOSFollowUpInterval),
        NotifyInitiatorIfNoResponseBeforeAcknowledgement: NotifyInitiatorIfNoResponse ? 1 : 0,
        NotifyNoResponseBeforeAcknowledgementMessage: SOSInitiatorMessage ?? null,
        IsReminderEnabledAfterAcknowledgement: enableSOSFollowUpsSection2 ? 1 : 0,
        MaxReminderCountAfterAcknowledgement: num(SOSFollowUpCountSection2),
        ReminderIntervalMinutesAfterAcknowledgement: num(SOSFollowUpIntervalSection2),
        NotifyInitiatorAndResponderIfNoResponseAfterAcknowledgement: NotifyAllRespondersIfNoResponse ? 1 : 0,
        NotifyNoResponseAfterAcknowledgementMessage: SOSAllRespondersMessage ?? null,
        INTEGRATION_CONFIGURE: integrationPanelDraft ?? null,
        SHOW_SOS_BUTTON: AllowUsersToSendSosRequest ? 1 : 0,
      },
      userId,
    );
    await accessRepo.setAdmins(tenantId, selectedUserStr, userId);
    isUpdated = true;
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", userId, "error in updateSuperUserDataByUserAadObjId");
  }
  return isUpdated;
};

/** Teams channels that get the "not responded" summary (TenantAlertChannel). */
const saveNARespSelectedTeams = async (cuurteamId, selectedTeams, userAadObjId) => {
  try {
    const tenantId = await tenantRepo.getTenantIdByTeam(cuurteamId);
    if (!tenantId) return;
    // legacy row shape: teamId = selected team, channelId/channelName = its channel
    const rows = (selectedTeams || []).map((t) => ({ teamId: t.teamId, channelId: t.channelId, channelName: t.channelName }));
    await q(
      `DELETE FROM dbo.TenantAlertChannel WHERE TenantId = @tenantId;
       INSERT INTO dbo.TenantAlertChannel (TenantId, TeamId, ChannelId, ChannelName)
       SELECT @tenantId, j.teamId, j.channelId, j.channelName
       FROM OPENJSON(@rows) WITH (teamId nvarchar(256), channelId nvarchar(256), channelName nvarchar(256)) j
       WHERE j.channelId IS NOT NULL
         AND EXISTS (SELECT 1 FROM dbo.Team t WHERE t.TeamId = j.teamId AND t.TenantId = @tenantId);`,
      { tenantId: nv(tenantId), rows: json(rows) },
      "dbOperations.saveNARespSelectedTeams",
    );
  } catch (err) {
    processSafetyBotError(err, cuurteamId, "", userAadObjId, "error in saveNARespSelectedTeams selectedTeams=" + JSON.stringify(selectedTeams));
  }
};

const updateCompanyData = async (userId, teamId, teamName = "") => {
  // Legacy moved a personal install row onto a team. Team installs now go through insertCompanyData.
  try {
    if (teamId && teamName) await teamRepo.rename(teamId, teamName);
  } catch (err) {
    console.log(err);
  }
};

const addFeedbackData = async (feedbackDataObj) => {
  try {
    const { userId, teamId, userEmail, feedbackContent } = feedbackDataObj || {};
    const tenantId = teamId ? await tenantRepo.getTenantIdByTeam(teamId) : null;
    return await one(
      `INSERT INTO dbo.Feedback (TenantId, BotUserId, OriginTeamId, Email, Content)
       OUTPUT inserted.FeedbackId AS id VALUES (@tenantId, @bot, @teamId, @email, @content)`,
      { tenantId: nv(tenantId), bot: nv(userId), teamId: nv(teamId), email: nv(userEmail), content: nvMax(feedbackContent) },
      "dbOperations.addFeedbackData",
    );
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, "", "", "", "error in addFeedbackData");
  }
};

const saveLog = async (sqlLog) => {
  try {
    pool = await getActivePoolPromise();
    //console.log("Sql log >> ", sqlLog);
    const result = await pool.request().query(sqlLog);
  } catch (err) {
    console.log(err);
  }
};

/**
 * Legacy returned install rows (one per team). Now: one row per installed team of the tenant.
 * filter: legacy SQL fragments; "isUserInfoSaved" filters match nothing (rosters are saved at install).
 */
const getCompanyDataByTenantId = async (tenantId, filter = null) => {
  let result = null;
  try {
    if (filter && /isUserInfoSaved/i.test(filter)) return [];
    result = await q(
      `SELECT NULL AS id, tm.TenantId AS user_tenant_id, t.InstalledByAadObjectId AS user_obj_id, tm.TeamId AS team_id,
              COALESCE(tm.ServiceUrl, t.ServiceUrl) AS serviceUrl, tm.Name AS team_name
       FROM dbo.Team tm JOIN dbo.Tenant t ON t.TenantId = tm.TenantId
       WHERE tm.TenantId = @tenantId AND tm.IsBotInstalled = 1`,
      { tenantId: nv(tenantId) },
      "dbOperations.getCompanyDataByTenantId",
    );
  } catch (err) {
    processSafetyBotError(err, "", "", "", "error in getCompanyDataByTenantId tenantId=" + tenantId + " filter=" + filter);
  }
  return result;
};
/** Legacy-shaped user rows by aad id (any tenant). */
const getUserById = async (userAadObjId) => {
  let result = null;
  try {
    const u = await tenantUserRepo.getByAadAnyTenant(userAadObjId);
    result = u ? [u] : [];
  } catch (err) {
    processSafetyBotError(err, "", "", userAadObjId, "error in getUserById");
  }
  return result;
};
const renameTeam = async (teamId, teamName, tenantId) => {
  let result = null;
  try {
    result = await teamRepo.rename(teamId, teamName);
  } catch (err) {
    processSafetyBotError(err, teamId, "", "", "error in renameTeam tenantId=" + tenantId + " teamName=" + teamName);
  }
  return result;
};

module.exports = {
  getCompaniesData,
  addFeedbackData,
  insertCompanyData,
  deleteCompanyData,
  updateSuperUserData,
  updateCompanyData,
  isAdminUser,
  isWhoCanCreateIncident,
  getCompaniesDataBySuperUserId,
  getInstallationData,
  addTeamMember,
  removeTeamMember,
  removeAllTeamMember,
  saveLog,
  deleteCompanyDataByuserAadObjId,
  verifyAdminUserForDashboardTab,
  getCompanyDataByTeamId,
  updateSuperUserDataByUserAadObjId,
  getUserLicenseDetails,
  updateIsUserInfoSaved,
  getCompanyDataByTenantId,
  parseCompanyData,
  renameTeam,
  saveNARespSelectedTeams,
  getFilesByIncId,
  getUserById,
  sendSetupMessageToAllMembers,
  updateTeamUserSetup,
};

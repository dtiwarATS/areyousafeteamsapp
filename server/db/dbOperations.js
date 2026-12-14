const { getActivePoolPromise } = require("./dbContext");
const db = require("../db");
const Company = require("../models/Company");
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
    selectQuery = "";
    let adminUserLogin = false;
    selectQuery = `SELECT * FROM MSTeamsInstallationDetails where user_obj_id = '${userObjId}' and uninstallation_date is null`; //If bot is added using 'Add Me', team Id is always blank. Hence removed 'team-id' from where condition
    // if teamid is provided, add condition
    if (teamid && teamid != null && teamid != "null" && teamid != "NULL") {
      selectQuery += ` AND team_id = '${teamid}'`;
    }

    let res = await db.getDataFromDB(selectQuery, userObjId);
    // check if the user is super user or not
    if (!res || res.length == 0) {
      let superUserQuery = `SELECT * FROM [dbo].[MSTeamsInstallationDetails] 
                            WHERE super_users LIKE '%${userObjId}%' 
                            AND uninstallation_date IS NULL`;

      if (teamid && teamid != null && teamid != "null" && teamid != "NULL") {
        superUserQuery += ` AND team_id = '${teamid}'`;
      }

      res = await db.getDataFromDB(superUserQuery, userObjId);
    }

    // check if the user is super user or not
    // (getDataFromDB returns undefined on a DB error, e.g. pool timeout → treat as no rows)
    if (!res || res.length == 0) {
      adminUserLogin = false;
    } else {
      adminUserLogin = true;
    }
    return Promise.resolve(adminUserLogin);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userObjId,
      "error in isAdminUser userObjId=" + userObjId,
    );
  }
};

const isWhoCanCreateIncident = async (userObjId, teamid) => {
  try {
    selectQuery = "";
    let isWhoCanCreateIncident = false;

    let superUserQuery = `SELECT * FROM [dbo].[MSTeamsInstallationDetails] 
                            WHERE WHO_CAN_CREATE_INCIDENT LIKE '%${userObjId}%' 
                            AND uninstallation_date IS NULL`;

    if (teamid && teamid != null && teamid != "null" && teamid != "NULL") {
      superUserQuery += ` AND team_id = '${teamid}'`;
    }

    res = await db.getDataFromDB(superUserQuery, userObjId);

    // check if the user is super user or not
    if (!res || res.length == 0) {
      isWhoCanCreateIncident = false;
    } else {
      isWhoCanCreateIncident = true;
    }
    return Promise.resolve(isWhoCanCreateIncident);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userObjId,
      "error in isWhoCanCreateIncident userObjId=" + userObjId,
    );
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
    selectQuery = `with distinct_email as( SELECT email, MIN(id) ID
    FROM  MSTeamsInstallationDetails where email not like '%@M365x%' and  user_name!= 'MOD Administrator' and uninstallation_date is null
    GROUP BY email  )
    
    select t.user_id 'id',t.user_name 'name',t.user_obj_id 'objectId',t.user_name 'givenName',t.email 'email',t.email 'userPrincipalName',t.user_tenant_id 'tenantId','user' 'userRole',t.user_obj_id 'aadObjectId' from distinct_email de left join  MSTeamsInstallationDetails t on t.id=de.id`; //If bot is added using 'Add Me', team Id is always blank. Hence removed 'team-id' from where condition

    let res = await db.getDataFromDB(selectQuery);

    return res;
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userObjId,
      "error in getInstallationData",
    );
  }
};

const getCompaniesDataBySuperUserId = async (
  superUserId,
  filterByTeamId = false,
) => {
  try {
    selectQuery = "";
    let companyData = {};
    const filter = filterByTeamId
      ? ` and team_id is not null and team_id <> '' `
      : " ";
    selectQuery = `select * from [dbo].[MSTeamsInstallationDetails] where super_users like '%${superUserId}%'  ${filter} and uninstallation_date is null`;

    let res = await db.getDataFromDB(selectQuery, superUserId);
    companyData = await parseCompanyData(res);
    return Promise.resolve(companyData);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in getCompaniesDataBySuperUserId superUserId=" + superUserId,
    );
  }
};

const getCheckUserLicenseQuery = (userAadObjId, teamId = null) => {
  let selTeamIdWhere = "";
  if (teamId != null) {
    selTeamIdWhere = ` and usr.team_id='${teamId}'`;
  }
  return `select top 1 usr.*, inst.user_id adminUsrId, inst.user_name adminUsrName, inst.team_name teamName, inst.user_obj_id adminAadObjId from 
          msteamsteamsusers usr
          left join MSTeamsInstallationDetails inst on usr.team_id = inst.team_id
          where usr.user_aadobject_id = '${userAadObjId}' ${selTeamIdWhere} and  inst.uninstallation_date is null`;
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
    const checkUserLicenseQuery = getCheckUserLicenseQuery(
      userAadObjId,
      teamId,
    );
    const res = await db.getDataFromDB(checkUserLicenseQuery, userAadObjId);
    if (res != null && res.length > 0) {
      hasLicense =
        res[0]["hasLicense"] != null && res[0]["hasLicense"] === true;
      isTrialExpired =
        res[0]["isTrialExpired"] != null && res[0]["isTrialExpired"] === true;
      previousSubscriptionType = res[0]["previousSubscriptionType"];
      userName = res[0]["user_name"];
      userId = res[0]["user_id"];
      ({ adminUsrId, adminUsrName, teamName, adminAadObjId } = res[0]);
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      userName,
      userAadObjId,
      "error in getUserLicenseDetails",
    );
  }
  return Promise.resolve({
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
  });
};

const getCompaniesData = async (
  userObjId,
  teamId = null,
  filterByTeamID = false,
) => {
  try {
    selectQuery = "";
    let companyData = {};
    const sqlmemberCountCol =
      "(select count(*) from MSTeamsTeamsUsers usr  where usr.team_id = inst.team_id) membersCount";
    if (teamId) {
      if (filterByTeamID) {
        selectQuery = `SELECT *, ${sqlmemberCountCol}  FROM MSTeamsInstallationDetails inst where user_tenant_id = '${teamId}' and uninstallation_date is null`;
      } else {
        selectQuery = `SELECT *, ${sqlmemberCountCol} FROM MSTeamsInstallationDetails inst where user_obj_id = '${userObjId}' and team_id = '${teamId}' and uninstallation_date is null`;
      }
    } else {
      selectQuery = `SELECT *, ${sqlmemberCountCol} FROM MSTeamsInstallationDetails inst where user_obj_id = '${userObjId}' and uninstallation_date is null`;
    }
    let res = await db.getDataFromDB(selectQuery, userObjId);

    // check if the user is super user or not
    if (res == null || res.length == 0) {
      res = await db.getDataFromDB(
        `SELECT *, ${sqlmemberCountCol} FROM MSTeamsInstallationDetails inst where super_users like '%${userObjId}%' and uninstallation_date is null`,
        userObjId,
      );
    }
    companyData = await parseCompanyData(res);
    return Promise.resolve(companyData);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      userObjId,
      "error in getCompaniesData",
    );
  }
};

const getCompanyDataByTeamId = async (teamId, userAadObjId) => {
  let companyData = null;
  try {
    const selectQuery = `SELECT top 1 ind.*, sd.SubscriptionType FROM MSTeamsInstallationDetails ind
left join MSTeamsSubscriptionDetails sd on sd.id = ind.SubscriptionDetailsId where team_id = '${teamId}'`;
    let res = await db.getDataFromDB(selectQuery, userAadObjId);
    companyData = await parseCompanyData(res);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getCompanyDataByTeamId",
    );
  }
  return Promise.resolve(companyData);
};

const getFilesByIncId = async (IncId, userAadObjId) => {
  let filesData = null;
  try {
    const selectQuery = `SELECT * FROM filesdata where inc_id = '${IncId}'`;
    let res = await db.getDataFromDB(selectQuery, userAadObjId);
    filesData = res;
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "error in getCompanyDataByTeamId IncId=" + IncId,
    );
  }
  return Promise.resolve(filesData);
};

const removeTeamMember = async (teamId, userId) => {
  try {
    pool = await getActivePoolPromise();
    const sqlRemoveMember = `DELETE FROM MSTeamsTeamsUsers WHERE TEAM_ID = '${teamId}' AND USER_ID = '${userId}'`;
    await pool.request().query(sqlRemoveMember);
  } catch (err) {
    console.log(err);
    processSafetyBotError(err, teamId, "", userId, "error in removeTeamMember");
  }
};

const removeAllTeamMember = async (teamId) => {
  try {
    pool = await getActivePoolPromise();
    const sqlRemoveMember = `DELETE FROM MSTeamsTeamsUsers WHERE TEAM_ID = '${teamId}'`;
    await pool.request().query(sqlRemoveMember);
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      null,
      "error in removeAllTeamMember",
    );
  }
};

const teamMemberInsertQuery = (teamId, m) => {
  const aadObjectId = m.aadObjectId ?? m.objectId;
  const userName = (m.name || "").replace(/'/g, "''");
  const email = (m.email || "").replace(/'/g, "''");
  return `
    MERGE INTO MSTeamsTeamsUsers WITH (HOLDLOCK) AS target
    USING (VALUES (
      '${teamId}',
      '${aadObjectId}',
      '${m.id}',
      N'${userName}',
      '${m.tenantId}',
      '${m.userRole}',
      N'${email}'
    )) AS source (team_id, user_aadobject_id, user_id, user_name, tenantid, userRole, email)
    ON target.team_id = source.team_id
       AND target.user_aadobject_id = source.user_aadobject_id
    WHEN MATCHED THEN
      UPDATE SET
        user_id = source.user_id,
        user_name = source.user_name,
        tenantid = source.tenantid,
        userRole = source.userRole,
        email = source.email
    WHEN NOT MATCHED THEN
      INSERT ([team_id], [user_aadobject_id], [user_id], [user_name], [tenantid], [userRole], [hasLicense], [email])
      VALUES (source.team_id, source.user_aadobject_id, source.user_id, source.user_name, source.tenantid, source.userRole, 1, source.email);
  `;
};

const addTeamMember = async (
  teamId,
  teamMembers,
  updateLicense = false,
  removeOldUsers = false,
) => {
  let isUserInfoSaved = false;
  let sqlInserUsers = "";
  try {
    pool = await getActivePoolPromise();
    const userList = [];

    if (updateLicense) {
      teamMembers.forEach((m, index) => {
        sqlInserUsers += teamMemberInsertQuery(teamId, m);

        sqlInserUsers += ` Declare @userLimit${index} int, @licensedUsed${index} int
        select top 1 @userLimit${index} = UserLimit, @licensedUsed${index}= (select count(distinct user_aadobject_id) from MSTeamsTeamsUsers 
        where tenantid = '${m.tenantId}' and hasLicense = 1)  from MSTeamsInstallationDetails A
        left join MSTeamsSubscriptionDetails B on A.SubscriptionDetailsId = B.id
        where team_id = '${teamId}'
        
        Declare @hasLicense bit = (select case when @userLimit${index} > 0 AND @licensedUsed${index} > 0 AND @licensedUsed${index} < @userLimit${index} then 1 else null end)
        if (@hasLicense = 1)
        begin
              update MSTeamsTeamsUsers set hasLicense = 1 where user_aadobject_id = '${m.aadObjectId}'
        end 
        ELSE IF (@hasLicense IS NULL)
BEGIN
    UPDATE MSTeamsTeamsUsers 
    SET hasLicense = 0 
    WHERE user_aadobject_id = '${m.aadObjectId}';
END`;
      });
    } else {
      teamMembers.map((m) => {
        if (removeOldUsers) {
          userList.push(m.aadObjectId);
        }
        sqlInserUsers += teamMemberInsertQuery(teamId, m);
      });
    }

    if (userList.length > 0 && removeOldUsers) {
      let delSql = "";
      try {
        delSql = `delete from MSTeamsTeamsUsers where team_id = '${teamId}' and user_aadobject_id not in ('${userList.join(
          "','",
        )}')`;
        await pool.request().query(delSql);
      } catch (err) {
        console.log(err);
        processSafetyBotError(
          err,
          teamId,
          "",
          "",
          "error in addTeamMember delSql=" + delSql,
        );
      }
    }

    if (sqlInserUsers != "") {
      //console.log(sqlInserUsers);
      await pool.request().query(sqlInserUsers);
      let users = await db.getDataFromDB(
        `SELECT * FROM MSTeamsTeamsUsers WHERE team_id = '${teamId}'`,
      );
      isUserInfoSaved = { users, isUserInfoSaved: true };
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      "",
      "error in addTeamMember" + sqlInserUsers,
    );
  }
  return isUserInfoSaved;
};

const updateUserLicenseStatus = async (teamId, tenantId, userObjId) => {
  let sqlUpdateLicenseStatus = "";
  try {
    sqlUpdateLicenseStatus = `update MSTeamsTeamsUsers set hasLicense = 1 where user_aadobject_id in (
      select user_aadobject_id from (
        select top 10 user_aadobject_id from MSTeamsTeamsUsers where user_aadobject_id not in (
          select user_aadobject_id 
          from MSTeamsTeamsUsers 
          where hasLicense = 1 and tenantid = '${tenantId}'
        ) and tenantid = '${tenantId}' and team_id = '${teamId}' order by (case when user_aadobject_id = '${userObjId}' 
        then 0 else 1 end), [user_name]
      ) t      
      UNION ALL
      select user_aadobject_id 
          from MSTeamsTeamsUsers 
          where hasLicense = 1 and tenantid = '${tenantId}'
      )
      and tenantid = '${tenantId}';

      IF EXISTS (SELECT * FROM MSTeamsInstallationDetails WHERE user_obj_id = '${userObjId}' AND team_id = '${teamId}' and SubscriptionDetailsId is null)
      BEGIN
        update MSTeamsSubscriptionDetails set UserLimit = (UserLimit + 10) where UserLimit is not null AND TenantId = '${tenantId}';
      END      
      `;
    await pool.request().query(sqlUpdateLicenseStatus);
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      userObjId,
      "error in updateUserLicenseStatus" + sqlUpdateLicenseStatus,
    );
  }
};

const sendSetupMessageToAllMembers = async (members, companyDataObj) => {
  let tenantId = companyDataObj?.userTenantId;
  if (!tenantId && companyDataObj?.teamId) {
    try {
      const res = await db.getDataFromDB(
        `select top 1 user_tenant_id from MSTeamsInstallationDetails where team_id = '${companyDataObj.teamId}' and user_tenant_id is not null`,
        companyDataObj?.userObjId || "",
      );
      tenantId = res?.[0]?.user_tenant_id;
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
    let sqlQry = `UPDATE MSTeamsTeamsUsers SET SETUPCOMPLETED = 1 WHERE user_aadobject_id = '${userId}'`;
    res = await db.updateDataIntoDB(sqlQry, userId);
  } catch (err) {
    processSafetyBotError(err, "", "", userId, "error in updateTeamUserSetup");
  }
};

const addTypeOneSubscriptionDetails = async (
  tenantId,
  userEmailId,
  userAadObjId,
  teamId,
) => {
  let sqlSubscriptionDetails = "";
  try {
    sqlSubscriptionDetails = `If Not Exists (select ID from MSTeamsSubscriptionDetails where TenantId = '${tenantId}')
    Begin
      Declare @pkId integer;

      INSERT INTO MSTeamsSubscriptionDetails([Timestamp], [SubscriptionDate], [SubscriptionType], [TenantId], [UserEmailId], [UserAadObjId], [UserLimit], [isProcessed], [InitDate])
      VALUES(getDate(), CONVERT(VARCHAR(10), getDate(), 101), 1, '${tenantId}', '${userEmailId}', '${userAadObjId}', 10, 1, getDate());

      set @pkId = (SELECT SCOPE_IDENTITY());

      UPDATE MSTeamsInstallationDetails SET SubscriptionDetailsId = @pkId where team_id = '${teamId}';
    END
    ELSE
    BEGIN
      UPDATE MSTeamsInstallationDetails SET SubscriptionDetailsId = (select top 1 ID from MSTeamsSubscriptionDetails where TenantId = '${tenantId}' order by ID) 
      where team_id = '${teamId}';
    END`;
    await pool.request().query(sqlSubscriptionDetails);
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in addTypeOneSubscriptionDetails" + sqlSubscriptionDetails,
    );
  }
};

const updateIsUserInfoSaved = async (
  id,
  teamId = null,
  tenantId = null,
  updateUserLincenseForExistingMembers = false,
) => {
  let sqlUpdateUserInfo = "";
  try {
    pool = await getActivePoolPromise();
    sqlUpdateUserInfo = `update MSTeamsInstallationDetails set isUserInfoSaved = 1 where id in (${id});`;
    if (
      updateUserLincenseForExistingMembers &&
      teamId != null &&
      tenantId != null
    ) {
      sqlUpdateUserInfo += ` IF EXISTS(
        select SubscriptionDetailsId from MSTeamsInstallationDetails A 
        left join MSTeamsSubscriptionDetails B on A.SubscriptionDetailsId = b.ID
        where A.id = 618 and A.SubscriptionDetailsId is not null and B.isLicenseAssignedForExistingUser = 1)
        BEGIN
          update MSTeamsTeamsUsers set hasLicense = 1 where user_aadobject_id in (
            select user_aadobject_id from MSTeamsTeamsUsers where team_id = '${teamId}'
          ) and tenantid = '${tenantId}'
        END `;
    }
    await pool.request().query(sqlUpdateUserInfo);
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      "",
      "error in updateIsUserInfoSaved" + sqlUpdateUserInfo,
    );
  }
};
const InsertSOSContacts = async (teamId = null, userObjId = null) => {
  let sqlUpdateUserInfo = "";
  try {
    pool = await getActivePoolPromise();
    sqlUpdateUserInfo = `Insert into MSTeamsSOSResponder (TEAM_ID,COUNTRY,CITY, RESPONDER) VALUES ('${teamId}','All','All', '["${userObjId}"]')`;

    await pool.request().query(sqlUpdateUserInfo);
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      "",
      "error in InsertSOSContacts" + sqlUpdateUserInfo,
    );
  }
};
const insertCompanyData = async (
  companyDataObj,
  allMembersInfo,
  conversationType,
) => {
  const teamId =
    companyDataObj.teamId == null || companyDataObj.teamId == ""
      ? ""
      : companyDataObj.teamId;
  try {
    let values = Object.keys(companyDataObj).map((key) => companyDataObj[key]);

    let res = null;

    const insertSql = db.getInsertSql("MSTeamsInstallationDetails", values);

    const sqlAddCompanyData = `IF('personal' = '${conversationType}')
    BEGIN
      IF EXISTS(SELECT * FROM MSTeamsInstallationDetails where user_obj_id = '${
        companyDataObj.userObjId
      }')
      BEGIN        
        SELECT * FROM MSTeamsInstallationDetails where user_obj_id = '${
          companyDataObj.userObjId
        }';
      END
      ELSE
      BEGIN
          ${insertSql};
          SELECT * FROM MSTeamsInstallationDetails WHERE id = SCOPE_IDENTITY();
      END
    END
    ELSE
    BEGIN
        IF EXISTS(SELECT * FROM MSTeamsInstallationDetails where user_obj_id = '${
          companyDataObj.userObjId
        }' and (TEAM_ID is null OR TEAM_ID = ''))
        BEGIN
          UPDATE MSTeamsInstallationDetails SET uninstallation_date = null, uninstallation_user_aadObjid = null, team_id = '${teamId}',
          team_name = N'${companyDataObj.teamName.replace(
            /'/g,
            "''",
          )}' WHERE user_id = '${
            companyDataObj.userId
          }' and (TEAM_ID is null OR TEAM_ID = '');

          SELECT top 1 * FROM MSTeamsInstallationDetails where user_obj_id = '${
            companyDataObj.userObjId
          }';
        END
        ELSE IF EXISTS(SELECT * FROM MSTeamsInstallationDetails where user_obj_id = '${
          companyDataObj.userObjId
        }' and team_id = '${teamId}')
        BEGIN
          UPDATE MSTeamsInstallationDetails SET uninstallation_date = null, uninstallation_user_aadObjid = null, 
          channelId = '${companyDataObj.channelId}', channelName = '${
            companyDataObj.channelName
          }'
          WHERE team_id = '${teamId}' and user_obj_id = '${
            companyDataObj.userObjId
          }';
          SELECT top 1 * FROM MSTeamsInstallationDetails where user_obj_id = '${
            companyDataObj.userObjId
          }' and team_id = '${teamId}';
        END
        ELSE
        BEGIN
              ${insertSql};
              SELECT * FROM MSTeamsInstallationDetails WHERE id = SCOPE_IDENTITY();
        END
    END`;
    res = await db.getDataFromDB(sqlAddCompanyData, companyDataObj.userObjId);
    // await InsertSOSContacts(teamId, companyDataObj.userObjId);

    if (res != null && res.length > 0 && teamId != null && teamId != "") {
      const data = await addTeamMember(teamId, allMembersInfo, false, true);
      const installationId = res[0].id;
      if (data.isUserInfoSaved && Number(installationId) > 0) {
        await updateIsUserInfoSaved(installationId);
        await updateUserLicenseStatus(
          teamId,
          companyDataObj.userTenantId,
          companyDataObj.userObjId,
        );
        await addTypeOneSubscriptionDetails(
          companyDataObj.userTenantId,
          companyDataObj.email,
          companyDataObj.userObjId,
          teamId,
        );

        if (data.users && data.users.length > 0) {
          allMembersInfo = allMembersInfo.filter((info) => {
            let user = data.users.find((user) => user.user_id === info.id);
            return !user.SETUPCOMPLETED;
          });
        }

        // Don't send the "Complete Setup" message to the installer.
        if (companyDataObj?.userId) {
          allMembersInfo = allMembersInfo.filter(
            (member) => member?.id !== companyDataObj.userId,
          );
        }
        await sendSetupMessageToAllMembers(allMembersInfo, companyDataObj);
      }
    }

    if (res != null && res.length > 0) {
      let companyData = new Company(res[0]);
      return Promise.resolve(companyData);
    } else {
      return Promise.resolve(null);
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      companyDataObj.userObjId,
      "error in insertCompanyData companyDataObj=" +
        JSON.stringify(companyDataObj) +
        " allMembersInfo=" +
        JSON.stringify(allMembersInfo),
    );
  }
};

const deleteCompanyDataByuserAadObjId = async (userObjId, teamId) => {
  try {
    if (userObjId != null) {
      pool = await getActivePoolPromise();

      const query = `
        UPDATE dbo.MSTeamsInstallationDetails
SET
    SUPER_USERS = NULL,
    UNINSTALLATION_DATE = CONVERT(VARCHAR(23), DATEADD(DAY, 30, GETUTCDATE()), 126) + 'Z',
    UNINSTALLATION_USER_AADOBJID = @userObjId
WHERE
    
    AND TEAM_ID = @teamId;
      `;

      await pool
        .request()
        //.input("userObjId", userObjId)
        .input("teamId", teamId)
        .query(query);
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      companyDataObj.userObjId,
      "error in deleteCompanyDataByuserAadObjId ",
    );
  }
};

const deleteCompanyData = async (teamId, userObjId) => {
  let isDelete = false;
  try {
    pool = await getActivePoolPromise();
    // let updateQuery = `delete from MSTeamsInstallationDetails where team_id = '${teamId}'`;
    // await pool.request().query(updateQuery);

    let deleteIncQuery = `DECLARE @tenantId NVARCHAR(200) = (SELECT TOP 1 user_tenant_id FROM MSTeamsInstallationDetails WHERE team_id = '${teamId}' AND user_tenant_id IS NOT NULL);
    delete from MSTeamsInstallationDetails where team_id = '${teamId}';
    delete from MSTeamsTeamsUsers where team_id='${teamId}';
                          delete from MSTeamsIncidents where team_id = '${teamId}'; 
                          delete from MSTeamsNAResponseSelectedTeams where teamId = '${teamId}';
                          delete from [dbo].[SETTINGS] where team_id = '${teamId}';
                          delete from [dbo].[UserActivityLogs] where TeamId = '${teamId}';
                          delete from [dbo].[MSTeamsSOSResponder] where TEAM_ID = '${teamId}';
                          IF @tenantId IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM MSTeamsInstallationDetails
    WHERE user_tenant_id = @tenantId
)
BEGIN
    DELETE FROM MSTeamsSubscriptionDetails
    WHERE TenantId = @tenantId;
END
                          `;
    await pool.request().query(deleteIncQuery);

    isDelete = true;
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      userObjId,
      "error in deleteCompanyData",
    );
  }
  return isDelete;
};

const updateSuperUserData = async (userId, teamId, selectedUserStr = "") => {
  let isUpdated = false;
  try {
    pool = await getActivePoolPromise();
    const updateQuery = `UPDATE MSTeamsInstallationDetails SET super_users = '${selectedUserStr}' WHERE (user_id = '${userId}' OR super_users like '%${userId}%') AND team_id = '${teamId}'`;

    const result = await pool.request().query(updateQuery);
    isUpdated = true;
    // return Promise.resolve();
  } catch (err) {
    console.log(err);
    isUpdated = false;
    processSafetyBotError(
      err,
      teamId,
      "",
      userId,
      "error in updateSuperUserData selectedUserStr=" + selectedUserStr,
    );
  }
  return Promise.resolve(isUpdated);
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
    pool = await getActivePoolPromise();
    console.log(
      "integrationPanelDraft in updateSuperUserDataByUserAadObjId: ",
      integrationPanelDraft,
    );

    // Team-scoped settings + tenant-scoped settings in two queries (was SELECT + 4 UPDATEs).
    const updateQuery = `UPDATE MSTeamsInstallationDetails SET super_users = ${toSqlNVarChar(selectedUserStr)},WHO_CAN_CREATE_INCIDENT=${toSqlNVarChar(iscreateIncidentUser)},EnableSafetycheckForVisitors=${
      EnableSafetycheckForVisitors ? 1 : 0
    } ,SafetycheckForVisitorsQuestion1=${toSqlNVarChar(SafetycheckForVisitorsQuestion1)},SafetycheckForVisitorsQuestion2=${toSqlNVarChar(SafetycheckForVisitorsQuestion2)},SafetycheckForVisitorsQuestion3=${toSqlNVarChar(SafetycheckForVisitorsQuestion3)} 
,EMERGENCY_CONTACTS=${toSqlNVarChar(emergencyContactsStr)}
    WHERE (user_obj_id = '${userId}' OR super_users like '%${userId}%') AND team_id = '${teamId}';

UPDATE MSTeamsInstallationDetails SET IsReminderEnabledBeforeAcknowledgement = ${EnableSOSFollowUps ? 1 : 0}, MaxReminderCountBeforeAcknowledgement = ${SOSFollowUpCount}, ReminderIntervalMinutesBeforeAcknowledgement = ${SOSFollowUpInterval}, NotifyInitiatorIfNoResponseBeforeAcknowledgement = ${NotifyInitiatorIfNoResponse ? 1 : 0},
MaxReminderCountAfterAcknowledgement = ${SOSFollowUpCountSection2}, NotifyNoResponseBeforeAcknowledgementMessage=${toSqlNVarChar(SOSInitiatorMessage)},
ReminderIntervalMinutesAfterAcknowledgement = ${SOSFollowUpIntervalSection2},NotifyNoResponseAfterAcknowledgementMessage=${toSqlNVarChar(SOSAllRespondersMessage)},
 NotifyInitiatorAndResponderIfNoResponseAfterAcknowledgement = ${NotifyAllRespondersIfNoResponse ? 1 : 0},IsReminderEnabledAfterAcknowledgement=${enableSOSFollowUpsSection2 ? 1 : 0},
INTEGRATION_CONFIGURE = ${toSqlNVarChar(integrationPanelDraft)}, SHOW_SOS_BUTTON = ${AllowUsersToSendSosRequest ? 1 : 0}, LAST_UPDATED_BY = '${userId}'
WHERE user_tenant_id = (select top 1 user_tenant_id from MSTeamsInstallationDetails where team_id = '${teamId}')`;

    await pool.request().query(updateQuery);
    isUpdated = true;
  } catch (err) {
    console.log(err);
    isUpdated = false;
    processSafetyBotError(
      err,
      teamId,
      "",
      userId,
      "error in updateSuperUserDataByUserAadObjId",
    );
  }
  return Promise.resolve(isUpdated);
};

const saveNARespSelectedTeams = async (
  cuurteamId,
  selectedTeams,
  userAadObjId,
) => {
  try {
    const selectQuery = `select user_tenant_id from MSTeamsInstallationDetails where team_id = '${cuurteamId}';`;
    let res = await db.getDataFromDB(selectQuery, userAadObjId);
    if (res != null && res.length > 0) {
      const tenantId = res[0]["user_tenant_id"];
      let sqlSave = `Delete from MSTeamsNAResponseSelectedTeams where tenantId = '${tenantId}'; `;
      pool = await getActivePoolPromise();
      if (selectedTeams && selectedTeams.length > 0) {
        selectedTeams.forEach((team) => {
          const { teamId, teamName, channelId, channelName } = team;
          sqlSave += ` insert into MSTeamsNAResponseSelectedTeams (tenantId, teamId, teamName, channelId, channelName) values ('${tenantId}', '${cuurteamId}', N'${teamName}', '${teamId}', N'${channelName}'); `;
        });
      }
      pool.request().query(sqlSave);
    }
  } catch (err) {
    console.log(err);
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in saveNARespSelectedTeams selectedTeams=" + selectedTeams,
    );
  }
};

const updateCompanyData = async (userId, teamId, teamName = "") => {
  try {
    pool = await getActivePoolPromise();
    const updateQuery = `UPDATE MSTeamsInstallationDetails SET team_id = '${teamId}', team_name = N'${teamName}' WHERE user_id = '${userId}' `;

    await pool.request().query(updateQuery);

    // return Promise.resolve();
  } catch (err) {
    console.log(err);
  }
};

const addFeedbackData = async (feedbackDataObj) => {
  try {
    let values = Object.keys(feedbackDataObj).map(
      (key) => feedbackDataObj[key],
    );
    const res = await db.insertDataIntoDB("MSTeamsFeedback", values);

    if (res.length > 0) {
      return Promise.resolve(res[0]);
    }
  } catch (err) {
    console.log(err);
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

const getCompanyDataByTenantId = async (tenantId, filter = null) => {
  let result = null;
  let sqlCompanyData = "";
  try {
    if (filter) {
      sqlCompanyData = `select id, user_tenant_id, user_obj_id, team_id, serviceUrl,team_name from MSTeamsInstallationDetails 
    where user_tenant_id = '${tenantId}' ${filter} `;
    } else {
      sqlCompanyData = `select id, user_tenant_id, user_obj_id, team_id, serviceUrl,team_name from MSTeamsInstallationDetails 
    where user_tenant_id = '${tenantId}'  `;
    }

    result = await db.getDataFromDB(sqlCompanyData);
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      "",
      "error in getCompanyDataByTenantId tenantId=" +
        tenantId +
        " filter=" +
        filter,
    );
  }
  return Promise.resolve(result);
};
const getUserById = async (userAadObjId) => {
  let result = null;
  try {
    const qry = `select * from MSTeamsTeamsUsers where user_aadobject_id = '${userAadObjId}'`;
    result = await db.getDataFromDB(qry);
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      "",
      "error in renameTeam tenantId=" + tenantId + " teamName=" + teamName,
    );
  }
  return Promise.resolve(result);
};
const renameTeam = async (teamId, teamName, tenantId) => {
  let result = null;
  try {
    const sqlUpdateTeamName = `update msteamsinstallationdetails set team_name = N'${teamName.replaceApostrophe()}' where team_id = '${teamId}' and user_tenant_id = '${tenantId}'`;
    result = await db.updateDataIntoDB(sqlUpdateTeamName);
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      "",
      "error in renameTeam tenantId=" + tenantId + " teamName=" + teamName,
    );
  }
  return Promise.resolve(result);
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

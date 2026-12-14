const {
  TeamsInfo,
  TurnContext,
  MessageFactory,
  CardFactory,
} = require("botbuilder");

const path = require("path");
const ENV_FILE = path.join(__dirname, "../.env");
require("dotenv").config({ path: ENV_FILE });
const db = require("../db");
const {
  ConnectorClient,
  MicrosoftAppCredentials,
} = require("botframework-connector");
const { AYSLog } = require("../utils/log");
const { processSafetyBotError } = require("../models/processError");
const { buildIncFilesCardBody } = require("../utils/incidentAttachmentCard");

const getAllTeamMembers = async (context, teamId) => {
  console.log({ teamId });
  let allMembers = null;
  try {
    allMembers = await TeamsInfo.getTeamMembers(context, teamId);
    if (allMembers && allMembers?.length)
      allMembers = allMembers.filter((tm) => tm.aadObjectId);
  } catch (err) {
    console.log(err);
  }

  return Promise.resolve(allMembers);
};

const getConversationMembers = async (
  teamId,
  serviceUrl,
  teamUserId,
  userAadObjId
) => {
  try {
    const appId = process.env.MicrosoftAppId;
    const appPass = process.env.MicrosoftAppPassword;

    var credentials = new MicrosoftAppCredentials(appId, appPass);
    connectorClient = new ConnectorClient(credentials, { baseUri: serviceUrl });

    const result = await connectorClient.conversations.getConversationMembers(
      teamId
    );
    if (result && result?.length) {
      const userInfo = result.filter((usr) => usr.id == teamUserId);
      if (userInfo?.length > 0) {
        return userInfo[0];
      }
    } else return null;
  } catch (err) {
    processSafetyBotError(
      err,
      teamId,
      "",
      userAadObjId,
      "error in getConversationMembers -> teamUserId=" +
        teamUserId +
        " serviceUrl=" +
        serviceUrl
    );
  }
  return null;
};

const getAllTeamMembersByConnectorClient = async (teamId, serviceUrl) => {
  try {
    var credentials = new MicrosoftAppCredentials(
      process.env.MicrosoftAppId,
      process.env.MicrosoftAppPassword
    );
    var connectorClient = new ConnectorClient(credentials, {
      baseUri: serviceUrl,
    });

    const allTeamMembersData =
      await connectorClient.conversations.getConversationMembers(teamId);
    const allTeamsMembers = allTeamMembersData.filter((tm) => tm.objectId);
    return Promise.resolve(allTeamsMembers);
  } catch (err) {
    console.log(err);
  }
};

/**
 * NOTE:
 * @param teamMember should be in same format as the context.activity.from object
 * For example:
 * {
 *  id: '29:1IGzF4e50O-CYLJgJw09GLsA_F3kwNcsBk5fBkOpJcFUVBpQN3Z-gVBM_knoDN_YcgE4KwZvyy-Q4oHkX5DpjPA',
 *  name: 'Shashikant Sharma',
 *  aadObjectId: '2bff8b30-b868-46ae-ba55-711d04a84e79' (optional)
 * }
 */
const sendDirectMessage = async (
  context,
  teamMember,
  msg,
  mentionedUser = null
) => {
  try {
    let topLevelMessage = MessageFactory.text(msg);

    if (mentionedUser) {
      topLevelMessage.entities = [mentionedUser];
    }

    let ref = TurnContext.getConversationReference(context.activity);
    ref.user = teamMember;

    await context.adapter.createConversation(ref, async (t1) => {
      const ref2 = TurnContext.getConversationReference(t1.activity);
      await t1.adapter.continueConversation(ref2, async (t2) => {
        await t2.sendActivity(topLevelMessage);
      });
    });
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      teamMember?.name,
      teamMember?.id,
      "error in sendDirectMessage"
    );
  }
};

////

const sendDirectMessageCard = async (
  context,
  teamMember,
  approvalCardResponse
) => {
  try {
    let ref = TurnContext.getConversationReference(context.activity);
    ref.user = teamMember;

    await context.adapter.createConversation(ref, async (t1) => {
      const ref2 = TurnContext.getConversationReference(t1.activity);
      await t1.adapter.continueConversation(ref2, async (t2) => {
        await t2.sendActivity({
          attachments: [CardFactory.adaptiveCard(approvalCardResponse)],
        });
      });
    });
  } catch (err) {
    let sendErrorEmail = true;
    if (
      err.code == "ConversationBlockedByUser" ||
      err.status == "User blocked the conversation with the bot."
    ) {
      let sqlUpdateBlockedByUser = `UPDATE vw_LegacyTeamsUser set BotBlockedByUser=1 where user_aadobject_id='${teamMember?.aadObjectId}'`;
      db.getDataFromDB(sqlUpdateBlockedByUser, teamMember?.aadObjectId);
      sendErrorEmail = false;
    }
    if (sendErrorEmail)
      processSafetyBotError(
        err,
        "",
        teamMember?.name,
        teamMember?.aadObjectId,
        "error in sendDirectMessageCard " + JSON.stringify(teamMember)
      );
  }
};

const sendMultipleDirectMessageCard = async (
  context,
  teamMember,
  ...respCard
) => {
  try {
    let ref = TurnContext.getConversationReference(context.activity);
    ref.user = teamMember;

    const attachments = respCard.map((card) => CardFactory.adaptiveCard(card));

    await context.adapter.createConversation(ref, async (t1) => {
      const ref2 = TurnContext.getConversationReference(t1.activity);
      await t1.adapter.continueConversation(ref2, async (t2) => {
        await t2.sendActivity({
          attachments: attachments,
        });
      });
    });
  } catch (err) {
    let sendErrorEmail = true;
    if (
      err.code == "ConversationBlockedByUser" ||
      err.status == "User blocked the conversation with the bot."
    ) {
      let sqlUpdateBlockedByUser = `UPDATE vw_LegacyTeamsUser set BotBlockedByUser=1 where user_aadobject_id='${teamMember?.aadObjectId}'`;
      db.getDataFromDB(sqlUpdateBlockedByUser, teamMember?.aadObjectId);
      sendErrorEmail = false;
    }
    if (sendErrorEmail)
      processSafetyBotError(
        err,
        "",
        teamMember?.name,
        teamMember?.aadObjectId,
        "error in sendMultipleDirectMessageCard " + JSON.stringify(teamMember)
      );
  }
};

const checkValidStatus = (statusCode) => {
  const validStatusCodeArr = [200, 201, 202, 204];
  return validStatusCodeArr.includes(Number(statusCode));
};

// Per-call timeout for Teams createConversation / sendToConversation.
const TEAMS_SEND_TIMEOUT_MS = 30000;

// Error codes / messages that will not succeed on retry.
const PERMANENT_SEND_ERROR_CODES = new Set([
  "ConversationBlockedByUser",
  "BotDisabledByTenant",
  "BotDisabledByAdmin",
  "BotNotInConversationRoster",
  "ConversationNotFound",
  "BadArgument",
  "MessageSizeTooBig",
]);
const PERMANENT_SEND_ERROR_MESSAGE =
  /Invalid user identity|not installed in user's personal scope|blocked the conversation|missing tenantId/i;

const getSendErrorInfo = (err) => ({
  status: err?.statusCode ?? err?.response?.status ?? null,
  code: err?.code ?? null,
  message: String(err?.message || err || "Unknown error"),
});

const isBlockedSendError = (info) =>
  info.code === "ConversationBlockedByUser" ||
  /blocked the conversation/i.test(info.message);

// 400/403/404 and known Teams codes are permanent. 429, 412, 408, 5xx,
// timeouts and network errors are transient.
const isPermanentSendError = (info) =>
  PERMANENT_SEND_ERROR_CODES.has(info.code) ||
  PERMANENT_SEND_ERROR_MESSAGE.test(info.message) ||
  [400, 403, 404].includes(Number(info.status));

const isValidConversationId = (id) => id != null && id !== "" && id !== "null";

/**
 * Sends one activity to one member and always resolves (never throws) with:
 * { userId, userName, userAadObjId, memberResponsesId, conversationId,
 *   newConversation, activityId, status, delivered, error, errorCode,
 *   permanent, blocked }
 * delivered = Teams answered with any 2xx, whether or not an activity id came back.
 * activityFactory is called per attempt so no activity object is shared/mutated.
 */
const sendActivityToMember = async ({
  member,
  activityFactory,
  connectorClient,
  tenantId,
  timeoutMs = TEAMS_SEND_TIMEOUT_MS,
}) => {
  const result = {
    userId: member.id,
    userName: member.name,
    userAadObjId: member.userAadObjId,
    memberResponsesId: member.memberResponsesId,
    conversationId: isValidConversationId(member.conversationId)
      ? member.conversationId
      : null,
    newConversation: false,
    activityId: null,
    status: null,
    delivered: false,
    error: null,
    errorCode: null,
    permanent: false,
    blocked: false,
  };
  const requestOptions = { timeout: timeoutMs };

  const createConversation = async () => {
    if (!tenantId) {
      throw new Error("missing tenantId");
    }
    const params = getConversationParameters(
      tenantId,
      process.env.MicrosoftAppId,
      process.env.BotName,
      [{ id: member.id, name: member.name }],
    );
    const conv = await connectorClient.conversations.createConversation(
      params,
      requestOptions,
    );
    if (!isValidConversationId(conv?.id)) {
      throw new Error("createConversation returned no conversation id");
    }
    result.conversationId = conv.id;
    result.newConversation = true;
    return conv.id;
  };

  try {
    if (!result.conversationId) {
      await createConversation();
    }
    let activityResp;
    try {
      activityResp = await connectorClient.conversations.sendToConversation(
        result.conversationId,
        await activityFactory(),
        requestOptions,
      );
    } catch (err) {
      // A cached conversation id can go stale (app reinstalled etc.):
      // create a fresh 1:1 conversation once and resend.
      const info = getSendErrorInfo(err);
      const staleConversation =
        !result.newConversation &&
        (info.status === 404 ||
          info.code === "ConversationNotFound" ||
          info.code === "BotNotInConversationRoster");
      if (!staleConversation) throw err;
      await createConversation();
      activityResp = await connectorClient.conversations.sendToConversation(
        result.conversationId,
        await activityFactory(),
        requestOptions,
      );
    }
    // The SDK throws for non-2xx, so reaching here means Teams accepted it.
    result.status = activityResp?._response?.status ?? 200;
    result.delivered = checkValidStatus(result.status);
    result.activityId = activityResp?.id ?? null;
  } catch (err) {
    const info = getSendErrorInfo(err);
    result.status = info.status ?? 500;
    result.error = info.message;
    result.errorCode = info.code;
    result.blocked = isBlockedSendError(info);
    result.permanent = isPermanentSendError(info);
  }
  return result;
};

const getConversationParameters = (tenantId, appId, botName, members) => {
  return {
    isGroup: false,
    channelData: {
      tenant: {
        id: tenantId,
      },
    },
    bot: {
      id: appId,
      name: botName,
    },
    members: members,
  };
};

const getUsersConversationId = async (
  tenantId,
  members,
  serviceUrl,
  userAadObjId,
  sendErrorEmail = true,
  resp = null
) => {
  let userConversationId = null;
  try {
    if (!tenantId) {
      console.log(
        "getUsersConversationId: missing tenantId (skip)",
        userAadObjId || members?.[0]?.aadObjectId || members?.[0]?.id,
      );
      return null;
    }

    const appId = process.env.MicrosoftAppId;
    const appPass = process.env.MicrosoftAppPassword;
    const botName = process.env.BotName;

    const conversationParameters = getConversationParameters(
      tenantId,
      appId,
      botName,
      members
    );
    var credentials = new MicrosoftAppCredentials(appId, appPass);
    var connectorClient = new ConnectorClient(credentials, {
      baseUri: serviceUrl,
    });

    //conversationResp = await connectorClient.conversations.createConversation(conversationParameters, { timeout: 300000 });
    conversationResp = await connectorClient.conversations.createConversation(
      conversationParameters
    );
    if (conversationResp?.id != null) {
      userConversationId = conversationResp.id;
    }
  } catch (err) {
    if (resp) {
      if (err?.statusCode != null) {
        resp.status = err.statusCode;
      } else {
        resp.status = 500;
      }
      resp.error = err.message;
      resp.errObj = err;
    }
    const errMsg = String(err?.message || err || "");
    const isPersonalScopeMissing =
      /Bot is not installed in user's personal scope/i.test(errMsg);
    // Expected when user never opened the bot in 1:1 chat — log only, no error email.
    if (isPersonalScopeMissing) {
      console.log(
        "getUsersConversationId: bot not in personal scope (skip email)",
        userAadObjId || members?.[0]?.aadObjectId || members?.[0]?.id,
      );
    } else if (sendErrorEmail) {
      processSafetyBotError(
        err,
        "",
        "",
        userAadObjId,
        "error in getUsersConversationId -> members=" +
          (members ? JSON.stringify(members) : "") +
          " tenantId=" +
          tenantId +
          " appId=" +
          process?.env?.MicrosoftAppId +
          " botName=" +
          process?.env?.BotName
      );
    }
  }
  return userConversationId;
};

const sendProactiveMessaageToUserAsync = async (
  members,
  activity,
  msgText,
  serviceUrl,
  tenantId,
  log,
  userAadObjId,
  conversationId = null,
  connectorClient = null,
  callbackFn = null,
  index = null,
  delay = 100,
  memberObj = null,
  msgNotSentArr = [],
  sendErrorEmail = true,
  retryCounter = null
) => {
  let resp = {
    userId: members[0]?.id,
    conversationId: conversationId || null,
    activityId: null,
    status: null,
    error: null,
    errorCode: null,
    errObj: null,
    memberObj,
    newConversationId: null,
    retryCounter,
    isSafetyCheckTitleResponse: false,
  };
  try {
    // let activity = null;
    // if (msgAttachment != null) {
    //   activity = MessageFactory.attachment(CardFactory.adaptiveCard(msgAttachment));
    // } else if (msgText != null) {
    //   activity = MessageFactory.text(msgText);
    // }
    if (msgText != null) {
      activity = MessageFactory.text(msgText);
      resp.isSafetyCheckTitleResponse = true;
    }
    if (activity != null) {
      if (connectorClient == null) {
        const appId = process.env.MicrosoftAppId;
        const appPass = process.env.MicrosoftAppPassword;

        var credentials = new MicrosoftAppCredentials(appId, appPass);
        connectorClient = new ConnectorClient(credentials, {
          baseUri: serviceUrl,
        });
      }

      const sendToConversation = () => {
        console.log("inside sendToConversation");
        //connectorClient.conversations.sendToConversation(conversationId, activity, { timeout: 20000 })
        connectorClient.conversations
          .sendToConversation(conversationId, activity)
          .then((activityResp) => {
            if (
              activityResp != null &&
              activityResp._response != null &&
              activityResp._response.status != null
            ) {
              resp.status = activityResp?._response?.status;
              const isValidActivityStatus = checkValidStatus(
                activityResp._response.status
              );
              if (activityResp.id != null && isValidActivityStatus) {
                resp.conversationId = conversationId;
                resp.activityId = activityResp.id;
              }
            }
            if (callbackFn != null && typeof callbackFn === "function") {
              callbackFn(resp, index);
            }
          })
          .catch((err) => {
            resp.errorCode = err.code;
            if (
              err.code !== "ConversationBlockedByUser" &&
              err.code !== "BotDisabledByTenant" &&
              err.message != "Invalid user identity in provided tenant"
            ) {
              msgNotSentArr.push(memberObj);
            }
            if (
              err.code == "ConversationBlockedByUser" ||
              err.code == "BotDisabledByTenant" ||
              err.status == "User blocked the conversation with the bot."
            ) {
              let sqlUpdateBlockedByUser = `UPDATE vw_LegacyTeamsUser set BotBlockedByUser=1 where user_id='${members[0]?.id}'`;
              db.getDataFromDB(sqlUpdateBlockedByUser, members[0]?.id);
              sendErrorEmail = false;
            }
            if (sendErrorEmail) {
              processSafetyBotError(
                err,
                "",
                members[0]?.name,
                members[0]?.id,
                userAadObjId
              );
            }
            if (callbackFn != null && typeof callbackFn === "function") {
              if (err?.statusCode != null) {
                resp.status = err.statusCode;
              } else {
                resp.status = 500;
              }
              resp.error = err.message;
              resp.errObj = err;
              //console.log(`Error: sendToConversation ${err}`);
              callbackFn(resp, index);
            }
          });
      };
      if (conversationId == null || conversationId == "null") {
        conversationId = await getUsersConversationId(
          tenantId,
          members,
          serviceUrl,
          userAadObjId,
          sendErrorEmail,
          resp
        );
        if (conversationId != null && conversationId != "null") {
          resp.newConversationId = conversationId;
        }
      }
      if (conversationId != null && conversationId != "null") {
        sendToConversation();
        // setTimeout(async () => {
        //   sendToConversation();
        // }, delay);
        // console.log({ delay });
      } else {
        if (callbackFn != null && typeof callbackFn === "function") {
          if (resp.error != "Invalid user identity in provided tenant") {
            msgNotSentArr.push(memberObj);
          }
          callbackFn(resp, index);
        }
      }
    }
  } catch (err) {
    if (callbackFn != null && typeof callbackFn === "function") {
      if (err?.statusCode != null) {
        resp.status = err.statusCode;
      } else {
        resp.status = 500;
      }
      resp.error = err.message;
      resp.errObj = err;
      //console.log(`Error: sendToConversation ${err}`);
      msgNotSentArr.push(memberObj);
      callbackFn(resp, index);
    }
    //if (sendErrorEmail)
    {
      processSafetyBotError(
        err,
        "",
        members[0]?.name,
        members[0]?.id,
        "error in sendProactiveMessaageToUserAsync " + userAadObjId
      );
    }
  }
  //return Promise.resolve(resp);
};

const sendProactiveMessaageToUser = async (
  members,
  msgAttachment,
  msgText,
  serviceUrl,
  tenantId,
  log,
  userAadObjId,
  conversationId = null,
  connectorClient = null,
  filesData = null,
  sendErrorEmail = true,
) => {
  if (log == null) {
    log = new AYSLog();
  }
  //log.addLog("sendProactiveMessaageToUser start");
  let resp = {
    conversationId: null,
    activityId: null,
    status: null,
    error: null,
  };
  try {
    let activity = null;
    if (msgAttachment != null) {
      activity = MessageFactory.attachment(
        CardFactory.adaptiveCard(msgAttachment)
      );
    } else if (msgText != null) {
      activity = MessageFactory.text(msgText);
    }
    if (filesData != null && filesData.length > 0) {
      const cardBody = buildIncFilesCardBody(filesData);
      let card = {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
        appId: process.env.MicrosoftAppId,
        body: cardBody,
        type: "AdaptiveCard",
        version: "1.4",
      };
      activity.attachments.push(CardFactory.adaptiveCard(card));
    }
    if (activity != null) {
      if (connectorClient == null) {
        const appId = process.env.MicrosoftAppId;
        const appPass = process.env.MicrosoftAppPassword;

        var credentials = new MicrosoftAppCredentials(appId, appPass);
        connectorClient = new ConnectorClient(credentials, {
          baseUri: serviceUrl,
        });
      }

      if (conversationId == null || conversationId == "null") {
        conversationId = await getUsersConversationId(
          tenantId,
          members,
          serviceUrl,
          userAadObjId,
          sendErrorEmail,
          resp,
        );
        // const conversationResp = await connectorClient.conversations.createConversation(conversationParameters);
        // if (conversationResp?.id != null) {
        //   conversationId = conversationResp.id;
        // }
      }

      // HTTP status code	      Meaning
      // 200	                  The request succeeded.
      // 201	                  The request succeeded.
      // 202	                  The request was accepted for processing.
      // 204	                  The request succeeded but no content was returned.
      // 400	                  The request was malformed or otherwise incorrect.
      // 401	                  The bot isn't yet authenticated.
      // 403	                  The bot isn't authorized to perform the requested operation.
      // 404	                  The requested resource wasn't found.
      // 405	                  The channel does not support the requested operation.
      // 500	                  An internal server error occurred.
      // 503	                  The service is temporarily unavailable.

      let activityResp = null;
      if (conversationId != null && conversationId != "null") {
        activityResp = await connectorClient.conversations.sendToConversation(
          conversationId,
          activity
        );
        if (
          activityResp != null &&
          activityResp._response != null &&
          activityResp._response.status != null
        ) {
          const isValidActivityStatus = checkValidStatus(
            activityResp._response.status
          );
          if (activityResp.id != null && isValidActivityStatus) {
            resp.status = activityResp?._response?.status;
            resp.conversationId = conversationId;
            resp.activityId = activityResp.id;

            log.addLog(`response object ${JSON.stringify(resp)}`);
          } else {
            log.addLog(
              `Invalid activity or staus : ${activityResp?.id}  ${activityResp?._response?.status}`
            );
            resp.status = activityResp?._response?.status;
          }
        } else {
          log.addLog("activityResp not valid");
        }
      } else {
        log.addLog(`Invalid conversation or staus : ${conversationId}`);
      }
    }
  } catch (err) {
    if (err?.statusCode != null) {
      resp.status = err.statusCode;
    }
    log.addLog("sendProactiveMessaageToUser error : ");
    log.addLog(JSON.stringify(err));
    log.addLog(`Error occured for user: ${JSON.stringify(members)}`);
    console.log(err);
    let sendErrorEmail = true;
    if (
      err?.code == "ConversationBlockedByUser" ||
      err?.status == "User blocked the conversation with the bot." ||
      err?.message == "User blocked the conversation with the bot." ||
      err?.message == "The tenant admin disabled this bot" ||
      err?.message == "Tenant is deprovisioned."
    ) {
      // let sqlUpdateBlockedByUser = `UPDATE vw_LegacyTeamsUser set BotBlockedByUser=1 where user_aadobject_id='${teamMember?.aadObjectId}'`;
      // db.getDataFromDB(sqlUpdateBlockedByUser, teamMember?.aadObjectId);
      sendErrorEmail = false;
    }
    if (sendErrorEmail)
      processSafetyBotError(
        err,
        "",
        "",
        userAadObjId,
        "error in sendProactiveMessaageToUser" + JSON.stringify(members)
      );
    resp.error = JSON.stringify(err);
  } finally {
    log.addLog("sendProactiveMessaageToUser end");
  }
  return Promise.resolve(resp);
};

const updateMessage = async (
  activityId,
  activity,
  conversationId,
  serviceUrl
) => {
  //Update dashboard
  try {
    if (serviceUrl == null) {
      serviceUrl = process.env.serviceUrl;
    }
    var credentials = new MicrosoftAppCredentials(
      process.env.MicrosoftAppId,
      process.env.MicrosoftAppPassword
    );
    var connectorClient = new ConnectorClient(credentials, {
      baseUri: serviceUrl,
    });
    await connectorClient.conversations.updateActivity(
      conversationId,
      activityId,
      activity
    );
  } catch (err) {
    console.log(err);
  }
};

const sentActivityToTeamChannel = async (
  context,
  msgAttachment,
  teamsChannelId,
  userAadObjId
) => {
  try {
    const activity = MessageFactory.attachment(
      CardFactory.adaptiveCard(msgAttachment)
    );
    const [reference] = await TeamsInfo.sendMessageToTeamsChannel(
      context,
      activity,
      teamsChannelId,
      process.env.MicrosoftAppId
    );

    await context.adapter.continueConversationAsync(
      process.env.MicrosoftAppId,
      reference,
      async (turnContext) => {
        await turnContext.sendActivity(activity);
      }
    );
  } catch (err) {
    processSafetyBotError(
      err,
      "",
      "",
      userAadObjId,
      "sentActivityToTeamChannel"
    );
  }
};

const sendProactiveMessaageToSelectedChannel = async (
  msgAttachment,
  channelId,
  serviceUrl,
  userAadObjId,
  incId = ""
) => {
  try {
    if (msgAttachment != null) {
      const appId = process.env.MicrosoftAppId;
      const appPass = process.env.MicrosoftAppPassword;
      const botName = process.env.BotName;
      const activity = MessageFactory.attachment(
        CardFactory.adaptiveCard(msgAttachment)
      );

      const conversationParameters = {
        bot: {
          id: appId,
          name: botName,
        },
        isGroup: true,
        conversationType: "channel",
        channelData: {
          channel: { id: channelId },
        },
        activity: activity,
      };

      var credentials = new MicrosoftAppCredentials(appId, appPass);
      var connectorClient = new ConnectorClient(credentials, {
        baseUri: serviceUrl,
      });

      await connectorClient.conversations.createConversation(
        conversationParameters
      );
    }
  } catch (err) {
    processSafetyBotError(
      err,
      channelId,
      "",
      userAadObjId,
      `sendProactiveMessaageToSelectedChannel ${incId}`
    );
  }
};

module.exports = {
  getAllTeamMembers,
  sendDirectMessage,
  sendDirectMessageCard,
  sendProactiveMessaageToUser,
  updateMessage,
  getAllTeamMembersByConnectorClient,
  getUsersConversationId,
  sendProactiveMessaageToUserAsync,
  sendActivityToMember,
  isPermanentSendError,
  checkValidStatus,
  sentActivityToTeamChannel,
  sendProactiveMessaageToSelectedChannel,
  sendMultipleDirectMessageCard,
  getConversationMembers,
};

/* =====================================================================
   Safety Check: tenant-first schema (tenant-v1), step 01
   Creates the NEW tables next to the legacy ones. Idempotent.
   Safe to run while the current release is live: no legacy table is
   altered, except for nullable columns added to MessageActivityLog,
   EMAIL_LOGS and AUDIT_TRAIL.
   Design: SC_Teams/docs/TENANT_DB_REDESIGN.md
   ===================================================================== */
SET XACT_ABORT ON;
GO
IF SCHEMA_ID('mig') IS NULL EXEC('CREATE SCHEMA mig');
GO

/* ---------- Tenant ---------- */
IF OBJECT_ID('dbo.Tenant','U') IS NULL
CREATE TABLE dbo.Tenant (
  TenantId                  nvarchar(64)  NOT NULL CONSTRAINT PK_Tenant PRIMARY KEY,
  DisplayName               nvarchar(256) NULL,
  Status                    varchar(20)   NOT NULL CONSTRAINT DF_Tenant_Status DEFAULT 'Active',  -- Active | Suspended | Uninstalled
  FirstInstallSource        varchar(20)   NULL,      -- Team | Personal | Policy
  InstalledOn               datetime2     NULL,
  InstalledByAadObjectId    nvarchar(64)  NULL,
  UninstalledOn             datetime2     NULL,
  UninstalledByAadObjectId  nvarchar(64)  NULL,
  ServiceUrl                nvarchar(256) NULL,
  BotBlockedByTenant        bit NOT NULL CONSTRAINT DF_Tenant_BotBlocked DEFAULT 0,
  IsAppPermissionGranted    bit NOT NULL CONSTRAINT DF_Tenant_AppPerm DEFAULT 0,
  RefreshTokenEnc           nvarchar(max) NULL,
  WelcomeMessageSent        bit NOT NULL CONSTRAINT DF_Tenant_Welcome DEFAULT 0,
  PostInstall2DaySent       bit NOT NULL CONSTRAINT DF_Tenant_P2 DEFAULT 0,
  PostInstall7DaySent       bit NOT NULL CONSTRAINT DF_Tenant_P7 DEFAULT 0,
  PostInstall15DaySent      bit NOT NULL CONSTRAINT DF_Tenant_P15 DEFAULT 0,
  FreeAccessConfirmSent     bit NOT NULL CONSTRAINT DF_Tenant_FreeConf DEFAULT 0,
  LastAccessOn              datetime2     NULL,
  CreatedOn                 datetime2 NOT NULL CONSTRAINT DF_Tenant_Created DEFAULT SYSUTCDATETIME(),
  UpdatedOn                 datetime2 NOT NULL CONSTRAINT DF_Tenant_Updated DEFAULT SYSUTCDATETIME(),
  CONSTRAINT CK_Tenant_Status CHECK (Status IN ('Active','Suspended','Uninstalled'))
);
GO

/* ---------- TenantSetting (1 row per tenant) ---------- */
IF OBJECT_ID('dbo.TenantSetting','U') IS NULL
CREATE TABLE dbo.TenantSetting (
  TenantId                        nvarchar(64) NOT NULL CONSTRAINT PK_TenantSetting PRIMARY KEY
                                  CONSTRAINT FK_TenantSetting_Tenant REFERENCES dbo.Tenant(TenantId),
  SendSms                         bit NOT NULL CONSTRAINT DF_TS_SendSms DEFAULT 0,
  SendWhatsapp                    bit NOT NULL CONSTRAINT DF_TS_SendWa DEFAULT 0,
  SendEmail                       bit NOT NULL CONSTRAINT DF_TS_SendEmail DEFAULT 0,
  PhoneField                      nvarchar(250) NULL,
  SmsInfoDisplay                  varchar(500)  NULL,
  LocationFilterEnabled           bit NOT NULL CONSTRAINT DF_TS_LocFilter DEFAULT 0,
  EmergencyContactsJson           nvarchar(max) NULL,
  IncidentChannels                nvarchar(100) NULL,  -- CSV, read by fnChannelEnabledFromCsv
  FollowUpChannels                nvarchar(100) NULL,
  SosChannels                     varchar(500)  NULL,
  WhoCanCreateIncident            nvarchar(max) NULL,
  DefaultLanguage                 nvarchar(100) NULL,
  ShowSosButton                   bit NOT NULL CONSTRAINT DF_TS_ShowSos DEFAULT 1,
  DisableAiGenerateMessage        bit NOT NULL CONSTRAINT DF_TS_DisableAi DEFAULT 0,
  VisitorCheckEnabled             bit NOT NULL CONSTRAINT DF_TS_Visitor DEFAULT 0,
  VisitorQuestion1                nvarchar(max) NULL,
  VisitorQuestion2                nvarchar(max) NULL,
  VisitorQuestion3                nvarchar(max) NULL,
  SosRemindBeforeAckEnabled       bit NOT NULL CONSTRAINT DF_TS_RBAE DEFAULT 0,
  SosRemindBeforeAckMaxCount      int NOT NULL CONSTRAINT DF_TS_RBAM DEFAULT 0,
  SosRemindBeforeAckIntervalMin   int NOT NULL CONSTRAINT DF_TS_RBAI DEFAULT 0,
  SosRemindBeforeAckNotifyInitiator bit NOT NULL CONSTRAINT DF_TS_RBAN DEFAULT 0,
  SosRemindBeforeAckMessage       nvarchar(max) NULL,
  SosRemindAfterAckEnabled        bit NOT NULL CONSTRAINT DF_TS_RAAE DEFAULT 0,
  SosRemindAfterAckMaxCount       int NOT NULL CONSTRAINT DF_TS_RAAM DEFAULT 0,
  SosRemindAfterAckIntervalMin    int NOT NULL CONSTRAINT DF_TS_RAAI DEFAULT 0,
  SosRemindAfterAckNotifyBoth     bit NOT NULL CONSTRAINT DF_TS_RAAN DEFAULT 0,
  SosRemindAfterAckMessage        nvarchar(max) NULL,
  SosReminderBeforeUpdatedOn      datetime2 NULL,
  SosReminderAfterUpdatedOn       datetime2 NULL,
  IntegrationConfigJson           nvarchar(max) NULL,
  WhatsappTokenEnc                nvarchar(max) NULL,  -- legacy value copied as-is; encrypt in app layer on cutover
  WhatsappPhoneNumberId           nvarchar(200) NULL,
  UpdatedOn                       datetime2 NOT NULL CONSTRAINT DF_TS_Updated DEFAULT SYSUTCDATETIME(),
  UpdatedBy                       nvarchar(255) NULL
);
GO

/* ---------- TenantUsage ---------- */
IF OBJECT_ID('dbo.TenantUsage','U') IS NULL
CREATE TABLE dbo.TenantUsage (
  TenantId          nvarchar(64) NOT NULL CONSTRAINT PK_TenantUsage PRIMARY KEY
                    CONSTRAINT FK_TenantUsage_Tenant REFERENCES dbo.Tenant(TenantId),
  SmsSentCount      int    NOT NULL CONSTRAINT DF_TU_Sms DEFAULT 0,
  WhatsappSentCount int    NOT NULL CONSTRAINT DF_TU_Wa DEFAULT 0,
  VoiceCallCount    int    NOT NULL CONSTRAINT DF_TU_Voice DEFAULT 0,
  AiTokensUsed      bigint NOT NULL CONSTRAINT DF_TU_Ai DEFAULT 0,
  UpdatedOn         datetime2 NOT NULL CONSTRAINT DF_TU_Updated DEFAULT SYSUTCDATETIME()
);
GO

/* ---------- TenantUser ---------- */
IF OBJECT_ID('dbo.TenantUser','U') IS NULL
CREATE TABLE dbo.TenantUser (
  TenantUserId        int IDENTITY(1,1) NOT NULL CONSTRAINT PK_TenantUser PRIMARY KEY,
  TenantId            nvarchar(64)  NOT NULL CONSTRAINT FK_TenantUser_Tenant REFERENCES dbo.Tenant(TenantId),
  AadObjectId         nvarchar(64)  NOT NULL,
  BotUserId           nvarchar(256) NULL,   -- 29:...
  ConversationId      nvarchar(512) NULL,
  DisplayName         nvarchar(256) NULL,
  Email               nvarchar(256) NULL,
  UserPrincipalName   nvarchar(256) NULL,
  Phone               nvarchar(50)  NULL,
  Country             nvarchar(200) NULL,
  State               nvarchar(200) NULL,
  City                nvarchar(200) NULL,
  Department          nvarchar(200) NULL,
  DynamicLocation     nvarchar(max) NULL,
  LanguageId          int NULL CONSTRAINT FK_TenantUser_Language REFERENCES dbo.SYS_LANGUAGE(LANGUAGE_ID),
  TeamsRole           nvarchar(50)  NULL,
  HasLicense          bit NOT NULL CONSTRAINT DF_TUs_Lic DEFAULT 0,
  LicenseAssignedOn   datetime2 NULL,
  BotBlockedByUser    bit NOT NULL CONSTRAINT DF_TUs_Blocked DEFAULT 0,
  HasPersonalInstall  bit NOT NULL CONSTRAINT DF_TUs_Personal DEFAULT 0,
  Source              varchar(20) NOT NULL CONSTRAINT DF_TUs_Source DEFAULT 'TeamRoster', -- TeamRoster | Personal | Policy
  SetupCompleted      bit NOT NULL CONSTRAINT DF_TUs_Setup DEFAULT 0,
  LinkCode            nvarchar(10) NULL,
  LinkCodeExpiresOn   datetime2 NULL,
  IsActive            bit NOT NULL CONSTRAINT DF_TUs_Active DEFAULT 1,
  LastAccessOn        datetime2 NULL,
  CreatedOn           datetime2 NOT NULL CONSTRAINT DF_TUs_Created DEFAULT SYSUTCDATETIME(),
  UpdatedOn           datetime2 NOT NULL CONSTRAINT DF_TUs_Updated DEFAULT SYSUTCDATETIME(),
  UpdatedBy           nvarchar(255) NULL,
  CONSTRAINT UQ_TenantUser_Aad UNIQUE (TenantId, AadObjectId)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_TenantUser_BotUserId')
  CREATE INDEX IX_TenantUser_BotUserId ON dbo.TenantUser (BotUserId) WHERE BotUserId IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_TenantUser_Aad')
  CREATE INDEX IX_TenantUser_Aad ON dbo.TenantUser (AadObjectId) INCLUDE (TenantId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_TenantUser_Filter')
  CREATE INDEX IX_TenantUser_Filter ON dbo.TenantUser (TenantId, IsActive) INCLUDE (Department, Country, State, City, HasLicense);
GO

/* ---------- Team / TeamMember ---------- */
IF OBJECT_ID('dbo.Team','U') IS NULL
CREATE TABLE dbo.Team (
  TeamId                    nvarchar(256) NOT NULL CONSTRAINT PK_Team PRIMARY KEY,  -- 19:...@thread.tacv2
  TenantId                  nvarchar(64)  NOT NULL CONSTRAINT FK_Team_Tenant REFERENCES dbo.Tenant(TenantId),
  AadGroupId                nvarchar(64)  NULL,
  Name                      nvarchar(255) NULL,
  GeneralChannelId          nvarchar(256) NULL,
  GeneralChannelName        nvarchar(256) NULL,
  ServiceUrl                nvarchar(256) NULL,
  IsBotInstalled            bit NOT NULL CONSTRAINT DF_Team_Installed DEFAULT 1,
  InstalledOn               datetime2 NULL,
  InstalledByAadObjectId    nvarchar(64) NULL,
  UninstalledOn             datetime2 NULL,
  UninstalledByAadObjectId  nvarchar(64) NULL,
  BotBlocked                bit NOT NULL CONSTRAINT DF_Team_Blocked DEFAULT 0,
  CreatedOn                 datetime2 NOT NULL CONSTRAINT DF_Team_Created DEFAULT SYSUTCDATETIME(),
  UpdatedOn                 datetime2 NOT NULL CONSTRAINT DF_Team_Updated DEFAULT SYSUTCDATETIME()
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_Team_Tenant')
  CREATE INDEX IX_Team_Tenant ON dbo.Team (TenantId, IsBotInstalled);
GO
IF OBJECT_ID('dbo.TeamMember','U') IS NULL
CREATE TABLE dbo.TeamMember (
  TeamId        nvarchar(256) NOT NULL CONSTRAINT FK_TeamMember_Team REFERENCES dbo.Team(TeamId) ON DELETE CASCADE,
  TenantUserId  int NOT NULL CONSTRAINT FK_TeamMember_User REFERENCES dbo.TenantUser(TenantUserId) ON DELETE CASCADE,
  AddedOn       datetime2 NOT NULL CONSTRAINT DF_TeamMember_Added DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_TeamMember PRIMARY KEY (TeamId, TenantUserId)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_TeamMember_User')
  CREATE INDEX IX_TeamMember_User ON dbo.TeamMember (TenantUserId);
GO

/* ---------- Admins / preferences / alert channels ---------- */
IF OBJECT_ID('dbo.TenantAdmin','U') IS NULL
CREATE TABLE dbo.TenantAdmin (
  TenantId      nvarchar(64) NOT NULL CONSTRAINT FK_TenantAdmin_Tenant REFERENCES dbo.Tenant(TenantId),
  TenantUserId  int NOT NULL CONSTRAINT FK_TenantAdmin_User REFERENCES dbo.TenantUser(TenantUserId),
  Role          varchar(20) NOT NULL CONSTRAINT DF_TenantAdmin_Role DEFAULT 'Admin',  -- Owner | Admin
  AddedOn       datetime2 NOT NULL CONSTRAINT DF_TenantAdmin_Added DEFAULT SYSUTCDATETIME(),
  AddedBy       nvarchar(64) NULL,
  CONSTRAINT PK_TenantAdmin PRIMARY KEY (TenantId, TenantUserId)
);
GO
IF OBJECT_ID('dbo.UserPreference','U') IS NULL
CREATE TABLE dbo.UserPreference (
  TenantUserId  int NOT NULL CONSTRAINT FK_UserPreference_User REFERENCES dbo.TenantUser(TenantUserId) ON DELETE CASCADE,
  Name          nvarchar(100) NOT NULL,
  Value         nvarchar(max) NULL,
  UpdatedOn     datetime2 NOT NULL CONSTRAINT DF_UserPref_Updated DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_UserPreference PRIMARY KEY (TenantUserId, Name)
);
GO
IF OBJECT_ID('dbo.TenantAlertChannel','U') IS NULL
CREATE TABLE dbo.TenantAlertChannel (
  Id           int IDENTITY(1,1) NOT NULL CONSTRAINT PK_TenantAlertChannel PRIMARY KEY,
  TenantId     nvarchar(64)  NOT NULL CONSTRAINT FK_TAC_Tenant REFERENCES dbo.Tenant(TenantId),
  Purpose      varchar(30)   NOT NULL CONSTRAINT DF_TAC_Purpose DEFAULT 'NotSafeResponse',
  TeamId       nvarchar(256) NOT NULL CONSTRAINT FK_TAC_Team REFERENCES dbo.Team(TeamId),
  ChannelId    nvarchar(256) NOT NULL,
  ChannelName  nvarchar(256) NULL,
  CreatedOn    datetime2 NOT NULL CONSTRAINT DF_TAC_Created DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_TAC UNIQUE (TenantId, Purpose, ChannelId)
);
GO

/* ---------- Subscription ---------- */
IF OBJECT_ID('dbo.TenantSubscription','U') IS NULL
CREATE TABLE dbo.TenantSubscription (
  TenantSubscriptionId        int IDENTITY(100001,1) NOT NULL CONSTRAINT PK_TenantSubscription PRIMARY KEY,  -- keeps legacy IDs
  TenantId                    nvarchar(64)  NOT NULL CONSTRAINT FK_TSub_Tenant REFERENCES dbo.Tenant(TenantId),
  MarketplaceSubscriptionId   nvarchar(256) NULL,
  SubscriptionType            int NOT NULL,          -- 1 Free | 2 Trial | 3 Paid
  Status                      varchar(20) NOT NULL CONSTRAINT DF_TSub_Status DEFAULT 'Active', -- Active | Suspended | Unsubscribed | Expired
  LastAction                  nvarchar(128) NULL,    -- raw legacy/marketplace action
  UserLimit                   int NULL,
  TermUnit                    nvarchar(20) NULL,
  SubscriptionDate            date NULL,
  StartDate                   datetime2 NULL,
  ExpiryDate                  date NULL,
  TrialStartDate              datetime2 NULL,
  InitDate                    datetime2 NULL,
  PurchaserEmail              nvarchar(256) NULL,
  PurchaserAadObjectId        nvarchar(256) NULL,
  SubJson                     nvarchar(max) NULL,
  BillingUsageJson            nvarchar(max) NULL,
  IsProcessed                 bit NOT NULL CONSTRAINT DF_TSub_Proc DEFAULT 0,
  LicensesAssignedForExistingUsers bit NOT NULL CONSTRAINT DF_TSub_LicEx DEFAULT 0,
  Notified7Day                bit NOT NULL CONSTRAINT DF_TSub_N7 DEFAULT 0,
  Notified5Day                bit NOT NULL CONSTRAINT DF_TSub_N5 DEFAULT 0,
  Notified3Day                bit NOT NULL CONSTRAINT DF_TSub_N3 DEFAULT 0,
  NotifiedAfterExpiry         bit NOT NULL CONSTRAINT DF_TSub_NAE DEFAULT 0,
  IsTrialExpired              bit NOT NULL CONSTRAINT DF_TSub_TrialExp DEFAULT 0,
  PreviousSubscriptionType    int NULL,
  IsCurrent                   bit NOT NULL CONSTRAINT DF_TSub_Current DEFAULT 1,
  CreatedOn                   datetime2 NOT NULL CONSTRAINT DF_TSub_Created DEFAULT SYSUTCDATETIME(),
  UpdatedOn                   datetime2 NOT NULL CONSTRAINT DF_TSub_Updated DEFAULT SYSUTCDATETIME(),
  CONSTRAINT CK_TSub_Status CHECK (Status IN ('Active','Suspended','Unsubscribed','Expired'))
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='UX_TSub_Current')
  CREATE UNIQUE INDEX UX_TSub_Current ON dbo.TenantSubscription (TenantId) WHERE IsCurrent = 1;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_TSub_Marketplace')
  CREATE INDEX IX_TSub_Marketplace ON dbo.TenantSubscription (MarketplaceSubscriptionId) WHERE MarketplaceSubscriptionId IS NOT NULL;
GO
IF OBJECT_ID('dbo.TenantSubscriptionEvent','U') IS NULL
CREATE TABLE dbo.TenantSubscriptionEvent (
  Id                        bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_TSubEvent PRIMARY KEY,
  TenantId                  nvarchar(64)  NULL,
  MarketplaceSubscriptionId nvarchar(256) NOT NULL,
  OperationId               nvarchar(256) NOT NULL CONSTRAINT UQ_TSubEvent_Op UNIQUE,  -- idempotency key
  Action                    nvarchar(50)  NOT NULL,
  OperationStatus           nvarchar(50)  NULL,
  Quantity                  int NULL,
  PlanId                    nvarchar(100) NULL,
  PayloadJson               nvarchar(max) NULL,
  ReceivedOn                datetime2 NOT NULL CONSTRAINT DF_TSubEvent_Rcv DEFAULT SYSUTCDATETIME(),
  ProcessedOn               datetime2 NULL,
  Result                    varchar(20) NULL,   -- ok | ignored | failed
  Error                     nvarchar(max) NULL
);
GO

/* ---------- Incidents ---------- */
IF OBJECT_ID('dbo.Incident','U') IS NULL
CREATE TABLE dbo.Incident (
  IncidentId             int IDENTITY(100001,1) NOT NULL CONSTRAINT PK_Incident PRIMARY KEY,  -- keeps legacy ids
  TenantId               nvarchar(64)  NULL CONSTRAINT FK_Incident_Tenant REFERENCES dbo.Tenant(TenantId), -- NULL = global template (legacy team_id -1)
  OriginTeamId           nvarchar(256) NULL,   -- audit only
  Name                   nvarchar(512) NULL,
  Description            nvarchar(max) NULL,
  Kind                   varchar(30)   NOT NULL,  -- onetime | recurringIncident | ...
  IncidentTypeId         int NULL CONSTRAINT FK_Incident_Type REFERENCES dbo.MSTeamsIncidentType(id),
  StatusId               int NULL CONSTRAINT FK_Incident_Status REFERENCES dbo.GEN_LIST_ITEM(id),
  CreatedByTenantUserId  int NULL CONSTRAINT FK_Incident_CreatedBy REFERENCES dbo.TenantUser(TenantUserId),
  CreatedByBotUserId     nvarchar(256) NULL,  -- legacy created_by, kept for traceability
  CreatedByName          nvarchar(512) NULL,
  CreatedOn              datetime2 NOT NULL,
  Guidance               nvarchar(4000) NULL,
  Situation              nvarchar(max)  NULL,
  AdditionalInfo         nvarchar(4000) NULL,
  TravelUpdate           nvarchar(512)  NULL,
  ContactInfo            nvarchar(4000) NULL,
  ResponseType           varchar(100)   NULL,
  ResponseOptionsJson    nvarchar(max)  NULL,
  TranslatedTextJson     nvarchar(max)  NULL,
  RemindersEnabled       bit NOT NULL CONSTRAINT DF_Inc_RemEn DEFAULT 0,
  ReminderCount          int NOT NULL CONSTRAINT DF_Inc_RemCnt DEFAULT 0,
  ReminderIntervalMin    int NOT NULL CONSTRAINT DF_Inc_RemInt DEFAULT 0,
  IsDrill                bit NOT NULL CONSTRAINT DF_Inc_Drill DEFAULT 0,
  IsTest                 bit NOT NULL CONSTRAINT DF_Inc_Test DEFAULT 0,
  IsDraft                bit NOT NULL CONSTRAINT DF_Inc_Draft DEFAULT 0,
  IsTemplate             bit NOT NULL CONSTRAINT DF_Inc_Tmpl DEFAULT 0,
  TemplateName           nvarchar(1024) NULL,
  IsDeleted              bit NOT NULL CONSTRAINT DF_Inc_Del DEFAULT 0,
  UpdatedOn              datetime2 NULL,
  UpdatedBy              nvarchar(255) NULL
);
GO
-- added after first dry runs: global templates have no tenant
IF COLUMNPROPERTY(OBJECT_ID('dbo.Incident'),'TenantId','AllowsNull') = 0
BEGIN
  DROP INDEX IF EXISTS IX_Incident_Tenant ON dbo.Incident;
  ALTER TABLE dbo.Incident ALTER COLUMN TenantId nvarchar(64) NULL;
END
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_Incident_Tenant')
  CREATE INDEX IX_Incident_Tenant ON dbo.Incident (TenantId, IsDeleted, CreatedOn DESC);
GO
IF OBJECT_ID('dbo.IncidentRecipient','U') IS NULL
CREATE TABLE dbo.IncidentRecipient (
  IncidentRecipientId int IDENTITY(1,1) NOT NULL, -- = legacy MSTeamsMemberResponses.id (per incident+user row)
  IncidentId    int NOT NULL CONSTRAINT FK_IncRecip_Inc REFERENCES dbo.Incident(IncidentId) ON DELETE CASCADE,
  TenantUserId  int NOT NULL CONSTRAINT FK_IncRecip_User REFERENCES dbo.TenantUser(TenantUserId),
  CONSTRAINT PK_IncidentRecipient PRIMARY KEY (IncidentId, TenantUserId)
);
GO
-- added after first dry runs: surrogate id used by the send/delivery pipeline (memberResponsesId)
IF COL_LENGTH('dbo.IncidentRecipient','IncidentRecipientId') IS NULL
  ALTER TABLE dbo.IncidentRecipient ADD IncidentRecipientId int IDENTITY(1,1) NOT NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='UX_IncidentRecipient_Id')
  CREATE UNIQUE INDEX UX_IncidentRecipient_Id ON dbo.IncidentRecipient (IncidentRecipientId);
GO
IF OBJECT_ID('dbo.IncidentRecipientFilter','U') IS NULL
CREATE TABLE dbo.IncidentRecipientFilter (
  IncidentId  int NOT NULL CONSTRAINT PK_IncRecipFilter PRIMARY KEY
              CONSTRAINT FK_IncRecipFilter_Inc REFERENCES dbo.Incident(IncidentId) ON DELETE CASCADE,
  FilterJson  nvarchar(max) NOT NULL
);
GO
IF OBJECT_ID('dbo.IncidentResponseTarget','U') IS NULL
CREATE TABLE dbo.IncidentResponseTarget (
  Id            int IDENTITY(1,1) NOT NULL CONSTRAINT PK_IncRespTarget PRIMARY KEY,
  IncidentId    int NOT NULL CONSTRAINT FK_IncRespTarget_Inc REFERENCES dbo.Incident(IncidentId) ON DELETE CASCADE,
  TargetType    varchar(20) NOT NULL,   -- User | TeamChannel
  TenantUserId  int NULL CONSTRAINT FK_IncRespTarget_User REFERENCES dbo.TenantUser(TenantUserId),
  TeamId        nvarchar(256) NULL,
  TeamName      nvarchar(256) NULL,
  ChannelId     nvarchar(256) NULL,
  ChannelName   nvarchar(256) NULL,
  CONSTRAINT CK_IncRespTarget CHECK (
    (TargetType='User' AND TenantUserId IS NOT NULL) OR
    (TargetType='TeamChannel' AND ChannelId IS NOT NULL))
);
GO
IF OBJECT_ID('dbo.IncidentSchedule','U') IS NULL
CREATE TABLE dbo.IncidentSchedule (
  IncidentId   int NOT NULL CONSTRAINT PK_IncidentSchedule PRIMARY KEY
               CONSTRAINT FK_IncSched_Inc REFERENCES dbo.Incident(IncidentId) ON DELETE CASCADE,
  ScheduleType varchar(100) NULL,       -- legacy SUB_EVENT_TYPE
  Cron         varchar(512) NOT NULL,
  TimeZone     varchar(256) NOT NULL,
  OccursEvery  nvarchar(26) NULL,
  StartDate    nvarchar(20) NULL,
  StartTime    nvarchar(16) NULL,
  EndDate      nvarchar(20) NULL,
  EndTime      nvarchar(16) NULL,
  NextRunAt    datetime2 NULL,
  LastRunAt    datetime2 NULL,
  IsCompleted  bit NOT NULL CONSTRAINT DF_IncSched_Done DEFAULT 0
);
GO
IF OBJECT_ID('dbo.IncidentRun','U') IS NULL
CREATE TABLE dbo.IncidentRun (
  IncidentRunId  int IDENTITY(1,1) NOT NULL CONSTRAINT PK_IncidentRun PRIMARY KEY,
  IncidentId     int NOT NULL CONSTRAINT FK_IncRun_Inc REFERENCES dbo.Incident(IncidentId) ON DELETE CASCADE,
  RunNo          int NOT NULL,
  ScheduledFor   datetime2 NULL,
  LegacyRunAt    varchar(100) NULL,   -- exact legacy runAt string (job/card keys)
  StartedOn      datetime2 NULL,
  CompletedOn    datetime2 NULL,
  Status         varchar(20) NOT NULL CONSTRAINT DF_IncRun_Status DEFAULT 'Sent',
  CONSTRAINT UQ_IncidentRun UNIQUE (IncidentId, RunNo)
);
GO
IF OBJECT_ID('dbo.IncidentResponse','U') IS NULL
CREATE TABLE dbo.IncidentResponse (
  IncidentResponseId  bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_IncidentResponse PRIMARY KEY,
  IncidentRunId       int NOT NULL CONSTRAINT FK_IncResp_Run REFERENCES dbo.IncidentRun(IncidentRunId) ON DELETE CASCADE,
  TenantUserId        int NOT NULL CONSTRAINT FK_IncResp_User REFERENCES dbo.TenantUser(TenantUserId),
  UserNameSnapshot    nvarchar(255) NULL,
  IsDelivered         bit NULL,
  DeliveryStatus      int NULL,
  DeliveryError       nvarchar(max) NULL,
  ConversationId      varchar(512) NULL,
  ActivityId          varchar(512) NULL,
  HasResponded        bit NOT NULL CONSTRAINT DF_IncResp_Resp DEFAULT 0,
  ResponseValue       int NULL,
  Comment             nvarchar(max) NULL,
  RespondedOn         datetime2 NULL,
  ResponseVia         varchar(20) NULL,
  ReminderCount       int NOT NULL CONSTRAINT DF_IncResp_Rem DEFAULT 0,
  LastReminderOn      datetime2 NULL,
  MarkedByAdmin       bit NOT NULL CONSTRAINT DF_IncResp_Marked DEFAULT 0,
  MarkedByAadObjectId varchar(255) NULL,
  MarkedByName        nvarchar(512) NULL,
  VisitorAnswer1      nvarchar(max) NULL,
  VisitorAnswer2      nvarchar(max) NULL,
  VisitorAnswer3      nvarchar(max) NULL,
  LegacyMemberResponseId      int NULL,   -- traceability
  LegacyMemberResponseRecurrId int NULL,
  UpdatedOn           datetime2 NOT NULL CONSTRAINT DF_IncResp_Updated DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_IncidentResponse UNIQUE (IncidentRunId, TenantUserId)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_IncResp_User')
  CREATE INDEX IX_IncResp_User ON dbo.IncidentResponse (TenantUserId) INCLUDE (IncidentRunId, HasResponded);
GO
IF OBJECT_ID('dbo.IncidentAttachment','U') IS NULL
CREATE TABLE dbo.IncidentAttachment (
  IncidentAttachmentId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_IncidentAttachment PRIMARY KEY,
  IncidentId   int NOT NULL CONSTRAINT FK_IncAtt_Inc REFERENCES dbo.Incident(IncidentId) ON DELETE CASCADE,
  FileName     nvarchar(200)  NULL,
  FileSize     nvarchar(1024) NULL,
  Blob         nvarchar(max)  NULL,
  CreatedOn    datetime2 NOT NULL CONSTRAINT DF_IncAtt_Created DEFAULT SYSUTCDATETIME()
);
GO

/* ---------- SOS ---------- */
IF OBJECT_ID('dbo.SosRequest','U') IS NULL
CREATE TABLE dbo.SosRequest (
  SosRequestId               int IDENTITY(100001,1) NOT NULL CONSTRAINT PK_SosRequest PRIMARY KEY,  -- keeps legacy ids
  TenantId                   nvarchar(64) NOT NULL CONSTRAINT FK_Sos_Tenant REFERENCES dbo.Tenant(TenantId),
  RequestedByTenantUserId    int NULL CONSTRAINT FK_Sos_User REFERENCES dbo.TenantUser(TenantUserId),
  RequestedByBotUserId       nvarchar(256) NULL,
  OriginTeamId               nvarchar(256) NULL,
  Comments                   nvarchar(max) NULL,
  UserLocation               nvarchar(200) NULL,
  Status                     varchar(20) NOT NULL,
  ClosedByUser               nvarchar(200) NULL,
  ClosedOn                   datetime2 NULL,
  FirstResponder             nvarchar(500) NULL,
  FirstResponderRespondedOn  datetime2 NULL,
  BeforeAckReminderCount     int NULL,
  BeforeAckLastReminderOn    datetime2 NULL,
  BeforeAckNoResponse        bit NOT NULL CONSTRAINT DF_Sos_BANR DEFAULT 0,
  AfterAckReminderCount      int NULL,
  AfterAckLastReminderOn     datetime2 NULL,
  AfterAckResponseStatus     nvarchar(500) NULL,
  AfterAckRespondedByUserId  nvarchar(500) NULL,
  AfterAckRespondedOn        datetime2 NULL,
  AfterAckNoResponseCount    int NULL,
  TriggerSource              nvarchar(32) NULL,
  RequestedOn                datetime2 NULL,
  CommentOn                  datetime2 NULL,
  UpdatedOn                  datetime2 NOT NULL CONSTRAINT DF_Sos_Updated DEFAULT SYSUTCDATETIME()
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_SosRequest_Tenant')
  CREATE INDEX IX_SosRequest_Tenant ON dbo.SosRequest (TenantId, RequestedOn DESC);
GO
IF OBJECT_ID('dbo.SosRequestRecipient','U') IS NULL
CREATE TABLE dbo.SosRequestRecipient (
  SosRequestId  int NOT NULL CONSTRAINT FK_SosRecip_Sos REFERENCES dbo.SosRequest(SosRequestId) ON DELETE CASCADE,
  TenantUserId  int NOT NULL CONSTRAINT FK_SosRecip_User REFERENCES dbo.TenantUser(TenantUserId),
  SortOrder     int NOT NULL CONSTRAINT DF_SosRecip_Sort DEFAULT 0,
  CONSTRAINT PK_SosRequestRecipient PRIMARY KEY (SosRequestId, TenantUserId)
);
GO
IF OBJECT_ID('dbo.SosResponderRule','U') IS NULL
CREATE TABLE dbo.SosResponderRule (
  SosResponderRuleId int IDENTITY(1,1) NOT NULL CONSTRAINT PK_SosResponderRule PRIMARY KEY,
  TenantId    nvarchar(64)  NOT NULL CONSTRAINT FK_SosRule_Tenant REFERENCES dbo.Tenant(TenantId),
  Country     nvarchar(200) NULL,
  State       nvarchar(200) NULL,
  City        nvarchar(200) NULL,
  Department  nvarchar(200) NULL,
  UpdatedOn   datetime2 NOT NULL CONSTRAINT DF_SosRule_Updated DEFAULT SYSUTCDATETIME()
);
GO
IF OBJECT_ID('dbo.SosResponderRuleUser','U') IS NULL
CREATE TABLE dbo.SosResponderRuleUser (
  SosResponderRuleId int NOT NULL CONSTRAINT FK_SosRuleUser_Rule REFERENCES dbo.SosResponderRule(SosResponderRuleId) ON DELETE CASCADE,
  TenantUserId       int NOT NULL CONSTRAINT FK_SosRuleUser_User REFERENCES dbo.TenantUser(TenantUserId),
  CONSTRAINT PK_SosResponderRuleUser PRIMARY KEY (SosResponderRuleId, TenantUserId)
);
GO

/* ---------- Feedback ---------- */
IF OBJECT_ID('dbo.Feedback','U') IS NULL
CREATE TABLE dbo.Feedback (
  FeedbackId    int IDENTITY(1,1) NOT NULL CONSTRAINT PK_Feedback PRIMARY KEY,
  TenantId      nvarchar(64)  NULL,
  BotUserId     nvarchar(255) NULL,
  OriginTeamId  nvarchar(256) NULL,
  Email         nvarchar(256) NULL,
  Content       nvarchar(max) NULL,
  CreatedOn     datetime2 NOT NULL CONSTRAINT DF_Feedback_Created DEFAULT SYSUTCDATETIME()
);
GO

/* ---------- Config: tenants excluded from install/uninstall audit (Q12) ---------- */
IF OBJECT_ID('dbo.AuditExcludedTenant','U') IS NULL
BEGIN
  CREATE TABLE dbo.AuditExcludedTenant (TenantId nvarchar(64) NOT NULL CONSTRAINT PK_AuditExcludedTenant PRIMARY KEY);
  INSERT INTO dbo.AuditExcludedTenant (TenantId) VALUES
    ('b9328432-f501-493e-b7f4-3105520a1cd4'), ('881cba72-13a2-4400-bac5-c05dd4730675');
END
GO

/* ---------- Additive columns on kept tables (nullable: legacy code unaffected) ---------- */
IF COL_LENGTH('dbo.MessageActivityLog','TenantId') IS NULL      ALTER TABLE dbo.MessageActivityLog ADD TenantId nvarchar(64) NULL;
IF COL_LENGTH('dbo.MessageActivityLog','IncidentRef') IS NULL   ALTER TABLE dbo.MessageActivityLog ADD IncidentRef int NULL;
IF COL_LENGTH('dbo.MessageActivityLog','IncidentRunId') IS NULL ALTER TABLE dbo.MessageActivityLog ADD IncidentRunId int NULL;
IF COL_LENGTH('dbo.MessageActivityLog','TenantUserId') IS NULL  ALTER TABLE dbo.MessageActivityLog ADD TenantUserId int NULL;
IF COL_LENGTH('dbo.MessageActivityLog','SosRequestRef') IS NULL ALTER TABLE dbo.MessageActivityLog ADD SosRequestRef int NULL;  -- SOS message types reuse IncidentId for the SOS id
IF COL_LENGTH('dbo.EMAIL_LOGS','TenantId') IS NULL              ALTER TABLE dbo.EMAIL_LOGS ADD TenantId nvarchar(64) NULL;
IF COL_LENGTH('dbo.AUDIT_TRAIL','TenantId') IS NULL             ALTER TABLE dbo.AUDIT_TRAIL ADD TenantId nvarchar(64) NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='IX_MAL_TenantIncident')
  CREATE INDEX IX_MAL_TenantIncident ON dbo.MessageActivityLog (TenantId, IncidentRef, IncidentRunId) INCLUDE (TenantUserId, DeliveryStatus);
GO

/* ---------- Migration bookkeeping (schema mig) ---------- */
IF OBJECT_ID('mig.UserMap','U') IS NULL
CREATE TABLE mig.UserMap (                       -- every legacy user id -> TenantUser
  TenantId      nvarchar(64)  NOT NULL,
  AadObjectId   nvarchar(64)  NOT NULL,
  BotUserId     nvarchar(256) NULL,
  TenantUserId  int NOT NULL
);
IF OBJECT_ID('mig.SettingConflict','U') IS NULL
CREATE TABLE mig.SettingConflict (
  TenantId nvarchar(64) NOT NULL, SettingName nvarchar(100) NOT NULL,
  DistinctValues int NOT NULL, ValuesSample nvarchar(max) NULL, ChosenFromTeamId nvarchar(256) NULL
);
IF OBJECT_ID('mig.Orphan','U') IS NULL
CREATE TABLE mig.Orphan (                         -- rows that could not be mapped
  SourceTable sysname NOT NULL, SourceKey nvarchar(400) NOT NULL, Reason nvarchar(400) NOT NULL,
  LoggedOn datetime2 NOT NULL DEFAULT SYSUTCDATETIME()
);
GO
-- added after first dry runs: files are uploaded before the incident exists (temporary key)
IF COL_LENGTH('dbo.IncidentAttachment','TempIncidentKey') IS NULL
  ALTER TABLE dbo.IncidentAttachment ADD TempIncidentKey bigint NULL;
GO
IF COLUMNPROPERTY(OBJECT_ID('dbo.IncidentAttachment'),'IncidentId','AllowsNull') = 0
  ALTER TABLE dbo.IncidentAttachment ALTER COLUMN IncidentId int NULL;
GO
-- SOS: legacy recipient CSV and the free-text "sent to" names are kept verbatim (reminder jobs message sent_to_ids)
IF COL_LENGTH('dbo.SosRequest','SentToIds') IS NULL
  ALTER TABLE dbo.SosRequest ADD SentToIds nvarchar(max) NULL, SentToNames nvarchar(max) NULL;
GO
PRINT '01-schema done';

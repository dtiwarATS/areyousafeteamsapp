// Scenario test for server/db/repos inside ONE transaction, always rolled back.
const path=require("path"),fs=require("fs");const app=process.argv[2];const srv=path.join(app,"server");
require(path.join(app,"node_modules/dotenv")).config({path:path.join(app,".env")});
const sql=require(path.join(app,"node_modules/mssql"));
(async()=>{
const pool=await sql.connect({user:process.env.DB_USER,password:process.env.DB_PASS,database:process.env.DB_NAME,server:process.env.SERVER,port:1433,requestTimeout:300000,options:{encrypt:true,trustServerCertificate:true},pool:{max:1,min:1}});
const t=new sql.Transaction(pool);await t.begin();
const bind=(r,inputs)=>{for(const[k,v]of Object.entries(inputs||{})){if(v&&typeof v==="object"&&"type"in v)r.input(k,v.type,v.value);else r.input(k,v);}return r;};
// inject fakes before repos load
const fakeIndex=path.join(srv,"db","index.js"), fakeCtx=path.join(srv,"db","dbContext.js");
require.cache[require.resolve(fakeIndex)]={id:fakeIndex,filename:fakeIndex,loaded:true,exports:{executeWithRetry:(q,i)=>bind(new sql.Request(t),i).query(q)}};
require.cache[require.resolve(fakeCtx)]={id:fakeCtx,filename:fakeCtx,loaded:true,exports:{getActivePoolPromise:async()=>pool}};
require.cache[require.resolve(path.join(app,"node_modules/mssql"))]; // same instance
const ok=(c,m)=>{console.log((c?"PASS ":"FAIL ")+m); if(!c) process.exitCode=1;};
try{
  for(const b of fs.readFileSync(path.join(srv,"migrations/tenant-v1/01-schema.sql"),"utf8").split(/^\s*GO\s*$/mi).filter(x=>x.trim())) await new sql.Request(t).batch(b);
  const {tenantRepo,tenantUserRepo,teamRepo,accessRepo}=require(path.join(srv,"db","repos"));
  const TID="00000000-test-0000-0000-000000000001", TEAM="19:test-team@thread.tacv2", TEAM2="19:test-team2@thread.tacv2";
  const mk=(n)=>({id:`29:bot${n}`,aadObjectId:`aad-${n}`,name:`User ${n}`,email:`u${n}@x.com`,userPrincipalName:`u${n}@x.com`,userRole:"user"});
  const r1=await tenantRepo.ensureTenant({tenantId:TID,serviceUrl:"https://smba/",source:"Team",installer:{aadObjectId:"aad-1",email:"u1@x.com"}});
  ok(r1.isNew,"ensureTenant creates new tenant");
  ok(!(await tenantRepo.ensureTenant({tenantId:TID,installer:{aadObjectId:"aad-1"}})).isNew,"ensureTenant second install reuses tenant");
  await teamRepo.upsertInstalled({teamId:TEAM,tenantId:TID,name:"Team A",channelId:TEAM,channelName:"General",serviceUrl:"https://smba/",installedByAad:"aad-1"});
  const roster=[1,2,3,4,5,6,7,8,9,10,11,12].map(mk);
  const up=await tenantUserRepo.upsertMembers(TID,roster,{source:"TeamRoster"});
  ok(up.length===12 && up.every(x=>x.isNew),"12 roster users inserted");
  await teamRepo.linkMembers(TEAM,up.map(x=>x.TenantUserId),{replace:true});
  await accessRepo.addOwner(TID,up.find(x=>x.AadObjectId==="aad-1").TenantUserId,"aad-1");
  let s=await accessRepo.rebalanceSeats(TID); ok(s.granted===10,"free plan grants 10 seats (got "+s.granted+")");
  // team B with overlapping users -> no duplicates
  await teamRepo.upsertInstalled({teamId:TEAM2,tenantId:TID,name:"Team B",installedByAad:"aad-2"});
  const up2=await tenantUserRepo.upsertMembers(TID,[mk(11),mk(12),mk(13)]);
  ok(up2.filter(x=>x.isNew).length===1,"team B: only 1 new user, overlap reused");
  await teamRepo.linkMembers(TEAM2,up2.map(x=>x.TenantUserId),{replace:true});
  ok((await tenantUserRepo.list(TID)).length===13,"tenant has 13 unique users");
  ok((await tenantUserRepo.list(TID,{teamIds:[TEAM2]})).length===3,"team filter B = 3");
  // personal / policy install
  await tenantUserRepo.upsertMembers(TID,[mk(20)],{source:"Policy",personalInstall:true,conversationId:"a:conv20"});
  const u20=await tenantUserRepo.getByAad(TID,"aad-20"); ok(u20 && u20.HasPersonalInstall && u20.conversationId==="a:conv20","policy user stored with conversation, no team");
  // settings + company shape
  ok(await tenantRepo.updateSettings(TID,{send_sms:1,PHONE_FIELD:"mobilePhone",bogus:1},"aad-1")===1,"updateSettings with legacy keys");
  await accessRepo.setAdmins(TID,"aad-2, aad-3");
  await tenantRepo.incrementUsage(TID,"sent_sms_count",3);
  const c=await tenantRepo.getCompany(TID,TEAM);
  ok(c.send_sms===true && c.PHONE_FIELD==="mobilePhone" && c.sent_sms_count===3 && c.team_id===TEAM && c.SubscriptionType===1,"getCompany legacy shape");
  ok(c.super_users.split(",").length===3,"super_users = owner + 2 admins ("+c.super_users+")");
  ok((await tenantRepo.getCompanyByTeam(TEAM2)).user_tenant_id===TID,"getCompanyByTeam");
  // seat decrease: limit 5 -> revoke 5, admins kept
  await new sql.Request(t).query(`UPDATE dbo.TenantSubscription SET UserLimit=5 WHERE TenantId='${TID}'`);
  s=await accessRepo.rebalanceSeats(TID); ok(s.revoked===5,"limit 10->5 revokes 5 (got "+s.revoked+")");
  const lic=(await tenantUserRepo.list(TID,{licensedOnly:true})).map(u=>u.user_aadobject_id);
  ok(["aad-1","aad-2","aad-3"].every(a=>lic.includes(a)),"admins keep their seats");
  // uninstall team A: links gone, users stay, tenant still active (team B + personal)
  await teamRepo.markUninstalled(TEAM,"aad-1"); await tenantRepo.refreshInstallStatus(TID);
  ok((await tenantUserRepo.list(TID)).length===14 && (await tenantRepo.getTenant(TID)).Status==="Active","team A uninstall: users kept, tenant active");
  await teamRepo.markUninstalled(TEAM2); await tenantUserRepo.setPersonalInstall(TID,"aad-20",false); await tenantRepo.refreshInstallStatus(TID);
  ok((await tenantRepo.getTenant(TID)).Status==="Uninstalled","last install gone -> tenant Uninstalled");
}catch(e){console.log("ERROR",e.message);process.exitCode=1;}
finally{try{await t.rollback();console.log("ROLLED BACK");}catch(e){console.log("rb",e.message)}
const chk=await pool.request().query("SELECT OBJECT_ID('dbo.Tenant') t");console.log("post-check Tenant table (expect null):",chk.recordset[0].t);await pool.close();}
})();

// Runs the given scripts in ONE transaction and ALWAYS rolls back. Stops at first error.
const path=require("path"),fs=require("fs");const appDir=process.argv[2];
require(path.join(appDir,"node_modules/dotenv")).config({path:path.join(appDir,".env")});
const sql=require(path.join(appDir,"node_modules/mssql"));
(async()=>{const pool=await sql.connect({user:process.env.DB_USER,password:process.env.DB_PASS,database:process.env.DB_NAME,server:process.env.SERVER,port:1433,requestTimeout:900000,options:{encrypt:true,trustServerCertificate:true},pool:{max:1,min:1}});
const t=new sql.Transaction(pool); await t.begin(); let ok=true; const t0=Date.now();
try{
  outer: for(const f of process.argv.slice(3)){
    const batches=fs.readFileSync(f,"utf8").split(/^\s*GO\s*$/mi).filter(b=>b.trim());
    for(const [i,b] of batches.entries()){
      try{
        const r=new sql.Request(t); r.on("info",m=>{ if(/done|smoke|PRINT/i.test(m.message)) console.log("  info:",m.message); });
        const res=await r.batch(b);
        if(path.basename(f).startsWith("03") && res.recordsets?.length){
          const rows=res.recordsets[0]; for(const x of rows) console.log(`  ${x.Status} | ${x.CheckName} | exp=${x.Expected??""} act=${x.Actual??""}${x.Note?" | "+x.Note:""}`);
          const orph=res.recordsets[2]||[]; const seen={}; for(const o of orph){const k=o.SourceTable+" | "+o.Reason; seen[k]=(seen[k]||0)+1;} for(const k in seen) console.log("  orphan:",k,"x"+seen[k]);
          const conf=res.recordsets[1]||[]; for(const c of conf.slice(0,15)) console.log("  conflict:",c.TenantId.slice(0,8),c.SettingName,"distinct="+c.DistinctValues);
        }
      }catch(e){ ok=false; console.log(`FAIL ${path.basename(f)} batch ${i+1}: ${e.message}\n---\n${b.trim().slice(0,300)}`); break outer; }
    }
    console.log(`${path.basename(f)} ok (${((Date.now()-t0)/1000).toFixed(1)}s)`);
  }
} finally {
  try{ await t.rollback(); console.log("ROLLED BACK"); }catch(e){ console.log("rollback note:", e.message); }
  const chk=await pool.request().query("SELECT OBJECT_ID('dbo.Tenant') t, OBJECT_ID('dbo.MSTeamsIncidents') legacy, SCHEMA_ID('mig') m, COL_LENGTH('dbo.MessageActivityLog','TenantId') c");
  console.log("post-check (expect t=null, legacy=id, m=null, c=null):", JSON.stringify(chk.recordset[0]));
  await pool.close();
}})().catch(e=>{console.error("ERR",e.message);process.exit(1)});

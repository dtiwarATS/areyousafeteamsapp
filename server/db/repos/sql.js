// Shared helpers for the tenant-first repositories (TENANT_DB_REDESIGN.md).
// Every query is parameterised and goes through executeWithRetry.
const sql = require("mssql");
const { executeWithRetry } = require("../index");
const { getActivePoolPromise } = require("../dbContext");

/** Run a query, return the first recordset. inputs: { name: value | {type, value} } */
const q = async (query, inputs = {}, label) =>
  (await executeWithRetry(query, inputs, { label })).recordset || [];

/** First row or null. */
const one = async (query, inputs = {}, label) => (await q(query, inputs, label))[0] || null;

/** All recordsets (multi-statement batches). */
const qAll = async (query, inputs = {}, label) =>
  (await executeWithRetry(query, inputs, { label })).recordsets || [];

/** Run fn(request factory) inside one transaction. No retry: callers decide. */
const tx = async (fn) => {
  const pool = await getActivePoolPromise();
  const t = new sql.Transaction(pool);
  await t.begin();
  try {
    const req = (inputs = {}) => {
      const r = new sql.Request(t);
      for (const [k, v] of Object.entries(inputs)) {
        if (v && typeof v === "object" && "type" in v) r.input(k, v.type, v.value);
        else r.input(k, v);
      }
      return r;
    };
    const result = await fn(req);
    await t.commit();
    return result;
  } catch (err) {
    try { await t.rollback(); } catch (_) { /* already aborted */ }
    throw err;
  }
};

/** JSON payload input for OPENJSON-based bulk statements. */
const json = (value) => ({ type: sql.NVarChar(sql.MAX), value: JSON.stringify(value ?? []) });

/** Treats '', 'null', 'undefined' (legacy habits) as null. */
const clean = (v) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === "" || s === "null" || s === "undefined" ? null : s;
};

module.exports = { sql, q, one, qAll, tx, json, clean };

// Tamper-evident audit log per organisation.
// Each entry stores hash = sha256(prevHash + canonical(entry body)). Entries and the head
// pointer are written in one DynamoDB transaction conditioned on the previous head, so the
// chain is strictly ordered even under concurrent writers. A daily job anchors every org's
// head hash to an S3 Object Lock bucket (see jobs/anchor).
import { canonical, sha256 } from "./crypto.mjs";
import { ddb, get, query, nowIso } from "./db.mjs";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { env } from "./config.mjs";

export const GENESIS = "0".repeat(64);
const pad = (n) => String(n).padStart(12, "0");

export function entryHash(prevHash, body) {
  return sha256(prevHash + canonical(body));
}

/**
 * Append an event. `actor` = { sub, email } or { system: "job-name" }.
 * Returns the stored entry.
 */
export async function appendAudit(orgId, { type, actor, ref, data = {} }) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const head = await get(`ORG#${orgId}`, "AUDITHEAD");
    const seq = (head?.seq || 0) + 1;
    const prevHash = head?.hash || GENESIS;
    const body = {
      seq, at: nowIso(), type,
      actor: actor?.system ? { system: actor.system } : { sub: actor?.sub, email: actor?.email },
      ref: ref || null, data,
    };
    const hash = entryHash(prevHash, body);
    try {
      await ddb.send(new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: env.table(), Item: { PK: `ORG#${orgId}`, SK: `AUDIT#${pad(seq)}`, ...body, prevHash, hash }, ConditionExpression: "attribute_not_exists(PK)" } },
          {
            Update: {
              TableName: env.table(), Key: { PK: `ORG#${orgId}`, SK: "AUDITHEAD" },
              UpdateExpression: "SET #s = :s, #h = :h, #a = :a, GSI2PK = :g2, GSI2SK = :org",
              ConditionExpression: head ? "#s = :prev" : "attribute_not_exists(PK)",
              ExpressionAttributeNames: { "#s": "seq", "#h": "hash", "#a": "at" },
              ExpressionAttributeValues: { ":s": seq, ":h": hash, ":a": body.at, ":g2": "AUDITHEAD", ":org": orgId, ...(head ? { ":prev": head.seq } : {}) },
            },
          },
        ],
      }));
      return { ...body, prevHash, hash };
    } catch (e) {
      if (e?.name === "TransactionCanceledException" && attempt < 5) {
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 80 * (attempt + 1)));
        continue;
      }
      throw e;
    }
  }
  throw new Error("audit append failed after retries");
}

/** Verify a list of entries in order; returns { ok, brokenAt, head }. Pure function. */
export function verifyEntries(entries) {
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const { prevHash, hash, PK, SK, ...rest } = e;
    const body = { seq: rest.seq, at: rest.at, type: rest.type, actor: rest.actor, ref: rest.ref ?? null, data: rest.data ?? {} };
    if (prevHash !== prev || entryHash(prev, body) !== hash || body.seq !== i + 1) {
      return { ok: false, brokenAt: body.seq ?? i + 1, head: prev };
    }
    prev = hash;
  }
  return { ok: true, brokenAt: null, head: prev, count: entries.length };
}

export async function listAudit(orgId, { max = 5000 } = {}) {
  return query(`ORG#${orgId}`, { prefix: "AUDIT#", max });
}

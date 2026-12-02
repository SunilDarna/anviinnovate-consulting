// DynamoDB single-table access. Key design is documented in docs/trust/data-model.md.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand,
  DeleteCommand, TransactWriteCommand, BatchWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { env } from "./config.mjs";

export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true, convertClassInstanceToMap: true },
});
const T = () => env.table();

export const nowIso = () => new Date().toISOString();
export const ttlIn = (seconds) => Math.floor(Date.now() / 1000) + seconds;

export async function get(PK, SK) {
  const r = await ddb.send(new GetCommand({ TableName: T(), Key: { PK, SK } }));
  return r.Item || null;
}

export async function put(item, { ifNotExists = false } = {}) {
  await ddb.send(new PutCommand({
    TableName: T(), Item: item,
    ...(ifNotExists ? { ConditionExpression: "attribute_not_exists(PK)" } : {}),
  }));
  return item;
}

export async function del(PK, SK) {
  await ddb.send(new DeleteCommand({ TableName: T(), Key: { PK, SK } }));
}

/** Set fields (object) on an item; optional condition expression and values. */
export async function update(PK, SK, fields, { condition, values = {}, names = {}, returnNew = true } = {}) {
  const sets = [], removes = [];
  const EAN = { ...names }, EAV = { ...values };
  let i = 0;
  for (const [k, v] of Object.entries(fields)) {
    const n = `#f${i}`, val = `:v${i}`;
    EAN[n] = k;
    if (v === undefined) removes.push(n);
    else { sets.push(`${n} = ${val}`); EAV[val] = v; }
    i++;
  }
  const expr = [sets.length ? `SET ${sets.join(", ")}` : "", removes.length ? `REMOVE ${removes.join(", ")}` : ""].filter(Boolean).join(" ");
  const r = await ddb.send(new UpdateCommand({
    TableName: T(), Key: { PK, SK }, UpdateExpression: expr,
    ExpressionAttributeNames: EAN,
    ...(Object.keys(EAV).length ? { ExpressionAttributeValues: EAV } : {}),
    ...(condition ? { ConditionExpression: condition } : {}),
    ReturnValues: returnNew ? "ALL_NEW" : "NONE",
  }));
  return r.Attributes;
}

/** Query a partition (optionally by SK prefix). Pages through up to `max` items. */
export async function query(PK, { prefix, index, pkName = "PK", skName = "SK", max = 1000, forward = true, limit } = {}) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new QueryCommand({
      TableName: T(), IndexName: index,
      KeyConditionExpression: prefix ? `#pk = :pk AND begins_with(#sk, :sk)` : `#pk = :pk`,
      ExpressionAttributeNames: prefix ? { "#pk": pkName, "#sk": skName } : { "#pk": pkName },
      ExpressionAttributeValues: prefix ? { ":pk": PK, ":sk": prefix } : { ":pk": PK },
      ScanIndexForward: forward, ExclusiveStartKey, Limit: limit,
    }));
    items.push(...(r.Items || []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey && items.length < max && !limit);
  return items.slice(0, max);
}

export async function transact(items) {
  await ddb.send(new TransactWriteCommand({ TransactItems: items.map((x) => ({ ...x, [Object.keys(x)[0]]: { TableName: T(), ...x[Object.keys(x)[0]] } })) }));
}

export async function batchPut(items) {
  for (let i = 0; i < items.length; i += 25) {
    let req = { [T()]: items.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } })) };
    for (let attempt = 0; attempt < 5 && req && Object.keys(req).length; attempt++) {
      const r = await ddb.send(new BatchWriteCommand({ RequestItems: req }));
      req = r.UnprocessedItems && Object.keys(r.UnprocessedItems).length ? r.UnprocessedItems : null;
      if (req) await new Promise((res) => setTimeout(res, 100 * 2 ** attempt));
    }
  }
}

/** Atomic counter with TTL — used for rate limiting. Returns the new count. */
export async function incr(PK, SK, ttlSeconds) {
  const r = await ddb.send(new UpdateCommand({
    TableName: T(), Key: { PK, SK },
    UpdateExpression: "ADD #c :one SET #ttl = if_not_exists(#ttl, :ttl)",
    ExpressionAttributeNames: { "#c": "count", "#ttl": "ttl" },
    ExpressionAttributeValues: { ":one": 1, ":ttl": ttlIn(ttlSeconds) },
    ReturnValues: "UPDATED_NEW",
  }));
  return r.Attributes.count;
}

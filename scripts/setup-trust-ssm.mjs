#!/usr/bin/env node
/**
 * Provision `/anvi/trust/razorpay` (with auto-created INR & USD Razorpay Plans)
 * and `/anvi/trust/whatsapp` in AWS SSM (ap-south-1).
 *
 * Usage:
 *   RAZORPAY_KEY_ID=rzp_... RAZORPAY_KEY_SECRET=... RAZORPAY_WEBHOOK_SECRET=... \
 *   WHATSAPP_TOKEN=... WHATSAPP_PHONE_NUMBER_ID=... \
 *   node scripts/setup-trust-ssm.mjs [--dry-run]
 */

import { execFileSync } from "node:child_process";
import { PLANS, PAID_PLANS } from "../services/trust/src/lib/plans.mjs";

const REGION = "ap-south-1";
const DRY_RUN = process.argv.includes("--dry-run");

async function rzpRequest(keyId, keySecret, method, path, body) {
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Razorpay ${method} ${path} failed (${res.status}): ${JSON.stringify(data)}`);
  return data;
}

function putSsm(name, jsonObj) {
  if (DRY_RUN) {
    console.log(`[dry-run] Would write SSM ${name} (${Object.keys(jsonObj).join(", ")})`);
    return;
  }
  execFileSync("aws", [
    "ssm", "put-parameter",
    "--region", REGION,
    "--name", name,
    "--type", "SecureString",
    "--overwrite",
    "--value", JSON.stringify(jsonObj),
  ], { stdio: "inherit" });
  console.log(`Updated SSM ${name} in ${REGION}`);
}

async function main() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || "";

  if (keyId && keySecret) {
    const existing = DRY_RUN ? { items: [] } : await rzpRequest(keyId, keySecret, "GET", "/plans?count=100");
    const byKey = new Map();
    for (const p of existing.items || []) {
      byKey.set(`${p.item?.name}|${p.item?.currency}|${p.item?.amount}`, p.id);
    }

    const plansMap = {};
    for (const key of PAID_PLANS) {
      const def = PLANS[key];
      for (const cur of ["INR", "USD"]) {
        const major = cur === "USD" ? def.usd : def.inr;
        const amountMinor = major * 100;
        const itemName = `Anvi ${def.name} (${cur})`;
        const lookup = `${itemName}|${cur}|${amountMinor}`;
        let planId = byKey.get(lookup);
        if (!planId) {
          if (DRY_RUN) {
            planId = `plan_dry_${key}_${cur}`;
          } else {
            const created = await rzpRequest(keyId, keySecret, "POST", "/plans", {
              period: "monthly",
              interval: 1,
              item: { name: itemName, amount: amountMinor, currency: cur, description: `Anvi Innovate ${def.name} monthly plan` },
            });
            planId = created.id;
          }
        }
        plansMap[`${key}_${cur}`] = planId;
        if (cur === "INR") plansMap[key] = planId;
      }
    }
    putSsm("/anvi/trust/razorpay", { keyId, keySecret, webhookSecret, plans: plansMap });
  } else {
    console.log("Skipping /anvi/trust/razorpay (set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to configure).");
  }

  const waToken = process.env.WHATSAPP_TOKEN;
  const waPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (waToken && waPhoneId) {
    putSsm("/anvi/trust/whatsapp", {
      token: waToken,
      phoneNumberId: waPhoneId,
      template: process.env.WHATSAPP_TEMPLATE || "anvi_alert",
      lang: process.env.WHATSAPP_LANG || "en",
    });
  } else {
    console.log("Skipping /anvi/trust/whatsapp (set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID to configure).");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

#!/usr/bin/env node
// Writes DEPLOYMENTS[<chainId>] in packages/core/src/deployments.ts from a Deploy.s.sol output file
// (contracts/deployments/<chainId>.json). Idempotent. Usage: node scripts/patch-deployments.mjs <json> [--out <file>]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [json, flag, outArg] = process.argv.slice(2);
if (!json) throw new Error("usage: patch-deployments.mjs <contracts/deployments/<chainId>.json> [--out <file>]");
const d = JSON.parse(readFileSync(json, "utf8"));
const addr = (k) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(d[k] ?? "")) throw new Error(`deployment JSON: bad ${k}`);
  return d[k];
};
const chainId = Number(d.chainId);
const entry = [
  `  ${chainId}: {`,
  `    chainId: ${chainId},`,
  `    agentId: "${addr("agentId")}",`,
  `    skillRegistry: "${addr("skillRegistry")}",`,
  `    countersign: "${addr("countersign")}",`,
  ...(d.guardedExecutor ? [`    guardedExecutor: "${addr("guardedExecutor")}",`] : []),
  `    deployBlock: ${BigInt(d.deployBlock)}n,`,
  `  },`,
].join("\n");
const file = process.env.DEPLOYMENTS_TS ?? join(root, "packages/core/src/deployments.ts");
const src = readFileSync(file, "utf8");
const re = /export const DEPLOYMENTS: Partial<Record<number, Deployment>> = \{[\s\S]*?\n?\};/;
if (!re.test(src)) throw new Error("DEPLOYMENTS declaration not found");
const current = /export const DEPLOYMENTS: Partial<Record<number, Deployment>> = \{([\s\S]*?)\n?\};/.exec(src)[1];
const others = current.split(/\n(?=  \d+: \{)/).filter((b) => b.trim() && !b.trim().startsWith(`${chainId}:`)).join("\n");
const body = [others.trim() ? others.replace(/^\n/, "") : "", entry].filter(Boolean).join("\n");
writeFileSync(flag === "--out" && outArg ? outArg : file, src.replace(re, `export const DEPLOYMENTS: Partial<Record<number, Deployment>> = {\n${body}\n};`));
console.log(`DEPLOYMENTS[${chainId}] written`);

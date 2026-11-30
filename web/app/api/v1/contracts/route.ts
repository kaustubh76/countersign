import { NextResponse } from "next/server";
import { getAddress, isAddress, type Address } from "viem";
import { analyzeForCheck } from "@/lib/rl4";

export const runtime = "nodejs";
export const maxDuration = 60;

// Best-effort per-instance rate limit: each address costs a few Sourcify and RPC reads.
const hits = new Map<string, { n: number; t: number }>();
function limited(ip: string): boolean {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.t > 60_000) {
    hits.set(ip, { n: 1, t: now });
    return false;
  }
  h.n++;
  return h.n > 6;
}

/**
 * POST /api/v1/contracts {addresses}: RL4's view of BNB Smart Chain contracts (verified or not, proxy, owner,
 * owner powers, source hash), never their source. The /check local-folder mode sends only these public
 * addresses, so the skill's files stay in the browser.
 */
export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (limited(ip)) return NextResponse.json({ error: "too many lookups; try again in a minute" }, { status: 429 });
  let raw: unknown;
  try {
    raw = ((await req.json()) as { addresses?: unknown }).addresses;
  } catch {
    return NextResponse.json({ error: 'send JSON: {"addresses": ["0x…"]}' }, { status: 400 });
  }
  if (!Array.isArray(raw) || raw.length === 0) return NextResponse.json({ error: "addresses must be a non-empty list" }, { status: 400 });
  if (raw.length > 16) return NextResponse.json({ error: "at most 16 addresses" }, { status: 400 });
  const bad = raw.find((a) => typeof a !== "string" || !isAddress(a, { strict: false }));
  if (bad !== undefined) return NextResponse.json({ error: `not an address: ${String(bad).slice(0, 60)}` }, { status: 400 });
  const addresses = [...new Set(raw.map((a) => getAddress((a as string).toLowerCase() as Address)))];
  return NextResponse.json({ chainId: 56, contracts: await analyzeForCheck(addresses) });
}

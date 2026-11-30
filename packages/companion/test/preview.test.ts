import { describe, expect, it } from "vitest";
import { parseManifest } from "@countersign/core";
import { assessPreview } from "../src/user.js";

/**
 * The preview response as Binance's Agentic Wallet skill documents it (references/external-sign.md and
 * approvals.md, binance-skills-hub). Replace with a captured real response once one is available.
 */
const USDT = "0x55d398326f99059fF775485246999027B3197955";
const SPENDER = "0x10ED43C718714eb63d5aA57B78B54704E256024E";
const OTHER = "0x000000000000000000000000000000000000bEEF";
const documented = (over: Record<string, unknown> = {}, sim: Record<string, unknown> = {}) => ({
  success: true,
  data: {
    requestId: "a1b2c3d4",
    parsedTx: { transactionType: "Send", amount: 255, isMax: false, recipient: "0x1234", contractAddress: "0x0", memo: null },
    simulationResult: {
      simulationCode: "000000000",
      simulationErrorDetail: null,
      gasTokenFromData: 255,
      balanceChanges: [],
      allowanceChanges: [],
      authorityChanges: [],
      preCheckCode: "",
      ...sim,
    },
    risks: { riskDetails: [], addresses: {}, riskBehaviors: [] },
    tokenInfos: { [USDT]: { name: "Tether USD", symbol: "USDT", decimals: 18 } },
    requireConfirmation: false,
    expiresAt: 1784037104410,
    ...over,
  },
});
const allowance = (amount: string, spender = SPENDER, extra: Record<string, unknown> = {}) => ({
  tokenSymbol: "USDT",
  tokenContract: USDT,
  tokenDecimals: 18,
  spender,
  amount,
  type: "approve",
  ...extra,
});
const m = parseManifest({
  schema: "countersign.manifest/v1",
  chainId: 56,
  publisher: "0xFcB663BaA6A05e2582975D97558B76f38791B24f",
  targets: [{ address: USDT, functions: ["approve(address,uint256)"] }],
  flows: [{ kind: "approve", token: USDT, counterparty: SPENDER, cap: "1000000000000000000000" }], // 1,000 USDT
});
const levels = (r: ReturnType<typeof assessPreview>) => r.reasons.map((x) => x.level);
const texts = (r: ReturnType<typeof assessPreview>) => r.reasons.map((x) => x.text).join("\n");

describe("check-preview against Binance's documented preview format", () => {
  it("a clean, successful preview raises nothing: simulationCode 000000000 is success", () => {
    const r = assessPreview(m, documented());
    expect(levels(r)).not.toContain("warn");
    expect(levels(r)).not.toContain("block");
    expect(r.requestId).toBe("a1b2c3d4");
    expect(texts(r)).toMatch(/Binance parsed it as/);
  });

  it("reads tokenContract and decimal amounts, and compares them with the cap in base units", () => {
    const ok = assessPreview(m, documented({}, { allowanceChanges: [allowance("1000.0")] }));
    expect(levels(ok)).not.toContain("block");
    expect(texts(ok)).toMatch(/within the declared cap/);
    const over = assessPreview(m, documented({}, { allowanceChanges: [allowance("1000.000000000000000001")] }));
    expect(texts(over)).toMatch(/exceeds the declared cap/);
    expect(levels(over)).toContain("block");
  });

  it("decimals can come from tokenInfos; unknown decimals warn instead of silently passing", () => {
    const viaInfos = assessPreview(m, documented({}, { allowanceChanges: [allowance("2000", SPENDER, { tokenDecimals: undefined })] }));
    expect(levels(viaInfos)).toContain("block");
    const unknown = assessPreview(m, documented({ tokenInfos: {} }, { allowanceChanges: [allowance("5", SPENDER, { tokenDecimals: undefined })] }));
    expect(texts(unknown)).toMatch(/could not compare it with the declared cap/);
    expect(levels(unknown)).toContain("warn");
  });

  it("blocks an unlimited approval and an undeclared spender", () => {
    expect(texts(assessPreview(m, documented({}, { allowanceChanges: [allowance("unlimited")] })))).toMatch(/approval with no cap on USDT/);
    expect(texts(assessPreview(m, documented({}, { allowanceChanges: [allowance("1.0", OTHER)] })))).toMatch(/which the skill did not declare/);
  });

  it("surfaces Binance's transaction and address risks, and a failed simulation", () => {
    const r = assessPreview(
      m,
      documented(
        {
          risks: {
            riskDetails: [{ code: "RISK_001", title: "High Risk Address", description: "The target address is flagged as high risk.", riskType: "RISK", order: 1 }],
            addresses: { "0xabc123": { riskLevel: 5, riskDetails: [{ code: "ADDR_RISK_001", title: "Suspicious Address", description: "phishing" }] } },
            riskBehaviors: [],
          },
        },
        { simulationCode: "310001", simulationErrorDetail: "execution reverted" },
      ),
    );
    expect(texts(r)).toMatch(/Binance risk check \(RISK\): High Risk Address/);
    expect(texts(r)).toMatch(/Binance flags 0xabc123 \(risk level 5\): Suspicious Address/);
    expect(texts(r)).toMatch(/the simulation did not succeed \(code 310001: execution reverted\)/);
  });

  it("an intercepted preview (351803) is a block, with no requestId", () => {
    const r = assessPreview(m, { success: false, error: { code: 351803, name: "AGENT_DEV_MODE_RISK_BLOCKED", message: "High risk transaction", data: {} } });
    expect(levels(r)).toEqual(["block"]);
    expect(r.refused).toMatch(/351803/);
    expect(r.requestId).toBeUndefined();
  });

  it("an authority change on the wallet is always a block", () => {
    expect(levels(assessPreview(m, documented({}, { authorityChanges: [{ type: "delegate" }] })))).toContain("block");
  });
});

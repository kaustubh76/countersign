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

/**
 * Binance's Web3 Wallet API simulate schema (binance-web3-connector, SimulateTransactionsResponseData*). The
 * balance and allowance entries are copied from its published SDK test (clients/web3-wallet TransactionApiTest).
 */
const SDK_TOKEN = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const SDK_OWNER = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const SDK_SPENDER = "0x1111111254EEB25477B68fb85Ed929f73A960582";
const sdkBalance = { contractAddress: SDK_TOKEN, tokenType: "ERC20", change: "-1000000", owner: SDK_OWNER };
const sdkAllowance = { tokenAddress: SDK_TOKEN, owner: SDK_OWNER, spender: SDK_SPENDER, preAmount: "0", postAmount: "1000000" };
const sdkManifest = (cap: string) =>
  parseManifest({
    schema: "countersign.manifest/v1",
    chainId: 56,
    publisher: "0xFcB663BaA6A05e2582975D97558B76f38791B24f",
    targets: [{ address: SDK_SPENDER, functions: ["swap(address,uint256)"] }],
    flows: [{ kind: "approve", token: SDK_TOKEN, counterparty: SDK_SPENDER, cap }],
  });
const wallet = SDK_OWNER as `0x${string}`;

describe("check-preview against Binance's Web3 Wallet simulate schema", () => {
  it("reads tokenAddress and postAmount (base units) against the declared cap", () => {
    const within = assessPreview(sdkManifest("1000000"), documented({}, { allowanceChanges: [sdkAllowance] }));
    expect(texts(within)).toMatch(/is within the declared cap/);
    expect(levels(within)).not.toContain("block");
    const over = assessPreview(sdkManifest("999999"), documented({}, { allowanceChanges: [sdkAllowance] }));
    expect(texts(over)).toMatch(/exceeds the declared cap/);
    expect(levels(over)).toContain("block");
    const max = assessPreview(sdkManifest("1000000"), documented({}, { allowanceChanges: [{ ...sdkAllowance, postAmount: (2n ** 256n - 1n).toString() }] }));
    expect(texts(max)).toMatch(/approval with no cap/);
  });

  it("a revoke or a lower allowance is never blocked, whoever the spender", () => {
    for (const a of [
      allowance("0", OTHER),
      allowance("0.0", OTHER, { tokenDecimals: undefined }),
      { tokenAddress: USDT, spender: OTHER, preAmount: "5000", postAmount: "0" },
      { tokenAddress: USDT, spender: OTHER, preAmount: "5000", postAmount: "10" },
    ]) {
      const r = assessPreview(m, documented({}, { allowanceChanges: [a] }));
      expect(levels(r)).not.toContain("block");
      expect(texts(r)).toMatch(/(revokes|lowers) the( USDT)? allowance/);
    }
  });

  it("holds token outflows to the declared flows: within, over, undeclared", () => {
    const sim = { balanceChanges: [sdkBalance] };
    const ok = assessPreview(sdkManifest("1000000"), documented({}, sim), { wallet });
    expect(texts(ok)).toMatch(/leaves the wallet, within the declared cap/);
    expect(levels(ok)).not.toContain("block");
    const over = assessPreview(sdkManifest("999999"), documented({}, sim), { wallet });
    expect(texts(over)).toMatch(/1000000 base units of .* leaving the wallet, more than the declared cap \(999999/);
    expect(levels(over)).toContain("block");
    const undeclared = assessPreview(m, documented({}, sim), { wallet });
    expect(texts(undeclared)).toMatch(/a token the skill did not declare/);
    expect(levels(undeclared)).toContain("block");
  });

  it("decimal outflows are scaled by tokenInfos before the comparison", () => {
    const r = assessPreview(m, documented({}, { balanceChanges: [{ tokenContract: USDT, amount: "-2000" }] }));
    expect(texts(r)).toMatch(/2000 USDT leaving the wallet, more than the declared cap/);
    expect(levels(r)).toContain("block");
  });

  it("another address's change is skipped with --from; without it an outflow only warns", () => {
    const sim = { balanceChanges: [sdkBalance] };
    const other = assessPreview(m, documented({}, sim), { wallet: OTHER as `0x${string}` });
    expect(texts(other)).not.toMatch(/leaving the wallet/);
    const unknown = assessPreview(m, documented({}, sim));
    expect(texts(unknown)).toMatch(/pass --from <wallet>/);
    expect(levels(unknown)).not.toContain("block");
  });

  it("native BNB is shown, not judged; inflows are shown", () => {
    for (const contractAddress of ["", "0x0000000000000000000000000000000000000000", "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"]) {
      const r = assessPreview(m, documented({}, { balanceChanges: [{ contractAddress, change: "-5000000000000000000", owner: SDK_OWNER }] }), { wallet });
      expect(texts(r)).toMatch(/sends 5 BNB; native value is checked exactly by check-call/);
      expect(levels(r)).not.toContain("block");
    }
    const inflow = assessPreview(m, documented({}, { balanceChanges: [{ ...sdkBalance, change: "250", owner: SDK_OWNER }] }), { wallet });
    expect(texts(inflow)).toMatch(/receives 250 base units/);
  });

  it("an unrecognised balance change warns instead of passing silently", () => {
    const r = assessPreview(m, documented({}, { balanceChanges: [{ symbol: "USDT", diff: "-5" }] }));
    expect(texts(r)).toMatch(/balance change in an unrecognised format/);
    expect(levels(r)).toContain("warn");
  });

  it("a FAILED status warns with its reason; 351805 is a failed simulation", () => {
    const failed = assessPreview(m, documented({}, { status: "FAILED", failReason: "execution reverted: ERC20InsufficientBalance" }));
    expect(texts(failed)).toMatch(/status FAILED: execution reverted: ERC20InsufficientBalance/);
    const sim = assessPreview(m, { success: false, error: { code: 351805, name: "SIMULATION_FAILED", message: "The transaction ran out of gas.", data: { blockReason: "out of gas" } } });
    expect(texts(sim)).toMatch(/^the simulation failed \(351805 SIMULATION_FAILED\): The transaction ran out of gas\.; out of gas$/);
    expect(levels(sim)).toEqual(["block"]);
  });
});

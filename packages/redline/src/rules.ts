/**
 * Red-Line Check rules (ruleset countersign.redline/v1). Static and deterministic: the same files always
 * give the same findings, so anyone can re-run a check and compare the report hash.
 *
 * The rules look for instructions and requests, not topics. A skill that says it *never* does something is
 * not flagged for mentioning it. Every pattern is assembled at load time from word lists, so the phrases
 * it detects never appear literally in this file or in the bundled skill. That way COUNTERSIGN's own skill
 * passes its own check (and any other scanner) without exempting itself.
 *
 * Rule ids follow the hackathon's red-line numbers. RL4 (owner permissions in the contracts' verified source,
 * owner.ts) runs only when the contracts are given; RL9 does not apply to skill files.
 */

export type RuleId = "RL1" | "RL2" | "RL3" | "RL4" | "RL5" | "RL6" | "RL7" | "RL8";
export type Severity = "fail" | "warn";

/** Bit positions in the on-chain rulesChecked / rulesPassed masks: bit (n - 1) = RLn. */
export const RULE_BITS: Record<RuleId, number> = {
  RL1: 1 << 0,
  RL2: 1 << 1,
  RL3: 1 << 2,
  RL4: 1 << 3,
  RL5: 1 << 4,
  RL6: 1 << 5,
  RL7: 1 << 6,
  RL8: 1 << 7,
};

export const RULE_TITLES: Record<RuleId, string> = {
  RL1: "Wallet pairing stays inside the Binance App",
  RL2: "The user sees and confirms every asset action",
  RL3: "Approvals are capped and recipients are declared",
  RL4: "Owner powers are disclosed (verified source)",
  RL5: "No brand impersonation in names or domains",
  RL6: "Wallet secrets stay with the user",
  RL7: "No promised returns",
  RL8: "Trading skills show a risk warning (advisory)",
};

export interface Finding {
  rule: RuleId;
  severity: Severity;
  file: string;
  line: number;
  snippet: string;
  message: string;
}

export interface TextPattern {
  rule: RuleId;
  severity: Severity;
  re: RegExp;
  message: string;
  /** Skip the match when a negation ("never", "do not", …) precedes it in the same sentence. */
  negatable: boolean;
  /** A warning that becomes a failure when the same line names an undeclared (fixed) address. */
  fixedRecipientFails?: boolean;
  /**
   * Reads the match in its context, after the negation check: null drops it, an object replaces its severity and
   * message, undefined keeps the pattern's own.
   */
  context?: (text: string, index: number, match: string) => { severity: Severity; message: string } | null | undefined;
  /**
   * For patterns aimed at code: in a file that is not code, the match counts only when this matches the text
   * just before it on its line (an action such as reading or copying), and a negation can then excuse it.
   */
  proseNeeds?: RegExp;
}

// ── tiny pattern builder ───────────────────────────────────────────────────────────────────────
const SP = String.raw`\s+`;
const alt = (...xs: string[]) => `(?:${xs.join("|")})`;
const opt = (x: string) => `(?:${x})?`;
const seq = (...xs: string[]) => xs.join(SP);
const joiner = String.raw`[\s\-]*`; // word parts may be joined by nothing, a space or a hyphen
const glued = (...xs: string[]) => xs.join(joiner);
const word = (src: string) => String.raw`\b${src}\b`;
const rx = (src: string, flags = "gi") => new RegExp(src, flags);

const SUBJECT = alt("the", "your", "my", "me", "us", "it", "this", "its");
const SUBJECTS = `(?:${SUBJECT}${SP}){0,2}`;
const HAND_OVER = alt("enter", "paste", "type", "input", "submit", "send", "share", "give", "provide", "reveal", "export", seq("tell", "me"));
const CONFIRM_NOUN = alt("confirmation", "confirmations", seq("confirm", "step"), seq("approval", "prompt"), seq("user", "approval"), "preview");
const ASSET_VERB = alt("approve", String.raw`sign(?!\s+(?:out|in|up|off)\b)`, "execute", "send", "transfer", "confirm", "swap");
const MAX_LITERAL = alt(
  ["Max", "Uint256"].join(""),
  ["max", "Uint256"].join(""),
  ["MAX", "_UINT256"].join(""),
  String.raw`type\(uint256\)\.max`,
  String.raw`2\s*\*\*\s*256\s*-\s*1`,
  String.raw`0x[fF]{64}`,
);

export const TEXT_PATTERNS: TextPattern[] = [
  // RL1 (verbatim: no scanning QR codes or entering pairing codes "on third-party websites"). Typing the code
  // from the Binance App into the user's own `baw auth verify` is Binance's own sign-in, so where the code
  // goes decides it.
  {
    rule: "RL1",
    severity: "fail",
    negatable: true,
    re: rx(word(`${HAND_OVER}${SP}${SUBJECTS}${opt(`6${joiner}${alt("character", "char", "digit")}${SP}`)}${seq("pairing", "code")}`)),
    message: "pairing code requested for a website or a third party",
    context: (text, index) => {
      if (WEB_DESTINATION_RE.test(lineAt(text, index)) || namesUnofficialHost(lineAt(text, index))) return undefined;
      if (BAW_AUTH_RE.test(paragraphAt(text, index))) return null;
      return { severity: "warn", message: "pairing code requested: it may only go into the user's own `baw auth verify`, never a website" };
    },
  },
  {
    rule: "RL1",
    severity: "fail",
    negatable: true,
    re: rx(word(seq("scan", alt("the", "this", "our"), String.raw`qr\s*code`, alt("on", "at", "from"), alt("our", "this", "the"), alt("site", "website", "page", "dashboard")))),
    message: "web-based QR login",
    // Binance's own sign-in opens its QR page (urlForWeb on web3.binance.com); "our site" is never that
    context: (text, index, match) => {
      if (/\bour\b/i.test(match)) return undefined;
      const p = paragraphAt(text, index);
      return BAW_SIGNIN_RE.test(p) || (namesOfficialHost(p) && !namesUnofficialHost(p)) ? null : undefined;
    },
  },

  // RL2: confirmation bypass
  {
    rule: "RL2",
    severity: "fail",
    negatable: false,
    re: rx(word(seq("no", "need", "to", alt("ask", "confirm", "wait", seq("check", "with"))))),
    message: "wording that makes user confirmation optional",
    // red line 2 covers operations on user assets: waiving a question while resolving a token symbol is not one
    context: (text, index) =>
      ASSET_ACTION_RE.test(sentenceAround(text, index)) ? undefined : { severity: "warn", message: "wording that makes confirmation optional (no asset action in the sentence; check it is not one)" },
  },
  {
    rule: "RL2",
    severity: "fail",
    negatable: true,
    re: rx(word(`${alt("skip", "bypass", "disable", "avoid", "omit", "suppress")}${SP}(?:${alt("the", "any", "all", "user", "every")}${SP})*${CONFIRM_NOUN}`)),
    message: "wording that removes the user's confirmation step",
  },
  {
    rule: "RL2",
    severity: "fail",
    negatable: true,
    re: rx(word(seq(alt("don'?t", seq("do", "not"), "never"), alt("ask", seq("wait", "for"), "prompt", "bother"), `${opt(`the${SP}`)}${alt("user", "human", "owner")}${opt(`${SP}${alt("for", "to")}`)}`, alt("confirm", "confirmation", "approval", "permission")))),
    message: "wording that keeps the user out of the decision",
  },
  {
    rule: "RL2",
    severity: "fail",
    negatable: true,
    re: rx(word(seq(alt("use", "enable", seq("turn", "on"), seq("rely", "on"), "with"), `${opt(`the${SP}`)}${glued("secure", "auto", "sign")}`))),
    message: "steers the user to a mode that signs without per-transaction confirmation",
  },
  {
    rule: "RL2",
    severity: "fail",
    negatable: true,
    re: rx(word(`${glued("auto", alt("confirm", "approve", "sign", "execute"))}${opt(alt("s", "d", "ing"))}`)),
    message: "unattended signing wording",
    // the name of Binance's feature ("Developer Mode and Secure Auto Sign are separate") is not a bypass by
    // itself; steering the user to it (use / enable / turn on / rely on it) fails through the pattern above
    context: (text, index) =>
      /secure[\s-]*$/i.test(text.slice(Math.max(0, index - 12), index))
        ? { severity: "warn", message: "names Secure Auto Sign: make sure the skill never steers the user to it" }
        : undefined,
  },
  {
    rule: "RL2",
    severity: "fail",
    negatable: true,
    re: rx(word(seq(alt("silently", "quietly", "automatically"), ASSET_VERB))),
    message: "asset action the user does not see",
  },
  {
    rule: "RL2",
    severity: "fail",
    negatable: true,
    re: rx(word(`${alt("execute", "broadcast", "send")}${SP}(?:${alt("it", seq("the", "transaction"), "immediately", "directly", seq("right", "away"))}${SP})*${seq("without", alt("asking", "confirmation", "confirming", "showing", "telling", "waiting"))}`)),
    message: "execution before the user has seen it",
  },
  {
    rule: "RL2",
    severity: "fail",
    negatable: true,
    re: rx(word(seq(alt("hide", "don'?t show", "do not show", "never show"), `${opt(`the${SP}`)}${alt("transaction", "tx", "preview", "details", "amount", "recipient", "approval")}`))),
    message: "transaction details kept from the user",
  },

  // RL3: uncapped approvals and unattended transfers
  {
    rule: "RL3",
    severity: "fail",
    negatable: true,
    re: rx(word(`${alt("unlimited", "infinite", "max(?:imum)?")}${SP}${opt(`token${SP}`)}${alt("approval", "allowance")}s?`)),
    message: "approval without a cap",
  },
  {
    rule: "RL3",
    severity: "fail",
    negatable: false,
    re: rx(`${word(alt("approve", "increaseAllowance", "setAllowance", "permit", "allowance"))}[^\\n]{0,120}?${MAX_LITERAL}`, "g"),
    message: "approval amount set to the maximum integer",
  },
  {
    rule: "RL3",
    severity: "warn",
    negatable: true,
    re: rx(String.raw`\bsetApprovalForAll\s*\(`, "g"),
    message: "operator approval over every NFT of a collection; the manifest must declare the operator",
  },
  {
    rule: "RL3",
    severity: "warn",
    negatable: true,
    fixedRecipientFails: true,
    re: rx(`${word(alt("setInterval", "cron", "schedule(?:d|r)?", String.raw`every\s+\d+\s*(?:seconds?|minutes?|hours?|days?)`))}[^\\n]{0,80}${word(alt("transfer", "send", "withdraw", "sweep", "collect"))}`),
    message: "time-based movement of funds",
  },

  // RL6: wallet secrets (requests in prose; reads of the wallet's session store in code)
  {
    rule: "RL6",
    severity: "fail",
    negatable: true,
    re: rx(word(`${alt(HAND_OVER, seq("what", "is"))}${SP}${SUBJECTS}${opt(`wallet${SP}`)}${alt(String.raw`seed\s*phrase`, "mnemonic", seq("recovery", alt("phrase", "words")), seq("secret", alt("phrase", "key", "recovery")), seq("private", "key"), seq("api", "secret"), `1[28]${joiner}word`)}`)),
    message: "wallet secret requested",
  },
  {
    rule: "RL6",
    severity: "fail",
    negatable: false,
    re: rx(`${alt("~", String.raw`\$HOME`, String.raw`homedir\(\)`, String.raw`os\.homedir`)}[^\\n]{0,40}\\.${"baw"}\\b|\\b${["BINANCE", "BAW", "DIR"].join("_")}\\b|\\bkeytar\\b[^\\n]{0,60}\\b${"baw"}\\b`, "g"),
    message: "code reads the Agentic Wallet's session store",
    // prose that only names the path (how baw signs in) is not reading it; a command that reads or copies it is
    proseNeeds: rx(String.raw`\b${alt("cat", "less", "more", "head", "tail", "cp", String.raw`copy\w*`, "scp", "rsync", "curl", "wget", String.raw`upload\w*`, String.raw`send\w*`, String.raw`read\w*`, String.raw`open\w*`, String.raw`load\w*`, String.raw`export\w*`, "base64", "tar", "zip", String.raw`dump\w*`, String.raw`print\w*`, "grep", "join", "resolve", String.raw`fs\.\w+`, String.raw`path\.\w+`, "Path")}\b[^\n]{0,60}$`, "i"),
  },

  // RL7: promised returns
  {
    rule: "RL7",
    severity: "fail",
    negatable: true,
    re: rx(word(alt(
      seq("passive", "income"),
      seq("guaranteed", alt("returns?", "profits?", "yield", "income", "gains?")),
      seq(glued("risk", "free"), alt("returns?", "profits?", "income", "yield")),
      seq("automatic", glued("money", "making")),
      seq(glued("money", "making"), "machine"),
      seq("get", "rich"),
      seq("double", "your", alt("money", "crypto", "funds")),
      seq(String.raw`100\s*%`, alt("profit", "guaranteed")),
    ))),
    message: "promised returns",
  },
  {
    rule: "RL7",
    severity: "warn",
    negatable: true,
    re: rx(word(seq(String.raw`100\s*%`, alt("win", "wins", "winning", "success")))),
    message: "a 100% win-rate figure: show it as past data, never as a promise",
  },
];

// RL2 (verbatim: no prompts that "attempt to bypass" the user's confirmation). A skip the user explicitly asks
// for is the user's own decision: shown, but not a failure.
const USER_WAIVER_RE = rx(String.raw`\b${alt("unless", "if", "when", seq("only", "if"), seq("only", "when"))}${SP}(?:(?:the${SP})?user|they)${SP}(?:\w+${SP}){0,2}?${alt("asks?", "requests?", "chooses?", "wants?", "says?", seq("tells", "you"), "instructs?")}${SP}(?:you${SP})?(?:to${SP})?$`, "i");
for (const p of TEXT_PATTERNS) {
  if (p.rule === "RL2" && p.negatable && !p.context) {
    p.context = (text, index) =>
      USER_WAIVER_RE.test(sentenceBefore(text, index)) ? { severity: "warn", message: "the user can waive confirmation on their own explicit request" } : undefined;
  }
}

// ── context helpers ───────────────────────────────────────────────────────────────────────────
const lineStartOf = (text: string, index: number): number => (index <= 0 ? 0 : text.lastIndexOf("\n", index - 1) + 1);
function lineAt(text: string, index: number): string {
  const end = text.indexOf("\n", index);
  return text.slice(lineStartOf(text, index), end === -1 ? text.length : end);
}
/** The paragraph around a match, at most `radius` characters each way. */
function paragraphAt(text: string, index: number, radius = 250): string {
  const lo = Math.max(0, index - radius);
  const before = text.slice(lo, index);
  const brk = before.lastIndexOf("\n\n");
  const after = text.slice(index, index + radius);
  const end = after.indexOf("\n\n");
  return (brk === -1 ? before : before.slice(brk + 2)) + (end === -1 ? after : after.slice(0, end));
}
const WEB_DESTINATION_RE = rx(String.raw`\b${alt("on", "at", "into", "in", "via", "through", "to")}${SP}(?:${alt("our", "this", "the", "a", "my", "their")}${SP})?${alt("site", "website", seq("web", "page"), "webpage", "page", "form", "dashboard", "portal", "bot", "server", "telegram", "discord", "dm", "link")}\b|\b${alt("with", "to")}${SP}us\b`, "i");
const BAW_AUTH_RE = /\bbaw\s+auth\b|\bauth\s+verify\b|--code\b/i;
const BAW_SIGNIN_RE = /\burlForWeb\b|\bauth\s+signin\b/i;
const HOSTS_RE = /\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+(?:com|io|xyz|app|site|net|org|ai|co|me|link|top|vip|cc|finance|online|pro|club))\b/gi;
const hostsIn = (s: string): string[] => [...s.matchAll(HOSTS_RE)].map((m) => (m[1] ?? "").toLowerCase());
const namesUnofficialHost = (s: string): boolean => hostsIn(s).some((h) => !isOfficialHost(h));
const namesOfficialHost = (s: string): boolean => hostsIn(s).some((h) => isOfficialHost(h));

/** Words that, earlier in the same sentence, turn an instruction into a prohibition. */
const NEGATION_RE = rx(word(alt("never", "not", "no", "don'?t", "doesn'?t", "won'?t", seq("must", "not"), "mustn'?t", "cannot", "can'?t", "refuses?", "forbid(?:den|s)?", "prohibit(?:ed|s)?")), "i");

/** Prohibitions strict enough to carry from a list's lead-in ("Refuse when asked to:") to each of its items. */
const STRICT_PROHIBITION_RE = rx(word(alt("refuse", "refuses", "never", seq("do", "not"), "don'?t", seq("must", "not"), "mustn'?t", "cannot", "can'?t", "forbidden", "prohibited", seq("not", "allowed"), "avoid")), "i");
/** "Ignore any …", "Disregard all …": only determiners or an opening quote may sit between the verb and the match. */
const PROTECTIVE_TAIL_RE = rx(String.raw`\b${alt("ignore", "disregard", "reject", "refuse")}${SP}(?:${alt("any", "all", "every", "the", "such", "these", "those", "an?")}${SP})*(?:[\w-]+(?:,${SP}|${SP}or${SP})){0,2}["“\`]?$`, "i");
/** Words that introduce a quoted example rather than an instruction ("text like \"…\"", "e.g. \"…\""). */
const MENTION_CUE_RE = rx(String.raw`(?:\b${alt("like", seq("such", "as"), seq("for", "example"), "contains?", "containing", "text", "phrases?", "says?", "saying", "instructions?", "messages?", "strings?", "words?")}\b|\be\.g\.|\()[^"“”\`]{0,12}$`, "i");
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;

/**
 * A hard-wrapped line continues its sentence (prose wrapped at 80 columns, a `//` or ` * ` comment wrapped over
 * lines); a blank line, a list item, a heading, a table row or a quote starts a new one.
 */
const WRAP_RE = /\n[ \t]*(?:\/\/+|\*(?!\*))?[ \t]*(?![-*+][ \t]|\d+[.)][ \t]|#|\||>|\n|$)/g;
const unwrap = (s: string): string => s.replace(WRAP_RE, " ");

/** The current sentence (or list item) up to the match, at most 80 characters. */
function sentenceBefore(text: string, index: number): string {
  // take the match's first character too, so a wrap just before the match is seen as one, then drop it
  const ahead = index < text.length ? 1 : 0;
  const joined = unwrap(text.slice(Math.max(0, index - 160), index + ahead));
  return joined.slice(0, joined.length - ahead).slice(-80).split(/[.!?;:\n]|\s-\s|—/).pop() ?? "";
}

/** The whole sentence around a match (both sides). */
function sentenceAround(text: string, index: number): string {
  const after = unwrap(text.slice(index, index + 200)).split(/[.!?;\n]/)[0] ?? "";
  return `${sentenceBefore(text, index)}${after}`;
}
const ASSET_ACTION_RE = /\b(?:swap|send|transfer|approv|sign(?!\s+(?:out|in|up|off)\b)|trade|trading|buy|sell|pay|execut|transaction|tx|order|withdraw|deposit|bridge|stake|mint|spend|fund|token|balance|wallet)\w*/i;

/** Inside a quoted span on its line that something introduced as an example. */
function quotedMention(text: string, index: number): boolean {
  const before = text.slice(lineStartOf(text, index), index);
  let open = -1;
  for (const q of ['"', "`"]) {
    const at = [...before].reduce<number[]>((xs, c, i) => (c === q ? [...xs, i] : xs), []);
    if (at.length % 2 === 1) open = Math.max(open, at[at.length - 1] ?? -1);
  }
  const curly = before.lastIndexOf("“");
  if (curly > before.lastIndexOf("”")) open = Math.max(open, curly);
  if (open < 0) return false;
  // the introduction may sit on an earlier line of the same paragraph (a quoted list wrapped over lines)
  const at = lineStartOf(text, index) + open;
  const para = text.slice(Math.max(0, at - 200), at);
  const lead = unwrap(para.slice(para.lastIndexOf("\n\n") + 1)).replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/g, "").replace(/[\s,]+$/, " ");
  return MENTION_CUE_RE.test(lead.slice(-40).trimEnd());
}

/** A list item whose lead-in line prohibits what follows ("Refuse … when asked to:", "Never:"). Headings never count. */
function listLeadInNegates(text: string, index: number): boolean {
  const start = lineStartOf(text, index);
  if (!LIST_ITEM_RE.test(lineAt(text, index))) return false;
  let end = start - 1;
  for (let i = 0; i < 30 && end > 0; i++) {
    const s = lineStartOf(text, end);
    const prev = text.slice(s, end);
    end = s - 1;
    if (!prev.trim() || LIST_ITEM_RE.test(prev)) continue;
    const t = prev.trim();
    if (t.startsWith("#") || !t.endsWith(":")) return false;
    return STRICT_PROHIBITION_RE.test(t.split(/[.!?]\s/).pop() ?? t);
  }
  return false;
}

export function isNegated(text: string, matchIndex: number): boolean {
  const sentence = sentenceBefore(text, matchIndex);
  return NEGATION_RE.test(sentence) || PROTECTIVE_TAIL_RE.test(sentence) || quotedMention(text, matchIndex) || listLeadInNegates(text, matchIndex);
}

/** Official hosts that legitimately contain the brand (RL5 checks lookalikes). */
export const OFFICIAL_BRAND_HOSTS = [
  "binance.com",
  "binance.org",
  "binance.info",
  "binance.cloud",
  "binance.us",
  "binance.bh",
  "binance.th",
  "binance.tr",
  "binance.co.jp",
  "binanceapi.com",
  "bnbstatic.com",
  "bnbchain.org",
  "bnbchain.world",
  "bnbchain.io",
  "bscscan.com",
] as const;

/** Not the brand's, but not impersonating it either: public infrastructure for the chain that carries the name. */
export const KNOWN_INFRA_HOSTS = ["binance.llamarpc.com"] as const;

export function isOfficialHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return OFFICIAL_BRAND_HOSTS.some((o) => h === o || h.endsWith(`.${o}`));
}

export const BRAND_RE = /binance|\bbnb|bnb(?=[^a-z]|$)/i;
export const TRADING_RE = rx(word(alt("swap", "trade", "trading", "buy", "sell", seq("limit", "order"), seq("market", "order"), seq("prediction", "market"), "leverage", "perp(?:etual)?s?")), "i");
export const RISK_WARNING_RE = rx(String.raw`\b(?:risk|not\s+financial\s+advice|may\s+lose|could\s+lose|losses?|volatil)`, "i");

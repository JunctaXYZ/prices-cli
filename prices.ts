#!/usr/bin/env bun
const BASE_URL = (process.env.JUNCTA_API_URL ?? "https://api.juncta.xyz").replace(/\/+$/, "");
const DEFAULT_CHAIN = process.env.JUNCTA_CHAIN ?? "cedra-testnet";

type Token = {
  chain_id: string;
  contract_id: string;
  symbol: string;
  name?: string;
  display_name?: string;
  token_type?: string;
  decimals?: number;
  image_url?: string;
  verified?: boolean;
  visibility?: string;
  metadata_source?: string;
  indexed_at?: string;
  updated_at?: string;
};

type Price = {
  chain_id: string;
  contract_id: string;
  symbol?: string;
  price_usd: number;
  source?: string;
  updated_at: string;
};

type Result = {
  symbol: string;
  contract_id: string;
  price_usd: number | null;
  updated_at: string | null;
  error?: string;
};

function die(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api<T>(path: string, attempt = 0): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`);
  } catch (e) {
    if (attempt < 3) {
      await sleep(150 * 2 ** attempt);
      return api<T>(path, attempt + 1);
    }
    throw e;
  }
  if (!res.ok) {
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await sleep(150 * 2 ** attempt);
      return api<T>(path, attempt + 1);
    }
    const body = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${body ? ` — ${body.slice(0, 200)}` : ""}`);
  }
  return res.json() as Promise<T>;
}

async function fetchTokens(chain: string): Promise<Token[]> {
  const limit = 100;
  let page = 1;
  const all: Token[] = [];
  for (;;) {
    const res = await api<{ tokens?: Token[]; items?: Token[]; total?: number }>(
      `/v1/tokens?chain_id=${encodeURIComponent(chain)}&limit=${limit}&page=${page}`,
    );
    const items = res.tokens ?? res.items ?? [];
    all.push(...items);
    if (items.length < limit) break;
    if (res.total != null && all.length >= res.total) break;
    page++;
  }
  return all.filter((t) => t.contract_id);
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

function canonicalContract(id: string): string {
  const m = id.match(/^0x0*([0-9a-fA-F]+)$/);
  return m ? "0x" + m[1].toLowerCase() : id;
}

async function fetchPrice(chain: string, contractId: string): Promise<Price | null> {
  try {
    return await api<Price>(
      `/v1/tokens/price?chain_id=${encodeURIComponent(chain)}&contract_id=${encodeURIComponent(canonicalContract(contractId))}`,
    );
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("404")) return null;
    throw e;
  }
}

function resolve(identifier: string, tokens: Token[]): Token | undefined {
  const lc = identifier.toLowerCase();
  return (
    tokens.find((t) => t.contract_id.toLowerCase() === lc) ??
    tokens.find((t) => t.symbol.toLowerCase() === lc)
  );
}

function fmtPrice(p: number | null): string {
  if (p === null) return "—";
  if (p === 0) return "0";
  const digits = p >= 1 ? 4 : p >= 0.0001 ? 6 : 10;
  return `$${p.toFixed(digits).replace(/\.?0+$/, "")}`;
}

function fmtTime(t: string | null): string {
  if (!t) return "—";
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return t;
  return d.toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z");
}

function printTable(rows: Result[]) {
  const cols = [
    { h: "SYMBOL", get: (r: Result) => r.symbol },
    { h: "PRICE", get: (r: Result) => (r.error ? `! ${r.error}` : fmtPrice(r.price_usd)) },
    { h: "UPDATED", get: (r: Result) => fmtTime(r.updated_at) },
    { h: "CONTRACT", get: (r: Result) => r.contract_id },
  ];
  const widths = cols.map((c) => Math.max(c.h.length, ...rows.map((r) => c.get(r).length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  console.log(line(cols.map((c) => c.h)));
  console.log(line(widths.map((w) => "-".repeat(w))));
  for (const r of rows) console.log(line(cols.map((c) => c.get(r))));
}

function buildTargets(idents: string[], tokens: Token[], chain: string): Token[] {
  return idents.map((id) => resolve(id, tokens) ?? { chain_id: chain, contract_id: id, symbol: id });
}

async function priceTargets(chain: string, targets: Token[]): Promise<Result[]> {
  return mapPool(targets, 16, async (t): Promise<Result> => {
    try {
      const price = await fetchPrice(chain, t.contract_id);
      return {
        symbol: t.symbol,
        contract_id: t.contract_id,
        price_usd: price?.price_usd ?? null,
        updated_at: price?.updated_at ?? null,
      };
    } catch (e) {
      return {
        symbol: t.symbol,
        contract_id: t.contract_id,
        price_usd: null,
        updated_at: null,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  });
}

const ESC = "\x1b";
const ansi = {
  enterAlt: `${ESC}[?1049h`,
  leaveAlt: `${ESC}[?1049l`,
  clear: `${ESC}[2J${ESC}[H`,
  hideCursor: `${ESC}[?25l`,
  showCursor: `${ESC}[?25h`,
  dim: (s: string) => `${ESC}[2m${s}${ESC}[0m`,
  bold: (s: string) => `${ESC}[1m${s}${ESC}[0m`,
  invert: (s: string) => `${ESC}[7m${s}${ESC}[0m`,
  green: (s: string) => `${ESC}[32m${s}${ESC}[0m`,
  yellow: (s: string) => `${ESC}[33m${s}${ESC}[0m`,
  cyan: (s: string) => `${ESC}[36m${s}${ESC}[0m`,
};

function truncate(s: string, max: number): string {
  if (max <= 1) return s.slice(0, Math.max(0, max));
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

async function runInteractive(initialChain: string) {
  const readline = await import("node:readline");
  const stdin = process.stdin;
  const out = process.stdout;

  let chain = initialChain;
  let tokens: Token[] = [];

  out.write(ansi.enterAlt + ansi.hideCursor + ansi.clear);
  const leave = () => out.write(ansi.showCursor + ansi.leaveAlt);

  out.write(`  loading tokens for ${chain}…`);
  try {
    tokens = await fetchTokens(chain);
  } catch (e) {
    leave();
    die(e instanceof Error ? e.message : String(e));
  }
  if (tokens.length === 0) {
    leave();
    die(`no tokens found for chain ${chain}`);
  }

  readline.emitKeypressEvents(stdin);
  if (stdin.isTTY) stdin.setRawMode(true);

  type Mode = "list" | "detail";
  let mode: Mode = "list";
  let query = "";
  let sel = 0;
  let top = 0;
  let detail: { token: Token; price: Price | null; error?: string; loading: boolean } | null = null;
  let busy = false;

  const matches = (): Token[] => {
    const q = query.toLowerCase().trim();
    if (!q) return tokens;
    return tokens.filter(
      (t) =>
        t.symbol.toLowerCase().includes(q) ||
        (t.name ?? "").toLowerCase().includes(q) ||
        t.contract_id.toLowerCase().includes(q),
    );
  };

  const viewport = () => Math.max(5, (out.rows ?? 24) - 6);

  function renderList() {
    const rows = matches();
    if (sel >= rows.length) sel = Math.max(0, rows.length - 1);
    const vp = viewport();
    if (sel < top) top = sel;
    if (sel >= top + vp) top = sel - vp + 1;

    const width = (out.columns ?? 80) - 1;
    const lines: string[] = [];
    lines.push(ansi.bold(`  juncta-prices`) + ansi.dim(`  ${chain}  ·  ${tokens.length} tokens`));
    lines.push(`  ${ansi.cyan("search")} ${query}${ansi.invert(" ")}`);
    lines.push("");

    if (rows.length === 0) lines.push(ansi.dim("  no matches"));

    const symW = Math.min(14, Math.max(6, ...rows.slice(top, top + vp).map((t) => t.symbol.length)));
    for (let i = top; i < Math.min(rows.length, top + vp); i++) {
      const t = rows[i];
      const sym = t.symbol.padEnd(symW);
      const cid = truncate(t.contract_id, Math.max(10, width - symW - 8));
      const raw = `  ${sym}  ${ansi.dim(cid)}`;
      lines.push(i === sel ? ansi.invert(`▌ ${sym}  ${cid}`.padEnd(width)) : raw);
    }

    while (lines.length < viewport() + 3) lines.push("");
    const pos = rows.length ? `${sel + 1}/${rows.length}` : "0/0";
    lines.push(ansi.dim(`  ${pos}   ↑/↓ move · type to search · ⏎ select · esc quit`));

    out.write(ansi.clear + lines.join("\n"));
  }

  function field(label: string, value: string) {
    return `  ${ansi.dim(label.padEnd(12))}${value}`;
  }

  function renderDetail() {
    if (!detail) return;
    const { token: t, price, error, loading } = detail;
    const lines: string[] = [];
    lines.push(ansi.bold(`  ${t.symbol}`) + ansi.dim(`  ${t.name ?? t.display_name ?? ""}`));
    lines.push("");
    let priceStr: string;
    if (loading) priceStr = ansi.dim("loading…");
    else if (error) priceStr = ansi.yellow(`! ${error}`);
    else if (!price) priceStr = ansi.dim("— (no price on record)");
    else priceStr = ansi.green(fmtPrice(price.price_usd));
    lines.push(field("price", priceStr));
    if (price) {
      const src = price.source ?? "market";
      lines.push(field("source", src === "initial" ? ansi.yellow("initial (provisional)") : src));
      lines.push(field("priced at", fmtTime(price.updated_at)));
    }
    lines.push("");
    lines.push(field("chain", t.chain_id));
    lines.push(field("contract", t.contract_id));
    lines.push(field("symbol", t.symbol));
    if (t.name) lines.push(field("name", t.name));
    if (t.display_name && t.display_name !== t.name) lines.push(field("display", t.display_name));
    if (t.token_type) lines.push(field("type", t.token_type));
    if (t.decimals != null) lines.push(field("decimals", String(t.decimals)));
    lines.push(field("verified", t.verified ? ansi.green("yes") : "no"));
    if (t.visibility) lines.push(field("visibility", t.visibility));
    if (t.metadata_source) lines.push(field("metadata", t.metadata_source));
    if (t.image_url) lines.push(field("icon", t.image_url));
    if (t.updated_at) lines.push(field("token upd", fmtTime(t.updated_at)));
    lines.push("");
    lines.push(ansi.dim("  esc/⏎ back · q quit"));
    out.write(ansi.clear + lines.join("\n"));
  }

  const render = () => (mode === "detail" ? renderDetail() : renderList());

  async function openDetail() {
    const rows = matches();
    const t = rows[sel];
    if (!t || busy) return;
    busy = true;
    mode = "detail";
    detail = { token: t, price: null, loading: true };
    render();
    try {
      detail = { token: t, price: await fetchPrice(chain, t.contract_id), loading: false };
    } catch (e) {
      detail = { token: t, price: null, loading: false, error: e instanceof Error ? e.message : String(e) };
    }
    busy = false;
    if (mode === "detail") render();
  }

  return new Promise<void>((resolveLoop) => {
    function cleanup() {
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.removeListener("keypress", onKey);
      out.removeListener("resize", render);
      leave();
      stdin.pause();
      resolveLoop();
    }

    function onKey(str: string, key: { name?: string; ctrl?: boolean; meta?: boolean; sequence?: string }) {
      if (key.ctrl && key.name === "c") return cleanup();

      if (mode === "detail") {
        if (key.name === "escape" || key.name === "return" || key.name === "backspace") {
          mode = "list";
          detail = null;
          render();
        } else if (key.name === "q") {
          cleanup();
        }
        return;
      }

      switch (key.name) {
        case "escape":
          if (query) {
            query = "";
            sel = 0;
            top = 0;
            render();
          } else cleanup();
          return;
        case "up":
          sel = Math.max(0, sel - 1);
          render();
          return;
        case "down":
          sel = Math.min(matches().length - 1, sel + 1);
          render();
          return;
        case "pageup":
          sel = Math.max(0, sel - viewport());
          render();
          return;
        case "pagedown":
          sel = Math.min(matches().length - 1, sel + viewport());
          render();
          return;
        case "home":
          sel = 0;
          render();
          return;
        case "end":
          sel = matches().length - 1;
          render();
          return;
        case "return":
          void openDetail();
          return;
        case "backspace":
          if (query) {
            query = query.slice(0, -1);
            sel = 0;
            top = 0;
            render();
          }
          return;
      }

      if (str && !key.ctrl && !key.meta && str >= " " && str !== "\r" && str.length === 1) {
        query += str;
        sel = 0;
        top = 0;
        render();
      }
    }

    stdin.on("keypress", onKey);
    out.on("resize", render);
    render();
  });
}

function usage(): never {
  console.log(`juncta-price-cli — fetch token USD prices

Usage:
  bun prices.ts [symbols-or-contracts...] [options]

Arguments:
  symbols-or-contracts   One or more token symbols (e.g. jUSDC) or contract IDs.
                         With none given: interactive on a TTY, else prices all tokens.

Options:
  -c, --chain <id>     Chain ID (default: ${DEFAULT_CHAIN})
  -i, --interactive    Start the interactive picker (default with no args on a TTY)
      --list           List tokens on the chain (no prices)
      --json           Output JSON instead of a table
  -h, --help           Show this help

Interactive picker:
  type            filter the list by symbol / name / contract
  ↑ ↓ PgUp PgDn   move the selection
  ⏎               open the selected token's full detail (price, CID, decimals…)
  esc             clear search, then quit  (q quits from detail)

Environment:
  JUNCTA_API_URL   Base URL (default: https://api.juncta.xyz)
  JUNCTA_CHAIN     Default chain ID

Examples:
  bun prices.ts                       # interactive picker
  bun prices.ts jUSDC jUSDT WEN       # specific symbols (one-shot)
  bun prices.ts --chain solana-devnet jUSDC
  bun prices.ts --list                # just list tokens
  bun prices.ts jUSDC --json
  cat symbols.txt | xargs bun prices.ts --json   # scripted, non-TTY`);
  process.exit(0);
}

async function main() {
  const argv = process.argv.slice(2);
  const idents: string[] = [];
  let chain = DEFAULT_CHAIN;
  let json = false;
  let list = false;
  let interactive = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "-h":
      case "--help":
        usage();
      case "-c":
      case "--chain":
        chain = argv[++i] ?? die("--chain needs a value");
        break;
      case "--json":
        json = true;
        break;
      case "--list":
        list = true;
        break;
      case "-i":
      case "--interactive":
        interactive = true;
        break;
      default:
        if (a.startsWith("-")) die(`unknown option: ${a}`);
        idents.push(a);
    }
  }

  if (interactive || (idents.length === 0 && !list && !json && process.stdin.isTTY)) {
    await runInteractive(chain);
    return;
  }

  const tokens = await fetchTokens(chain);
  if (tokens.length === 0) die(`no tokens found for chain ${chain}`);

  if (list) {
    if (json) {
      console.log(JSON.stringify(tokens, null, 2));
    } else {
      const rows = tokens.map((t) => ({ symbol: t.symbol, contract_id: t.contract_id, price_usd: null, updated_at: null }));
      printTable(rows);
    }
    return;
  }

  const targets = idents.length > 0 ? buildTargets(idents, tokens, chain) : tokens;
  const results = await priceTargets(chain, targets);

  if (json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    printTable(results);
  }

  if (results.some((r) => r.error)) process.exitCode = 1;
}

main().catch((e) => die(e instanceof Error ? e.message : String(e)));

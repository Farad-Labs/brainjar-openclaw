import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BrainjarSearchMode } from "./config.js";

const execFileAsync = promisify(execFile);

/**
 * Run a brainjar command and return stdout.
 */
export async function runBrainjar(
  bin: string,
  args: string[],
  configPath?: string,
  timeoutMs = 30_000,
): Promise<string> {
  const fullArgs = configPath ? ["--config", configPath, ...args] : args;
  const { stdout } = await execFileAsync(bin, fullArgs, { timeout: timeoutMs });
  return stdout;
}

/** A single result from brainjar search --json */
export interface BrainjarSearchResult {
  file: string;
  score: number;
  sources: string[];
  excerpt: string;
  line?: number;
  [key: string]: unknown;
}

/** Parsed brainjar search --json output */
interface BrainjarSearchOutput {
  results: BrainjarSearchResult[];
  corrections?: Array<{ from: string; to: string }>;
}

/**
 * Run brainjar search with --json flag and parse output.
 */
export async function searchBrainjar(
  bin: string,
  query: string,
  opts: {
    configPath?: string;
    limit?: number;
    mode?: BrainjarSearchMode;
    kb?: string;
  } = {},
): Promise<BrainjarSearchResult[]> {
  const args: string[] = ["search", "--json"];

  if (opts.limit) {
    args.push("--limit", String(opts.limit));
  }

  if (opts.kb) {
    args.push("--kb", opts.kb);
  }

  // Map search mode to CLI flags
  switch (opts.mode) {
    case "text":
      args.push("--text");
      break;
    case "graph":
      args.push("--graph");
      break;
    case "fuzzy":
      args.push("--fuzzy");
      break;
    case "vector":
      args.push("--vector");
      break;
    case "local":
      args.push("--local");
      break;
    // "all" is the default — no flag needed
  }

  args.push(query);

  const raw = await runBrainjar(bin, args, opts.configPath);
  try {
    const parsed = JSON.parse(raw) as BrainjarSearchOutput;
    return parsed.results ?? [];
  } catch {
    // Return raw text as a single result if JSON parse fails
    return [{ file: "unknown", score: 0, sources: [], excerpt: raw.trim() }];
  }
}

/**
 * Format search results as an XML-tagged context block for injection.
 */
export function formatMemoriesForContext(
  results: BrainjarSearchResult[],
  minScore: number,
): string {
  const filtered = results.filter((r) => r.score >= minScore);

  if (filtered.length === 0) {
    return "";
  }

  const lines: string[] = [];
  for (const result of filtered) {
    const sources = result.sources.join(",");
    const score = result.score.toFixed(3);
    const file = result.file;
    const line = result.line ? ` line="${result.line}"` : "";
    lines.push(
      `<memory file="${file}" score="${score}" sources="${sources}"${line}>${result.excerpt}</memory>`,
    );
  }

  return `<brainjar_memories>\n${lines.join("\n")}\n</brainjar_memories>`;
}

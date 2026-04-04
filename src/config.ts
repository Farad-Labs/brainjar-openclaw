/** Brainjar search modes (maps to CLI flags: --text, --graph, --fuzzy, --vector, --local, --smart) */
export type BrainjarSearchMode = "all" | "text" | "graph" | "fuzzy" | "vector" | "local" | "smart";

export interface BrainjarPluginConfig {
  /** Path to brainjar binary (default: 'brainjar' in PATH) */
  brainjarBin?: string;
  /** Path to brainjar.toml config file (default: auto-detect) */
  configPath?: string;
  /** Inject memories before each agent run (default: true) */
  autoRecall?: boolean;
  /** Auto-sync memory files after each agent run (default: true) */
  autoSync?: boolean;
  /** Sync memory files when the plugin starts (default: true) */
  syncOnStartup?: boolean;
  /** Max recall results to inject (default: 5) */
  maxResults?: number;
  /** Minimum score threshold for recall results (default: 0.1) */
  minScore?: number;
  /** Search mode for auto-recall (default: 'smart' — LLM extracts targeted queries before searching) */
  recallMode?: BrainjarSearchMode;
}

export interface ResolvedBrainjarConfig {
  brainjarBin: string;
  configPath: string | undefined;
  autoRecall: boolean;
  autoSync: boolean;
  syncOnStartup: boolean;
  maxResults: number;
  minScore: number;
  recallMode: BrainjarSearchMode;
}

export function resolveConfig(raw: Record<string, unknown> | undefined): ResolvedBrainjarConfig {
  const cfg = (raw ?? {}) as BrainjarPluginConfig;
  return {
    brainjarBin: cfg.brainjarBin ?? "brainjar",
    configPath: cfg.configPath,
    autoRecall: cfg.autoRecall !== false,
    autoSync: cfg.autoSync !== false,
    syncOnStartup: cfg.syncOnStartup !== false,
    maxResults: typeof cfg.maxResults === "number" ? cfg.maxResults : 5,
    minScore: typeof cfg.minScore === "number" ? cfg.minScore : 0.001,
    recallMode: cfg.recallMode ?? "smart",
  };
}

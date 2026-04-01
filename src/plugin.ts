import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { Type } from "@sinclair/typebox";
import { resolveConfig } from "./config.js";
import { formatMemoriesForContext, runBrainjar, searchBrainjar } from "./brainjar.js";

export default definePluginEntry({
  id: "brainjar-openclaw",
  name: "Memory (Brainjar)",
  description:
    "Brainjar-backed memory with auto-recall and auto-sync — local SQLite with FTS5, fuzzy, graph, and vector search",
  kind: "memory",

  register(api) {
    const cfg = resolveConfig(api.pluginConfig);

    // ─── Startup sync ────────────────────────────────────────────────────────
    if (cfg.syncOnStartup) {
      api.registerService({
        id: "brainjar-startup-sync",
        async start(ctx) {
          ctx.logger.info("[brainjar] Starting startup sync…");
          try {
            const out = await runBrainjar(cfg.brainjarBin, ["sync", "--json"], cfg.configPath);
            ctx.logger.info(
              `[brainjar] Startup sync complete: ${out.trim().slice(0, 200)}`,
            );
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.logger.warn(`[brainjar] Startup sync failed (non-fatal): ${msg}`);
          }
        },
      });
    }

    // ─── Auto-recall: inject memories before each agent run ──────────────────
    if (cfg.autoRecall) {
      api.on("before_agent_start", async (event) => {
        const prompt = event.prompt ?? "";
        if (prompt.length < 5) return;

        try {
          const results = await searchBrainjar(cfg.brainjarBin, prompt, {
            configPath: cfg.configPath,
            limit: cfg.maxResults,
            mode: cfg.recallMode,
          });

          const context = formatMemoriesForContext(results, cfg.minScore);
          if (!context) return;

          api.logger.info(`[brainjar] Injecting ${results.length} memory results`);
          return { prependContext: context };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          api.logger.warn(`[brainjar] Auto-recall failed (non-fatal): ${msg}`);
        }
      });
    }

    // ─── Auto-sync: fire-and-forget sync after each successful agent run ─────
    if (cfg.autoSync) {
      api.on("agent_end", async (event) => {
        if (!event.success) return;

        runBrainjar(cfg.brainjarBin, ["sync", "--json"], cfg.configPath)
          .then((out) => {
            api.logger.info(
              `[brainjar] Post-run sync triggered: ${out.trim().slice(0, 200)}`,
            );
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            api.logger.warn(`[brainjar] Post-run sync failed (non-fatal): ${msg}`);
          });
      });
    }

    // ─── Tool: memory_search ─────────────────────────────────────────────────
    api.registerTool({
      name: "memory_search",
      label: "Search Brainjar Memory",
      description:
        "Search across knowledge bases for relevant memories and context. Uses hybrid search: FTS5, fuzzy vocab correction, entity graph traversal, and vector semantic similarity.",
      parameters: Type.Object({
        query: Type.String({ description: "Search query" }),
        mode: Type.Optional(
          Type.Union(
            [
              Type.Literal("all"),
              Type.Literal("text"),
              Type.Literal("graph"),
              Type.Literal("fuzzy"),
              Type.Literal("vector"),
              Type.Literal("local"),
            ],
            {
              description:
                "Search mode: all (FTS+graph+vector, default), text (FTS5 only), graph (entity traversal), fuzzy (typo-corrected FTS+graph), vector (semantic KNN), local (nucleo fuzzy)",
            },
          ),
        ),
        limit: Type.Optional(
          Type.Number({ description: "Max results to return (default: 5)" }),
        ),
        kb: Type.Optional(
          Type.String({ description: "Specific knowledge base name (default: all KBs)" }),
        ),
      }),
      async execute(_id, params) {
        try {
          const results = await searchBrainjar(cfg.brainjarBin, params.query, {
            configPath: cfg.configPath,
            limit: params.limit ?? cfg.maxResults,
            mode: (params.mode as any) ?? cfg.recallMode,
            kb: params.kb,
          });

          if (results.length === 0) {
            return {
              content: [{ type: "text" as const, text: "No results found." }],
              details: { results: [] },
            };
          }

          const lines = results.map((r, i) => {
            const score = ` (score: ${r.score.toFixed(3)})`;
            const sources = r.sources.length ? ` [${r.sources.join(",")}]` : "";
            const line = r.line ? `:${r.line}` : "";
            return `${i + 1}. ${r.file}${line}${score}${sources}\n${r.excerpt}`;
          });

          return {
            content: [{ type: "text" as const, text: lines.join("\n\n---\n\n") }],
            details: { results },
          };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text" as const, text: `Brainjar search error: ${msg}` }],
            details: { error: msg },
          };
        }
      },
    });

    // ─── Tool: memory_sync ───────────────────────────────────────────────────
    api.registerTool({
      name: "memory_sync",
      label: "Sync Brainjar Memory",
      description:
        "Sync local files to the Brainjar SQLite index. Updates FTS, vocabulary, entity graph, and embeddings.",
      parameters: Type.Object({
        force: Type.Optional(
          Type.Boolean({ description: "Force re-index all files (default: false)" }),
        ),
        kb: Type.Optional(
          Type.String({ description: "Specific KB to sync (default: all auto_sync KBs)" }),
        ),
      }),
      async execute(_id, params) {
        try {
          const args = ["sync", "--json"];
          if (params.force) args.push("--force");
          if (params.kb) args.push("--kb", params.kb);

          const out = await runBrainjar(cfg.brainjarBin, args, cfg.configPath, 120_000);
          return {
            content: [{ type: "text" as const, text: `Sync complete:\n${out.trim()}` }],
            details: { output: out },
          };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text" as const, text: `Brainjar sync error: ${msg}` }],
            details: { error: msg },
          };
        }
      },
    });

    // ─── Tool: memory_status ─────────────────────────────────────────────────
    api.registerTool({
      name: "memory_status",
      label: "Brainjar Memory Status",
      description:
        "Show the status of all Brainjar knowledge bases (document counts, graph stats, sync state).",
      parameters: Type.Object({}),
      async execute(_id, _params) {
        try {
          const out = await runBrainjar(
            cfg.brainjarBin,
            ["status", "--json"],
            cfg.configPath,
          );
          let parsed: unknown;
          try {
            parsed = JSON.parse(out);
          } catch {
            parsed = null;
          }

          const display = parsed ? JSON.stringify(parsed, null, 2) : out.trim();
          return {
            content: [
              {
                type: "text" as const,
                text: `Brainjar status:\n\`\`\`json\n${display}\n\`\`\``,
              },
            ],
            details: { status: parsed ?? out },
          };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            content: [
              { type: "text" as const, text: `Brainjar status error: ${msg}` },
            ],
            details: { error: msg },
          };
        }
      },
    });

    // ─── CLI commands ─────────────────────────────────────────────────────────
    api.registerCli(
      (ctx) => {
        const brainjar = ctx.program
          .command("brainjar")
          .description("Brainjar memory management");

        brainjar
          .command("status")
          .description("Show knowledge base status")
          .action(async () => {
            try {
              const out = await runBrainjar(
                cfg.brainjarBin,
                ["status", "--json"],
                cfg.configPath,
              );
              try {
                const parsed = JSON.parse(out);
                console.log(JSON.stringify(parsed, null, 2));
              } catch {
                console.log(out.trim());
              }
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.logger.error(`[brainjar] status failed: ${msg}`);
              process.exitCode = 1;
            }
          });

        brainjar
          .command("sync")
          .description("Sync memory files to SQLite index")
          .option("--force", "Force re-index of all files")
          .option("--kb <name>", "Specific KB to sync")
          .action(async (opts: { force?: boolean; kb?: string }) => {
            try {
              const args = ["sync", "--json"];
              if (opts.force) args.push("--force");
              if (opts.kb) args.push("--kb", opts.kb);
              const out = await runBrainjar(cfg.brainjarBin, args, cfg.configPath, 120_000);
              console.log(out.trim());
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.logger.error(`[brainjar] sync failed: ${msg}`);
              process.exitCode = 1;
            }
          });

        brainjar
          .command("search")
          .description("Search across knowledge bases")
          .argument("<query>", "Search query")
          .option("--limit <n>", "Max results", "5")
          .option("--text", "FTS5 only")
          .option("--graph", "Entity graph only")
          .option("--fuzzy", "Fuzzy + corrected search")
          .option("--vector", "Semantic vector search")
          .option("--local", "Local nucleo fuzzy only")
          .option("--kb <name>", "Specific KB to search")
          .option("--json", "Output as JSON")
          .action(
            async (
              query: string,
              opts: {
                limit?: string;
                text?: boolean;
                graph?: boolean;
                fuzzy?: boolean;
                vector?: boolean;
                local?: boolean;
                kb?: string;
                json?: boolean;
              },
            ) => {
              try {
                let mode: any = cfg.recallMode;
                if (opts.text) mode = "text";
                else if (opts.graph) mode = "graph";
                else if (opts.fuzzy) mode = "fuzzy";
                else if (opts.vector) mode = "vector";
                else if (opts.local) mode = "local";

                const limit = parseInt(opts.limit ?? "5", 10);
                const results = await searchBrainjar(cfg.brainjarBin, query, {
                  configPath: cfg.configPath,
                  limit,
                  mode,
                  kb: opts.kb,
                });

                if (opts.json) {
                  console.log(JSON.stringify(results, null, 2));
                } else {
                  if (results.length === 0) {
                    console.log("No results found.");
                    return;
                  }
                  for (const [i, r] of results.entries()) {
                    const score = ` (score: ${r.score.toFixed(3)})`;
                    const sources = r.sources.length ? ` [${r.sources.join(",")}]` : "";
                    const line = r.line ? `:${r.line}` : "";
                    console.log(`\n${i + 1}. ${r.file}${line}${score}${sources}`);
                    console.log(r.excerpt);
                  }
                }
              } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                ctx.logger.error(`[brainjar] search failed: ${msg}`);
                process.exitCode = 1;
              }
            },
          );
      },
      { commands: ["brainjar"] },
    );
  },
});

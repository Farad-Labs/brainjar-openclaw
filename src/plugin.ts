import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { Type } from "@sinclair/typebox";
import { resolveConfig } from "./config.js";
import { formatMemoriesForContext, runBrainjar, searchBrainjar, listBrainjarKBs, retrieveBrainjar } from "./brainjar.js";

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

        // Always inject brainjar instructions
        const instructions = `<brainjar_instructions>
You have access to a memory system (Brainjar) for persistent knowledge retrieval.

## Available Tools
- **memory_search** — Search across knowledge bases. Params: query, mode, limit, kb
- **memory_retrieve** — Get a specific chunk with surrounding context. Params: chunk_id, lines_before, lines_after, chunks_before, chunks_after
- **memory_list** — List available knowledge bases and their descriptions
- **memory_sync** — Sync files to the index (rarely needed manually)
- **memory_status** — Show index statistics

## Search Modes
- Default (auto-recall): \`smart\` — LLM extracts targeted queries from your conversation, fans out searches, deduplicates results. Best for natural language questions.
- \`all\` — FTS5 + entity graph + vector similarity. Good for keyword-heavy queries.
- \`text\` — FTS5 full-text only. Fast, exact keyword matching.
- \`graph\` — Entity/relationship traversal. Best when you know a person, project, or concept name.
- \`fuzzy\` — Typo-corrected FTS + graph. Good when spelling is uncertain.
- \`vector\` — Semantic similarity (embedding KNN). Best for conceptual/meaning-based queries.

## Retrieval Workflow
Search results return excerpts (snippets). When you need more context:
1. Note the \`chunk_id\` from the search result
2. Use \`memory_retrieve\` with that chunk_id
3. Use \`chunks_before\`/\`chunks_after\` (1-3) to see surrounding sections of the same document
4. Use \`lines_before\`/\`lines_after\` (10-50) for fine-grained line context from the source file

## Best Practices
- **Search before asking** — if the user references something unfamiliar (a project, person, decision, tool), search memory first
- **Use specific queries** — "LocalPage pricing model" beats "what is the pricing"
- **Try graph mode for entities** — searching for a person or project name works best with mode=graph
- **Retrieve for depth** — search gives you the signal, retrieve gives you the full context
- **Check multiple KBs** — use memory_list to see what's available, then target with kb parameter if needed
</brainjar_instructions>`;

        if (prompt.length < 5) {
          return { prependContext: instructions };
        }

        try {
          const results = await searchBrainjar(cfg.brainjarBin, prompt, {
            configPath: cfg.configPath,
            limit: cfg.maxResults,
            mode: cfg.recallMode,
          });

          const context = formatMemoriesForContext(results, cfg.minScore);
          const combined = context
            ? `${instructions}\n\n${context}`
            : instructions;

          if (context) {
            api.logger.info(`[brainjar] Injecting ${results.length} memory results`);
          }
          return { prependContext: combined };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          api.logger.warn(`[brainjar] Auto-recall failed (non-fatal): ${msg}`);
          return { prependContext: instructions };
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

    // ─── Tool: memory_list ──────────────────────────────────────────────────
    api.registerTool({
      name: "memory_list",
      label: "List Brainjar Knowledge Bases",
      description:
        "List all available knowledge bases with their descriptions, document counts, and sync status.",
      parameters: Type.Object({}),
      async execute(_id, _params) {
        try {
          const kbs = await listBrainjarKBs(cfg.brainjarBin, cfg.configPath);

          if (kbs.length === 0) {
            return {
              content: [{ type: "text" as const, text: "No knowledge bases configured." }],
              details: { knowledge_bases: [] },
            };
          }

          const lines = kbs.map((kb) => {
            const desc = kb.description ? `\n    ${kb.description}` : "";
            const docs = kb.documents != null ? `Docs: ${kb.documents}` : "Docs: ?";
            const sync = kb.auto_sync ? "Auto-sync: yes" : "Auto-sync: no";
            const lastSync = kb.last_sync ? ` | Last: ${kb.last_sync}` : "";
            return `  ${kb.name}${desc}\n    ${sync} | ${docs}${lastSync}`;
          });

          return {
            content: [
              {
                type: "text" as const,
                text: `Knowledge Bases:\n\n${lines.join("\n\n")}`,
              },
            ],
            details: { knowledge_bases: kbs },
          };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text" as const, text: `Brainjar list error: ${msg}` }],
            details: { error: msg },
          };
        }
      },
    });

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
              Type.Literal("smart"),
            ],
            {
              description:
                "Search mode: all (FTS+graph+vector, default), text (FTS5 only), graph (entity traversal), fuzzy (typo-corrected FTS+graph), vector (semantic KNN), local (nucleo fuzzy), smart (LLM-extracted queries)",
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
            const chunk = r.chunk_id != null ? ` [chunk:${r.chunk_id}]` : "";
            return `${i + 1}. ${r.file}${line}${score}${sources}${chunk}\n${r.content ?? r.excerpt ?? ""}`;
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

    // ─── Tool: memory_retrieve ───────────────────────────────────────────────
    api.registerTool({
      name: "memory_retrieve",
      label: "Retrieve Brainjar Chunk",
      description:
        "Get a specific chunk with surrounding context. Use chunk_id from memory_search results to drill down into a result for more context.",
      parameters: Type.Object({
        chunk_id: Type.Number({ description: "The chunk ID from search results" }),
        lines_before: Type.Optional(
          Type.Number({ description: "Lines of context before the chunk from the parent document (default: 0)" }),
        ),
        lines_after: Type.Optional(
          Type.Number({ description: "Lines of context after the chunk (default: 0)" }),
        ),
        chunks_before: Type.Optional(
          Type.Number({ description: "Number of preceding chunks to include (default: 0)" }),
        ),
        chunks_after: Type.Optional(
          Type.Number({ description: "Number of following chunks to include (default: 0)" }),
        ),
      }),
      async execute(_id, params) {
        try {
          const out = await retrieveBrainjar(cfg.brainjarBin, params.chunk_id, {
            configPath: cfg.configPath,
            linesBefore: params.lines_before,
            linesAfter: params.lines_after,
            chunksBefore: params.chunks_before,
            chunksAfter: params.chunks_after,
          });
          return {
            content: [{ type: "text" as const, text: out.trim() }],
            details: { output: out },
          };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text" as const, text: `Brainjar retrieve error: ${msg}` }],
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
          .command("list")
          .description("List available knowledge bases")
          .action(async () => {
            try {
              const kbs = await listBrainjarKBs(cfg.brainjarBin, cfg.configPath);
              if (kbs.length === 0) {
                console.log("No knowledge bases configured.");
                return;
              }
              for (const kb of kbs) {
                const desc = kb.description ? `\n    ${kb.description}` : "";
                const docs = kb.documents != null ? `Docs: ${kb.documents}` : "Docs: ?";
                const sync = kb.auto_sync ? "Auto-sync: yes" : "Auto-sync: no";
                const lastSync = kb.last_sync ? ` | Last: ${kb.last_sync}` : "";
                console.log(`\n  ${kb.name}${desc}\n    ${sync} | ${docs}${lastSync}`);
              }
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.logger.error(`[brainjar] list failed: ${msg}`);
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
          .option("--smart", "Smart LLM-extracted query mode")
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
                smart?: boolean;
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
                else if (opts.smart) mode = "smart";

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
                    const chunk = r.chunk_id != null ? ` [chunk:${r.chunk_id}]` : "";
                    console.log(`\n${i + 1}. ${r.file}${line}${score}${sources}${chunk}`);
                    console.log(r.content ?? r.excerpt ?? "");
                  }
                }
              } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                ctx.logger.error(`[brainjar] search failed: ${msg}`);
                process.exitCode = 1;
              }
            },
          );

        brainjar
          .command("retrieve")
          .description("Retrieve a specific chunk with surrounding context")
          .argument("<chunk_id>", "Chunk ID from search results")
          .option("--lines-before <n>", "Lines of context before the chunk", "0")
          .option("--lines-after <n>", "Lines of context after the chunk", "0")
          .option("--chunks-before <n>", "Preceding chunks to include", "0")
          .option("--chunks-after <n>", "Following chunks to include", "0")
          .action(
            async (
              chunkIdStr: string,
              opts: {
                linesBefore?: string;
                linesAfter?: string;
                chunksBefore?: string;
                chunksAfter?: string;
              },
            ) => {
              try {
                const chunkId = parseInt(chunkIdStr, 10);
                const out = await retrieveBrainjar(cfg.brainjarBin, chunkId, {
                  configPath: cfg.configPath,
                  linesBefore: opts.linesBefore ? parseInt(opts.linesBefore, 10) : undefined,
                  linesAfter: opts.linesAfter ? parseInt(opts.linesAfter, 10) : undefined,
                  chunksBefore: opts.chunksBefore ? parseInt(opts.chunksBefore, 10) : undefined,
                  chunksAfter: opts.chunksAfter ? parseInt(opts.chunksAfter, 10) : undefined,
                });
                console.log(out.trim());
              } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                ctx.logger.error(`[brainjar] retrieve failed: ${msg}`);
                process.exitCode = 1;
              }
            },
          );
      },
      { commands: ["brainjar"] },
    );
  },
});

# brainjar-openclaw

OpenClaw memory plugin powered by [Brainjar](https://github.com/Farad-Labs/brainjar) — local SQLite with FTS5, fuzzy correction, entity graph, and vector search.

## What It Does

Gives your OpenClaw agent persistent memory across sessions:

- **Auto-recall** — before each agent run, searches your knowledge bases and injects relevant context (uses `--smart` mode by default: LLM extracts targeted queries from conversation)
- **Auto-sync** — after each agent run, syncs new/changed files to the index
- **Agent tools** — `memory_search`, `memory_retrieve`, `memory_list`, `memory_sync`, `memory_status`
- **CLI commands** — `openclaw brainjar search|retrieve|sync|list|status`

## Prerequisites

Install [Brainjar](https://github.com/Farad-Labs/brainjar):

```bash
brew install rust        # macOS
cargo install brainjar
```

Initialize a knowledge base:

```bash
cd ~/my-agent-workspace
brainjar init
brainjar sync
```

## Installation

```bash
# Clone
git clone https://github.com/Farad-Labs/brainjar-openclaw
cd brainjar-openclaw
npm install
npm run build

# Register with OpenClaw
openclaw config set plugins.entries.brainjar-openclaw.path /path/to/brainjar-openclaw
openclaw config set plugins.entries.brainjar-openclaw.config.configPath /path/to/brainjar.toml
openclaw config set agents.defaults.memory brainjar-openclaw
```

## Configuration

All options in `openclaw.plugin.json` — set via `openclaw config set plugins.entries.brainjar-openclaw.config.<key> <value>`:

| Option | Default | Description |
|--------|---------|-------------|
| `brainjarBin` | `brainjar` | Path to brainjar binary |
| `configPath` | auto-detect | Path to `brainjar.toml` |
| `autoRecall` | `true` | Inject memories before each agent run |
| `autoSync` | `true` | Sync files after each agent run |
| `syncOnStartup` | `true` | Sync on plugin load |
| `maxResults` | `5` | Max results for auto-recall |
| `minScore` | `0.1` | Minimum score threshold |
| `recallMode` | `smart` | Search mode for auto-recall |

### Recall Modes

| Mode | Description |
|------|-------------|
| `smart` | LLM extracts targeted queries from conversation, fans out searches, deduplicates (default) |
| `all` | FTS5 + entity graph + vector similarity |
| `text` | FTS5 full-text only |
| `graph` | Entity/relationship traversal |
| `fuzzy` | Typo-corrected FTS + graph |
| `vector` | Semantic similarity (embedding KNN) |
| `local` | Local nucleo fuzzy matching |

## Agent Tools

### memory_search

Search across knowledge bases with hybrid search.

```
query: "deployment workflow"
mode: "graph"          # optional
limit: 10              # optional
kb: "my-knowledge-base" # optional
```

### memory_retrieve

Drill into a specific chunk from search results with surrounding context.

```
chunk_id: 1234         # from search results
lines_before: 20       # optional — raw lines from source file
lines_after: 20        # optional
chunks_before: 2       # optional — adjacent chunks
chunks_after: 2        # optional
```

### memory_list

List all configured knowledge bases with document counts and sync status.

### memory_sync

Manually trigger a sync. Supports `--force` to re-index everything.

### memory_status

Show index statistics (document counts, graph stats, last sync time).

## Development

```bash
npm install
npm run build
```

## License

MIT

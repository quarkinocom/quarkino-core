#!/usr/bin/env node
/**
 * Quarkino Core — project knowledge MCP server.
 *
 * A tiny, zero-dependency Model Context Protocol server (stdio transport,
 * newline-delimited JSON-RPC 2.0). It exposes the project's durable knowledge
 * base — architecture, decisions, milestones, deployment, and the roadmap —
 * as tools, so a fresh agent session (after /compact or a new day) can pull
 * the full picture back in without losing anything.
 *
 * The knowledge itself lives as markdown in ./knowledge/*.md — that is the
 * source of truth; this server is just the access layer. Edit those files (or
 * use the append_note tool) to keep it current.
 *
 * Registered via the repo-root .mcp.json; connects on the next agent
 * launch (MCP servers are discovered at startup).
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, basename } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const KNOWLEDGE_DIR = join(HERE, "knowledge");
/**
 * The per-endpoint documentation (M30 T30.3) is a second, much larger root:
 * the matrix, the dependency graph and one scenario document per endpoint.
 * It is addressed under an `endpoints/` prefix and deliberately kept OUT of
 * `list_docs` — four hundred scenario files would bury the twenty knowledge
 * documents that tool exists to surface. `search_docs` covers it, and
 * `read_doc("endpoints/...")` reaches it directly.
 */
const ENDPOINTS_DIR = join(HERE, "..", "..", "docs", "endpoints");
const ENDPOINTS_PREFIX = "endpoints/";
const SERVER_INFO = { name: "quarkino-core-knowledge", version: "1.0.0" };
const PROTOCOL_VERSION = "2024-11-05";

// ---- knowledge helpers ----------------------------------------------------

function listDocs() {
  if (!existsSync(KNOWLEDGE_DIR)) return [];
  return readdirSync(KNOWLEDGE_DIR)
    .filter((f) => f.endsWith(".md"))
    .sort();
}

function firstHeading(md) {
  const line = md.split("\n").find((l) => l.startsWith("#"));
  return line ? line.replace(/^#+\s*/, "").trim() : "";
}

/** Every endpoint doc, as `endpoints/<relative path>` names. */
function listEndpointDocs(dir = ENDPOINTS_DIR, prefix = ENDPOINTS_PREFIX) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      out.push(...listEndpointDocs(join(dir, entry.name), `${prefix}${entry.name}/`));
    } else if (entry.name.endsWith(".md")) {
      out.push(`${prefix}${entry.name}`);
    }
  }
  return out.sort();
}

/** Resolve a doc name to a real path inside one of the roots, or throw. */
function resolveDoc(name) {
  const raw = String(name);
  if (raw.startsWith(ENDPOINTS_PREFIX)) {
    const rest = raw.slice(ENDPOINTS_PREFIX.length);
    // Reject traversal rather than sanitising it away: a name with ".." is a
    // bug or an attack, and silently rewriting it hides both.
    if (rest.includes("..")) throw new Error(`Invalid doc name: ${raw}`);
    const path = join(ENDPOINTS_DIR, rest.endsWith(".md") ? rest : `${rest}.md`);
    if (!existsSync(path)) throw new Error(`No such doc: ${raw}`);
    return path;
  }
  const safe = basename(raw); // no path traversal
  const path = join(KNOWLEDGE_DIR, safe.endsWith(".md") ? safe : `${safe}.md`);
  if (!existsSync(path)) throw new Error(`No such doc: ${safe}`);
  return path;
}

function readDoc(name) {
  return readFileSync(resolveDoc(name), "utf8");
}

function searchDocs(query) {
  const q = String(query).toLowerCase();
  const hits = [];
  const scan = (label, path) => {
    readFileSync(path, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (line.toLowerCase().includes(q)) hits.push(`${label}:${i + 1}: ${line.trim()}`);
      });
  };
  for (const file of listDocs()) scan(file, join(KNOWLEDGE_DIR, file));
  for (const file of listEndpointDocs()) scan(file, resolveDoc(file));
  return hits;
}

// ---- tool registry --------------------------------------------------------

const TOOLS = {
  list_docs: {
    description:
      "List the project knowledge documents (architecture, decisions, milestones, deployment, roadmap) with their titles.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run() {
      const rows = listDocs().map((f) => {
        const title = firstHeading(readFileSync(join(KNOWLEDGE_DIR, f), "utf8"));
        return `- ${f} — ${title}`;
      });
      const endpointDocs = listEndpointDocs();
      if (endpointDocs.length) {
        rows.push(
          "",
          `Plus ${endpointDocs.length} endpoint documents under \`${ENDPOINTS_PREFIX}\` ` +
            "(not listed individually). Start from `endpoints/INVENTORY.md`, then " +
            "`endpoints/scenarios/<area>/<ID>.md`. `search_docs` covers them.",
        );
      }
      return rows.length ? rows.join("\n") : "(no knowledge docs yet)";
    },
  },
  read_doc: {
    description: "Read a full project knowledge document by filename (e.g. '02-architecture.md').",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Doc filename, with or without .md" } },
      required: ["name"],
      additionalProperties: false,
    },
    run(args) {
      return readDoc(args.name);
    },
  },
  search: {
    description:
      "Full-text search across all project knowledge docs; returns matching lines with file:line.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
    run(args) {
      const hits = searchDocs(args.query);
      return hits.length ? hits.slice(0, 200).join("\n") : `No matches for "${args.query}".`;
    },
  },
  append_note: {
    description:
      "Append a timestamped note to knowledge/99-notes.md — use to record a new decision or fact so it survives compaction.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
    run(args) {
      const path = join(KNOWLEDGE_DIR, "99-notes.md");
      if (!existsSync(path)) writeFileSync(path, "# Running notes\n\n");
      appendFileSync(path, `\n- (${new Date().toISOString()}) ${args.text}\n`);
      return "Noted.";
    },
  },
};

// ---- JSON-RPC / MCP plumbing ----------------------------------------------

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function handle(msg) {
  const { id, method, params } = msg;
  // Notifications (no id) never get a response.
  if (id === undefined || id === null) return;

  switch (method) {
    case "initialize":
      return reply(id, {
        protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, {
        tools: Object.entries(TOOLS).map(([name, t]) => ({
          name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    case "tools/call": {
      const tool = TOOLS[params?.name];
      if (!tool) return replyError(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const text = tool.run(params.arguments ?? {});
        return reply(id, { content: [{ type: "text", text }] });
      } catch (err) {
        return reply(id, {
          content: [{ type: "text", text: `Error: ${err.message}` }],
          isError: true,
        });
      }
    }
    default:
      return replyError(id, -32601, `Method not found: ${method}`);
  }
}

// Read newline-delimited JSON from stdin.
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try {
      handle(JSON.parse(line));
    } catch {
      // Ignore malformed lines rather than crash the server.
    }
  }
});
process.stdin.on("end", () => process.exit(0));

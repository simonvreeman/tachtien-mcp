# Tachtien MCP

Stateless MCP server for the word *tachtien* (ontelbaar veel) on one Cloudflare Worker. Content mirrors https://tachtien.nl, whose static site lives in the separate repo `~/Documents/GitHub/tachtien`.

**Live**: https://mcp.tachtien.nl/mcp (custom domain `mcp.tachtien.nl`, Worker `tachtien-mcp`)

## Commands

```bash
npm install
npm run dev            # wrangler dev at http://localhost:8787
npm test               # vitest in workerd (@cloudflare/vitest-plugin)
npm run check:drift    # src/entry.js vs the live tachtien.nl; exits 1 on drift
npm run deploy         # wrangler deploy
```

GitHub Actions (`.github/workflows/verify.yml`) runs `npm test` on every push to main and every PR, and `check:drift` weekly and on demand. Deploys stay manual.

## Architecture

```
mcp.tachtien.nl  →  src/worker.js
  GET|HEAD /                                  inline HTML info page (ETag/304, Link discovery header)
  *        /mcp                               src/mcp.js (createMcpHandler from agents/mcp/server, stateless, any origin)
  GET      /.well-known/mcp/server-card.json  serverCard(), built from the same TOOLS as the server
  GET      /.well-known/security.txt
  GET      /robots.txt                        Content-Signal: search, ai-input, ai-train all yes; Agentmap to tachtien.nl
  GET      /favicon.ico                       301 to tachtien.nl (icons live on the site)
  GET      /privacy                           301 to tachtien.nl/privacy (scanners look for it on this host)
  else                                        HTML 404 (405 for non-GET/HEAD)
```

tachtien.nl advertises the card with `Link: <https://mcp.tachtien.nl/.well-known/mcp/server-card.json>; rel="mcp"` in its `_headers`, redirects its own `/.well-known/mcp/server-card.json` here (`_redirects`), lists the server in `/llms.txt`, `/.well-known/api-catalog` and `/.well-known/ai-catalog.json`, ships an agent skill under `/.well-known/agent-skills/`, and registers the same five tools in the browser with `webmcp.js` (calls are forwarded to `/mcp`). Prompts are not in `webmcp.js`.

**Key files:**
- `src/entry.js` — the dictionary entry as frozen data, `entryMarkdown()`. Only content source.
- `src/playful.js` — `tachtienify(text)`, `isTachtien(amount)`; pure, no MCP imports. `VAGUE_AMOUNTS`, `APPROX_BEFORE` and `APPROX_MIN` drive both, so whatever `is_tachtien` accepts, `tachtienify` replaces.
- `src/mcp.js` — tool and prompt schemas at module scope; `createServer()` registers five read-only tools, three prompts (`uitleg`, `herschrijf`, `zin`, with completions) and resource `tachtien://entry`.
- `scripts/check-drift.mjs` — Node script, not a test, so `npm test` never hits the network. Parses the site with `parse5`.

## Code style

- Vanilla JS, ESM, no TypeScript, no build step. Same stack and idiom as `~/Documents/GitHub/seo`.
- Runtime deps: `agents`, `@modelcontextprotocol/server`, `zod`. Dev: `wrangler`, `vitest`, `@cloudflare/vitest-plugin`, `parse5`.
- JSDoc on exported functions. Tool descriptions in English, content and `is_tachtien` reasons in Dutch.
- Tests in `test/`, one file per module.

## Gotchas

- **Change the site first, then `entry.js`.** After editing tachtien.nl, update `entry.js` and run `npm run check:drift`; tests pin counts (2 examples, 14 mentions: 4 twitter, 4 press, 6 cityguys).
- **A tool change touches the site too.** Renaming a tool or changing its description means regenerating `webmcp.js` in the tachtien repo from `tools/list`; editing the site's `SKILL.md` means updating its sha256 in `agent-skills/index.json`. `check:drift` catches both (it reads the live server card; pass a local card URL as the second argument before deploying).
- **`createMcpHandler` takes a factory** (`() => McpServer`). Passing a server instance selects the deprecated SDK v1 path.
- **Every tool has an `outputSchema`** and returns `structuredContent` plus the same data as JSON text. The SDK validates the result against the schema, so a new field in `entry.js` must be added to the schema too.
- **Exact numbers are never tachtien**, by design. Estimates are, from `APPROX_MIN` (50) up: "ongeveer honderd", "~200", "100+", and lower bounds ("meer dan 50", "ruim honderd", "at least 50", "minstens 50") count as estimates. For whole-number counts, an exclusive lower bound of 49 also qualifies; an inclusive bound of 49 does not. Both playful tools share the threshold and clause-local negation checks; the rewriter leaves negated amounts unchanged. A four-digit number from 1000 to 2100 after a date marker is a year ("rond 2014"), not an estimate. A plain JSON number is always exact.
- **The info page copy lives next to the definitions.** Each tool and prompt in `src/mcp.js` has a Dutch `pageDescription` (HTML) that the info page renders; it is stripped before `registerTool`, so clients never see it. A new tool or prompt needs one; the server card needs no edit, it reads `TOOLS` and `PROMPTS`.
- **The server card lists the full tool definitions** (`title`, `inputSchema`, `outputSchema`, all four annotation hints), the same as `tools/list`, so clients that read only the card see what the server registers. The Claude directory portal and the M8ven scanner read `tools/list`. `jsonSchema()` in `src/mcp.js` mirrors the SDK's zod conversion; a test fails if the card and `tools/list` differ.
- **Every tool has a bilingual `title`** ("Dutch / English"). The Claude directory requires a `title` and `readOnlyHint` or `destructiveHint` on every tool; a new tool needs all of them.
- **Bump the version in three places.** `package.json`, `server.json` (official MCP Registry, `nl.tachtien/tachtien`) and `gemini-extension.json` must match. The registry rejects a version it already has, and publishing needs the domain private key for tachtien.nl, which is not in any repo.
- **The page's ETag is computed at startup** from the HTML; compare it without `W/`, because Cloudflare weakens it when compressing.
- **Invalid tool input is a tool error** (`isError: true`, "Input validation error ..."), not a JSON-RPC error; the SDK validates before the tool body runs.

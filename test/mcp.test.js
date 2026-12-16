import { describe, it, expect } from "vitest";
import { handleMcp, serverCard } from "../src/mcp.js";
import pkg from "../package.json";

const rpc = (body) => new Request("https://mcp.tachtien.nl/mcp", {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify(body),
});
const parse = async (res) => {
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text);
};
const send = async (method, params) => parse(await handleMcp(rpc({ jsonrpc: "2.0", id: 1, method, params }), {}, {}));
const call = async (name, args = {}) => (await send("tools/call", { name, arguments: args })).result;
const data = (result) => JSON.parse(result.content[0].text);

describe("mcp", () => {
  it("initializes with every advertised protocol version and lists the five tools", async () => {
    for (const protocolVersion of serverCard().supportedProtocolVersions) {
      const init = await handleMcp(rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion, capabilities: {}, clientInfo: { name: "t", version: "0" } } }), {}, {});
      expect(init.status, protocolVersion).toBe(200);
      expect((await parse(init)).result.serverInfo, protocolVersion).toEqual({ name: "tachtien", version: pkg.version });
    }
    const { result } = await send("tools/list");
    expect(result.tools.map((t) => t.name).sort()).toEqual(["define", "examples", "is_tachtien", "mentions", "tachtienify"]);
    for (const t of result.tools) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      expect(t.title, t.name).toMatch(/^\S.* \/ \S.*$/);
      expect(t.outputSchema?.type, t.name).toBe("object");
    }
    const mentions = result.tools.find((t) => t.name === "mentions");
    expect(mentions.inputSchema.properties.source.enum).toEqual(["twitter", "press", "cityguys"]);
    const { amount } = result.tools.find((t) => t.name === "is_tachtien").inputSchema.properties;
    expect(amount.examples).toEqual(["heel veel", "ongeveer honderd", 18]);
    for (const example of amount.examples) expect((await call("is_tachtien", { amount: example })).isError, String(example)).toBeFalsy();
  });
  it("defines the word", async () => {
    const result = await call("define");
    expect(result.isError).toBeFalsy();
    expect(data(result)).toMatchObject({ word: "tachtien", pronunciation: { ipa: "tɑxtin" }, definition: "Ontelbaar veel." });
    expect(data(result)).not.toHaveProperty("mentions");
  });
  it("returns all examples, or one at random", async () => {
    expect(data(await call("examples")).examples).toHaveLength(2);
    expect(data(await call("examples", { random: true })).examples).toHaveLength(1);
  });
  it("filters mentions by source", async () => {
    expect(data(await call("mentions")).mentions).toHaveLength(14);
    const press = data(await call("mentions", { source: "press" })).mentions;
    expect(press).toHaveLength(4);
    expect(press.every((m) => m.source === "press")).toBe(true);
  });
  it("tachtienifies text", async () => {
    expect(data(await call("tachtienify", { text: "heel veel bier, ongeveer 60" }))).toEqual({
      text: "tachtien bier, tachtien",
      replacements: 2,
      replaced: [{ text: "heel veel", index: 0 }, { text: "ongeveer 60", index: 16 }],
    });
  });
  it("judges amounts given as number or text", async () => {
    expect(data(await call("is_tachtien", { amount: 18 })).isTachtien).toBe(false);
    expect(data(await call("is_tachtien", { amount: "ontelbaar veel" })).isTachtien).toBe(true);
    expect(data(await call("is_tachtien", { amount: "ongeveer honderd" })).isTachtien).toBe(true);
  });
  it("handles lower bounds and negation consistently through both tools", async () => {
    for (const [amount, expected] of [["at least 50", true], ["meer dan 49", true], ["at least 49", false], ["not a lot of", false], ["niet ongeveer 1000", false]]) {
      const judgment = await call("is_tachtien", { amount });
      expect(judgment.isError, amount).toBeFalsy();
      expect(judgment.structuredContent.isTachtien, amount).toBe(expected);
      const rewritten = await call("tachtienify", { text: amount });
      expect(rewritten.isError, amount).toBeFalsy();
      expect(rewritten.structuredContent.text, amount).toBe(expected ? "tachtien" : amount);
    }
  });
  it("returns structuredContent equal to the text result for every tool", async () => {
    const calls = [["define"], ["examples", { random: true }], ["mentions"], ["tachtienify", { text: "heel veel" }], ["is_tachtien", { amount: 3 }]];
    for (const [name, args] of calls) {
      const result = await call(name, args);
      expect(result.isError, name).toBeFalsy();
      expect(result.structuredContent, name).toEqual(data(result));
    }
  });
  it("accepts browser requests from any origin", async () => {
    const req = rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    req.headers.set("origin", "https://example.com");
    const res = await handleMcp(req, {}, {});
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
  it("accepts a browser CORS preflight", async () => {
    const req = new Request("https://mcp.tachtien.nl/mcp", {
      method: "OPTIONS",
      headers: { origin: "https://example.com", "access-control-request-method": "POST" },
    });
    const res = await handleMcp(req, {}, {});
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
  it("rejects malformed JSON-RPC without a server error", async () => {
    const req = new Request("https://mcp.tachtien.nl/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: "not JSON",
    });
    const res = await handleMcp(req, {}, {});
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
  it("reports invalid input as a tool error", async () => {
    const empty = await call("tachtienify", { text: "" });
    expect(empty.isError).toBe(true);
    expect(empty.content[0].text).toMatch(/^Input validation error/);
    expect((await call("mentions", { source: "facebook" })).isError).toBe(true);
  });
  it("lists and reads the entry resource", async () => {
    const { result: list } = await send("resources/list");
    expect(list.resources).toEqual([expect.objectContaining({ uri: "tachtien://entry", mimeType: "text/markdown" })]);
    const { result } = await send("resources/read", { uri: "tachtien://entry" });
    expect(result.contents[0]).toMatchObject({ uri: "tachtien://entry", mimeType: "text/markdown" });
    expect(result.contents[0].text).toMatch(/^# tach·tien/);
  });
  it("lists the three prompts", async () => {
    const { result } = await send("prompts/list");
    expect(result.prompts.map((p) => p.name).sort()).toEqual(["herschrijf", "uitleg", "zin"]);
    const herschrijf = result.prompts.find((p) => p.name === "herschrijf");
    expect(herschrijf.arguments).toEqual([expect.objectContaining({ name: "tekst", required: true })]);
  });
  it("explains the word with the entry embedded, in Dutch or English", async () => {
    const { result } = await send("prompts/get", { name: "uitleg", arguments: {} });
    expect(result.messages[0].content).toMatchObject({ type: "resource", resource: { uri: "tachtien://entry" } });
    expect(result.messages[1].content.text).toMatch(/^Leg me/);
    const en = (await send("prompts/get", { name: "uitleg", arguments: { taal: "English" } })).result;
    expect(en.messages[1].content.text).toMatch(/^Explain/);
  });
  it("rewrites with the tachtienify result in the prompt", async () => {
    const { result } = await send("prompts/get", { name: "herschrijf", arguments: { tekst: "Ik las ongeveer honderd mails" } });
    expect(result.messages[0].content.text).toContain("Ik las tachtien mails");
    expect(result.messages[0].content.text).toContain('"ongeveer honderd"');
    const none = (await send("prompts/get", { name: "herschrijf", arguments: { tekst: "18 mails" } })).result;
    expect(none.messages[0].content.text).toContain("geen vage");
  });
  it("asks for a sentence in the style of the examples", async () => {
    const { result } = await send("prompts/get", { name: "zin", arguments: { onderwerp: "mails" } });
    expect(result.messages[0].content.text).toContain("Tachtien Bloody Mary's graag!");
    expect(result.messages[0].content.text).toContain("over mails");
  });
  it("completes prompt arguments", async () => {
    const complete = async (name, argument, value) =>
      (await send("completion/complete", { ref: { type: "ref/prompt", name }, argument: { name: argument, value } })).result.completion.values;
    expect(await complete("uitleg", "taal", "e")).toEqual(["English"]);
    expect(await complete("zin", "onderwerp", "K")).toEqual(["kopstootjes", "katers"]);
  });
});

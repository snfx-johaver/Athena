import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const [distArgument, presentationArgument] = process.argv.slice(2);
if (!distArgument || !presentationArgument || process.argv.length !== 4) {
  throw new Error("Usage: node qualify-presentation-context.mjs DISPOSABLE_OPENCLAW_DIST PRESENTATION_MODULE");
}
const dist = fs.realpathSync(distArgument);
const presentation = fs.realpathSync(presentationArgument);
const hashes = {};
const temporary = [];
function moduleContaining(symbol) {
  const matches = fs.readdirSync(dist).filter(name => name.endsWith(".mjs"))
    .map(name => path.join(dist, name))
    .filter(file => fs.readFileSync(file, "utf8").includes(`function ${symbol}(`));
  assert.equal(matches.length, 1, `Exactly one installed definition of ${symbol}`);
  return matches[0];
}
async function expose(symbols) {
  const file = moduleContaining(symbols[0]);
  const source = fs.readFileSync(file, "utf8");
  for (const symbol of symbols) assert.ok(source.includes(`function ${symbol}(`));
  hashes[path.basename(file)] = createHash("sha256").update(source).digest("hex");
  const copy = path.join(dist, `.presentation-qualification-${randomUUID()}.mjs`);
  temporary.push(copy);
  fs.writeFileSync(copy, `${source}\nexport { ${symbols.join(", ")} };\n`, { flag: "wx" });
  return import(pathToFileURL(copy).href);
}
try {
  // Export-only copies keep the installed input, lifecycle and callback code unchanged.
  const { resolveOpenClawPluginToolInputs } = await expose(["resolveOpenClawPluginToolInputs"]);
  const { createPluginToolFactoryContext, bindPluginToolCallbacks } =
    await expose(["createPluginToolFactoryContext", "bindPluginToolCallbacks"]);
  const { registerPresentationTools } = await import(pathToFileURL(presentation).href);
  hashes.presentation = createHash("sha256").update(fs.readFileSync(presentation)).digest("hex");
  const config = { agents: { defaults: { workspace: "/tmp/frost-widget-fixture" },
    entries: { main: { workspace: "/tmp/frost-widget-fixture" } } } };
  const registrations = [];
  let afterCatalog = () => {};
  let reads = 0;
  registerPresentationTools({ registerTool: registration => registrations.push(registration) }, {
    endpoint: "https://fixture.invalid/api/frost/boards", token: "fixture-".repeat(8),
    fetchImpl: async () => {
      reads++;
      afterCatalog();
      return { ok: true, json: async () => ({
        version: 1, catalog: [{ id: "infrastructure", enabled: true }, { id: "clock", enabled: true }],
        boards: { personas: ["grid"] },
        widgetPresentation: { type: "widget.present", version: 1,
          update: { mode: "source-refresh", widgetIds: ["infrastructure"] },
          clear: { mode: "dismiss" } },
      }) };
    },
  });
  let checks = 0;
  for (const name of ["presentation_update_widget", "presentation_clear_widget"]) {
    const registration = registrations.find(item => item.create?.({}).name === name);
    assert.equal(registration.contextVersion, 2);
    function nativeTool({ admitted = true } = {}) {
      const session = "agent:main:snfx-web-fixture";
      let activeSession = session;
      let current = true;
      const { context } = resolveOpenClawPluginToolInputs({
        options: { config, runId: "native-run-fixture",
          agentSessionKey: session, sessionId: "physical-session-fixture" },
        resolvedConfig: config, runtimeConfig: config, getRuntimeConfig: () => config,
      });
      assert.equal(context.agentId, "main");
      assert.equal(context.sessionKey, session);
      assert.equal(context.runId, "native-run-fixture");
      const record = { id: "snfx-board-publisher", enabled: true, status: "loaded" };
      const registry = { plugins: [record], memoryCapabilities: [] };
      const entry = { pluginId: record.id, contextVersion: 2, source: presentation };
      const factoryContext = createPluginToolFactoryContext({
        entry, registry, context,
        ...(admitted ? { assertInvocationCurrent() {
          if (!current) throw new Error("Fixture invocation retired");
          if (activeSession !== session) throw new Error("Fixture session changed");
        } } : {}),
      });
      assert.equal(factoryContext.runId, "native-run-fixture");
      const tool = bindPluginToolCallbacks(entry, registry, registration.create(factoryContext),
        factoryContext.assertInvocationCurrent);
      return { tool, retire() { current = false; },
        crossSession() { activeSession = "agent:main:another"; },
        unload() { record.status = "disabled"; } };
    }
    const params = { widgetId: name.includes("update") ? "infrastructure" : "clock" };
    afterCatalog = () => {};
    const result = await nativeTool().tool.execute("tool-fixture", params);
    assert.equal(result.details.status, "requested");
    assert.equal(result.details.presentation.type, name.includes("update") ? "widget.update" : "widget.clear");
    checks++;
    for (const retire of ["retire", "crossSession", "unload"]) {
      const invocation = nativeTool();
      const before = reads;
      invocation[retire]();
      await assert.rejects(invocation.tool.execute("tool-fixture", params), /retired|session changed|no longer active/);
      assert.equal(reads, before);
      checks++;
    }
    const unavailable = nativeTool({ admitted: false });
    await assert.rejects(unavailable.tool.execute("tool-fixture", params), /authority is unavailable/);
    checks++;
    const delayed = nativeTool();
    afterCatalog = () => delayed.crossSession();
    await assert.rejects(delayed.tool.execute("tool-fixture", params), /session changed/);
    checks++;
    afterCatalog = () => {};
    for (const field of ["runId", "sessionKey", "agentId", "owner"]) {
      await assert.rejects(nativeTool().tool.execute("tool-fixture", { ...params, [field]: "forged" }), /Invalid/);
      checks++;
    }
  }
  console.log(JSON.stringify({ checks, hashes, network: "fixture-only; run with --network none",
    qualification: "installed native context and callback code; not live browser acceptance" }, null, 2));
} finally {
  for (const file of temporary) fs.unlinkSync(file);
}

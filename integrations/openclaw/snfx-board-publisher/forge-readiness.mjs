import { spawn } from "node:child_process";

export const FORGE_READINESS_METHOD = "snfx.forge.readiness";
const QUERY = "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){"
  + "suggestedActors(capabilities:[CAN_BE_ASSIGNED],first:100){nodes{login}pageInfo{hasNextPage}}}}";
const result = (state, reason) => ({ state, reason });

function runGh(args, { signal, capture = false }, spawnImpl = spawn) {
  return new Promise(resolve => {
    let output = "";
    let failure;
    const child = spawnImpl("gh", args, { shell: false, signal,
      stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"] });
    const timer = setTimeout(() => { failure = "Native gh check timed out"; child.kill("SIGKILL"); }, 5000);
    const abort = () => child.kill("SIGKILL");
    signal.addEventListener("abort", abort, { once: true });
    child.on("error", error => {
      failure = error.code === "ENOENT" ? "Native gh executable unavailable" : "Native gh execution unavailable";
    });
    child.stdout?.on("data", chunk => {
      if (Buffer.byteLength(output) + chunk.length > 32768) {
        failure = "Native gh response exceeded bound";
        child.kill("SIGKILL");
      } else output += chunk.toString("utf8");
    });
    child.on("close", code => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      resolve(failure ? { unavailable: failure } : { code, output });
    });
  });
}

export function createForgeReadinessRpc({ runtime, trustedDeviceId, run = runGh }) {
  let active;
  let settled;
  let stopped = false;
  const handler = async ({ params, client, signal, hasCurrentClientAuthority, respond }) => {
    const unavailable = reason => ({
      agentId: "forge", account: result("unverified", reason),
      repositories: (Array.isArray(params?.repositories) ? params.repositories : [])
        .map(repository => ({ repository, ...result("unverified", reason) })),
    });
    const current = () => {
      try {
        return !stopped && !signal?.aborted
          && typeof hasCurrentClientAuthority === "function" && hasCurrentClientAuthority() === true
          && runtime?.config?.current?.()?.plugins?.entries?.["snfx-board-publisher"]?.config?.trustedSNFXDeviceId === trustedDeviceId;
      } catch { return false; }
    };
    if (!params || Object.keys(params).length !== 1 || !Array.isArray(params.repositories)
        || params.repositories.length > 25 || new Set(params.repositories).size !== params.repositories.length
        || params.repositories.some(repository => typeof repository !== "string" || repository.length > 201
          || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))) {
      respond(false, undefined, { code: "INVALID_REQUEST", message: "Use validated scoped repository names only." });
      return;
    }
    if (!/^[a-f0-9]{64}$/.test(trustedDeviceId || "") || client?.connect?.role !== "operator"
        || client?.connect?.device?.id !== trustedDeviceId || !current()) {
      respond(true, unavailable("Native readiness caller not admitted"));
      return;
    }
    if (active) { respond(true, unavailable("Native readiness check already running")); return; }
    const controller = new AbortController();
    active = controller;
    let release;
    settled = new Promise(resolve => { release = resolve; });
    const bounded = AbortSignal.any([controller.signal, AbortSignal.timeout(20000), ...(signal ? [signal] : [])]);
    const authority = setInterval(() => { if (!current()) controller.abort(); }, 100);
    try {
      const auth = await run(["auth", "status", "--active", "--hostname", "github.com"], { signal: bounded });
      if (bounded.aborted || !current()) { respond(true, unavailable("Native readiness check interrupted")); return; }
      const account = auth.unavailable ? result("unverified", auth.unavailable)
        : auth.code === 0 ? result("ready", "Native gh authentication verified")
          : result("failed", "Native gh authentication failed");
      const repositories = [];
      let index = 0;
      await Promise.all(Array.from({ length: Math.min(5, params.repositories.length) }, async () => {
        while (index < params.repositories.length) {
          const repository = params.repositories[index++];
          if (account.state !== "ready" || bounded.aborted || !current()) {
            repositories.push({ repository, ...result("unverified", "Native gh authentication required") });
            continue;
          }
          const [owner, name] = repository.split("/");
          const checked = await run(["api", "graphql", "--hostname", "github.com", "--method", "POST", "-f", `query=${QUERY}`,
            "-f", `owner=${owner}`, "-f", `name=${name}`], { signal: bounded, capture: true });
          let status;
          if (checked.unavailable) status = result("unverified", checked.unavailable);
          else if (checked.code !== 0) status = result("failed", "Native assignability query failed");
          else {
            try {
              const response = JSON.parse(checked.output);
              const actors = response?.data?.repository?.suggestedActors;
              if (response.errors || !Array.isArray(actors?.nodes) || actors.nodes.length > 100
                  || actors.nodes.some(actor => typeof actor?.login !== "string")
                  || typeof actors.pageInfo?.hasNextPage !== "boolean") throw new Error();
              status = actors.nodes.some(actor => actor.login === "copilot-swe-agent")
                ? result("ready", "Copilot is assignable")
                : actors.pageInfo.hasNextPage ? result("unverified", "Assignability result is incomplete")
                  : result("failed", "Copilot is not assignable");
            } catch { status = result("failed", "Invalid native assignability response"); }
          }
          repositories.push({ repository, ...status });
        }
      }));
      respond(true, bounded.aborted || !current() ? unavailable("Native readiness check interrupted")
        : { agentId: "forge", account, repositories });
    } catch {
      respond(true, unavailable("Native readiness execution unavailable"));
    } finally {
      clearInterval(authority);
      active = undefined;
      release();
    }
  };
  return { handler, stop() { stopped = true; active?.abort(); return settled; } };
}

export const testing = { runGh };

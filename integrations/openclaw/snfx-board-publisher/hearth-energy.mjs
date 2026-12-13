const fail = message => { throw new Error(`HEARTH energy: ${message}`); };
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hour = 3600000;
const energyUnits = new Set(["Wh", "kWh", "MWh", "GWh", "J", "kJ", "MJ", "GJ"]);

function localParts(date, timeZone) {
  return Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone,
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
    minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(date)
    .filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
}

export function energyPeriod(period, timeZone, now) {
  if (!["today", "this_week", "last_week"].includes(period) || !Number.isFinite(now?.getTime())) {
    fail("invalid period");
  }
  const { year, month, day } = localParts(now, timeZone);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (period !== "today") date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  const boundary = value => {
    const target = value.getTime();
    let result = target;
    for (let attempt = 0; attempt < 4; attempt++) {
      const p = localParts(new Date(result), timeZone);
      const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - target;
      if (offset === 0) return new Date(result).toISOString();
      result -= offset;
    }
    fail("local midnight unavailable");
  };
  const end = period === "last_week" ? boundary(date) : now.toISOString();
  if (period === "last_week") date.setUTCDate(date.getUTCDate() - 7);
  return { start: boundary(date), end };
}

function energyMeters(prefs, info) {
  if (!Array.isArray(prefs?.energy_sources) || !record(info?.cost_sensors)) fail("invalid energy configuration");
  const meters = [];
  const add = (kind, id, cost) => {
    if (id === undefined || id === null) return;
    if (typeof id !== "string" || !id || id.length > 255
        || cost != null && (typeof cost !== "string" || !cost || cost.length > 255)) {
      fail("invalid configured statistic");
    }
    if (meters.some(meter => meter.statistic_id === id)) fail("duplicate configured energy meter");
    meters.push({ kind, statistic_id: id, cost_statistic_id: cost || null });
  };
  for (const source of prefs.energy_sources) {
    if (source.type === "grid") {
      const imports = source.flow_from ?? [source];
      const exports = source.flow_to ?? [source];
      if (!Array.isArray(imports) || !Array.isArray(exports)) fail("invalid grid configuration");
      for (const flow of imports) add("grid_import", flow.stat_energy_from,
        flow.stat_cost || info.cost_sensors[flow.stat_energy_from]);
      for (const flow of exports) add("grid_export", flow.stat_energy_to,
        flow.stat_compensation || info.cost_sensors[flow.stat_energy_to]);
    } else if (source.type === "solar") add("solar_production", source.stat_energy_from);
    else if (source.type === "home") add("home_consumption", source.stat_energy_to);
  }
  if (!meters.length || meters.length > 32) fail("require 1-32 configured electricity meters");
  return meters;
}

function fixedGridCosts(prefs, info) {
  if (prefs.fixed_costs === undefined) return [];
  if (!Array.isArray(prefs.fixed_costs)
      || (info.fixed_cost_sensors !== undefined && !record(info.fixed_cost_sensors))) {
    fail("invalid fixed cost configuration");
  }
  const costs = [];
  for (const entry of prefs.fixed_costs) {
    if (!record(entry)) fail("invalid fixed cost configuration");
    if (entry.type !== "grid") continue;
    if (typeof entry.id !== "string" || !entry.id || entry.id.length > 255
        || costs.some(cost => cost.id === entry.id)) fail("invalid configured fixed cost");
    const statistic = info.fixed_cost_sensors && Object.hasOwn(info.fixed_cost_sensors, entry.id)
      ? info.fixed_cost_sensors[entry.id] : null;
    if (statistic !== null && (typeof statistic !== "string" || !statistic || statistic.length > 255)) {
      fail("invalid configured fixed cost statistic");
    }
    costs.push({ id: entry.id, statistic_id: statistic });
  }
  if (costs.length > 32) fail("too many configured fixed costs");
  return costs;
}

function summarize(rows, range) {
  if (rows === undefined || Array.isArray(rows) && rows.length === 0) {
    return { value: null, complete: false, recorded_through: null };
  }
  if (!Array.isArray(rows)) fail("malformed statistics series");
  if (rows.length > 200) fail("too many hourly statistics");
  const start = Date.parse(range.start), end = Date.parse(range.end);
  let value = 0, cursor = start, seen = false, complete = true, recordedThrough = null;
  for (const row of rows) {
    if (!record(row) || !Number.isFinite(row.start) || !Number.isFinite(row.end)
        || row.end - row.start !== hour || row.start < start || row.end > end
        || row.start < cursor) fail("invalid hourly statistics interval");
    if (row.start !== cursor) complete = false;
    cursor = row.end;
    if (typeof row.change !== "number" || !Number.isFinite(row.change)) complete = false;
    else { value += row.change; seen = true; recordedThrough = new Date(row.end).toISOString(); }
  }
  if (!Number.isFinite(value)) fail("invalid statistics total");
  // Long-term statistics are hourly, not a live meter reading.
  return { value: seen ? value : null, complete: complete && cursor === end,
    recorded_through: recordedThrough };
}

export async function readHearthEnergy({ fixed, period, signal, check,
  WebSocketImpl = globalThis.WebSocket, now = () => new Date() }) {
  check();
  const url = new URL("/api/websocket", fixed.url);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  let socket, pending, sequence = 0, authenticated = false;
  const disconnect = () => {
    if (socket && socket.readyState < 2) socket.close();
  };
  const reject = error => {
    if (pending) { const call = pending; pending = null; call.reject(error); }
    disconnect();
  };
  const aborted = () => reject(new Error("HEARTH energy: read cancelled or timed out"));
  const wait = () => new Promise((resolve, rejectCall) => { pending = { resolve, reject: rejectCall }; });
  const receive = result => { const call = pending; pending = null; call.resolve(result); };
  try {
    signal.throwIfAborted();
    const ready = wait();
    socket = new WebSocketImpl(url.href);
    signal.addEventListener("abort", aborted, { once: true });
    socket.addEventListener("message", event => {
      try {
        check();
        if (typeof event.data !== "string" || Buffer.byteLength(event.data) > 1048576) fail("invalid response size");
        const message = JSON.parse(event.data);
        if (!pending || !record(message)) fail("unexpected response");
        if (!authenticated) {
          if (message.type === "auth_required") {
            if (sequence !== 0) fail("repeated authentication challenge");
            sequence++;
            socket.send(JSON.stringify({ type: "auth", access_token: fixed.authorization.slice(7) }));
          } else if (message.type === "auth_ok" && sequence === 1) {
            authenticated = true;
            receive();
          } else fail("authentication rejected");
        } else {
          if (message.type !== "result" || message.id !== sequence || message.success !== true
              || !Object.hasOwn(message, "result")) fail("read rejected or malformed");
          receive(message.result);
        }
      } catch {
        reject(new Error("HEARTH energy: response rejected or authority expired"));
      }
    });
    socket.addEventListener("error", () => reject(new Error("HEARTH energy: connection failed")));
    socket.addEventListener("close", () => reject(new Error("HEARTH energy: connection closed")));
    await ready;
    const read = async request => {
      check();
      const result = wait();
      try { socket.send(JSON.stringify({ id: ++sequence, ...request })); }
      catch { reject(new Error("HEARTH energy: read dispatch failed")); }
      const value = await result;
      check();
      return value;
    };
    const config = await read({ type: "get_config" });
    if (typeof config?.time_zone !== "string") fail("Home Assistant timezone unavailable");
    const range = energyPeriod(period, config.time_zone, now());
    const prefs = await read({ type: "energy/get_prefs" });
    const info = await read({ type: "energy/info" });
    const meters = energyMeters(prefs, info);
    const fixedCosts = fixedGridCosts(prefs, info);
    const ids = [...new Set([...meters.flatMap(meter => [meter.statistic_id, meter.cost_statistic_id]),
      ...fixedCosts.map(cost => cost.statistic_id)].filter(Boolean))];
    const metadata = await read({ type: "recorder/get_statistics_metadata", statistic_ids: ids });
    if (!Array.isArray(metadata)) fail("statistics metadata unavailable");
    const stats = await read({ type: "recorder/statistics_during_period",
      start_time: range.start, end_time: range.end, statistic_ids: ids,
      period: "hour", types: ["change"], units: { energy: "kWh" } });
    if (!record(stats)) fail("statistics unavailable");
    const meta = id => metadata.find(item => item.statistic_id === id);
    const currency = typeof config.currency === "string" && config.currency ? config.currency : null;
    const costFor = id => {
      const costMeta = meta(id);
      if (!id || !costMeta?.has_sum || !currency || costMeta.statistics_unit_of_measurement !== currency) return null;
      const cost = summarize(stats[id], range);
      return { amount: cost.value, currency, complete: cost.complete, recorded_through: cost.recorded_through };
    };
    const values = meters.map(meter => {
      const energyMeta = meta(meter.statistic_id);
      if (!energyMeta) fail("energy statistic metadata missing");
      if (!energyMeta.has_sum) fail("energy statistic sum unavailable");
      if (energyMeta.statistics_unit_of_measurement == null) fail("energy statistic unit missing");
      if (!energyUnits.has(energyMeta.statistics_unit_of_measurement)) fail("energy statistic unit unsupported");
      const energy = summarize(stats[meter.statistic_id], range);
      return { kind: meter.kind, statistic_id: meter.statistic_id,
        kwh: energy.value, complete: energy.complete, recorded_through: energy.recorded_through,
        cost: costFor(meter.cost_statistic_id) };
    });
    check();
    return { period, time_zone: config.time_zone, ...range, meters: values,
      fixed_costs: fixedCosts.map(cost => ({ ...cost, cost: costFor(cost.statistic_id) })),
      note: "Recorded hourly electricity statistics, not live usage. Missing data/cost is unavailable, not zero. "
        + "Current periods are partial. Grid import is not total household consumption; do not add overlapping meters. "
        + "Meter costs are variable import costs or export compensation; fixed grid charges are listed separately. "
        + "Answer the energy question directly in Chat; do not hand off." };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("HEARTH energy:")) throw error;
    fail("read unavailable");
  } finally {
    signal.removeEventListener("abort", aborted);
    disconnect();
  }
}

// DuckDB running in the browser. The Parquet files from the pipeline become SQL tables:
// daily, hourly, spikes, stories, rising, titles, series, forecast.
import * as duckdb from "../vendor/duckdb.mjs";

const CDN = "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/dist/";
const BUNDLES = {
  mvp: { mainModule: CDN + "duckdb-mvp.wasm", mainWorker: CDN + "duckdb-browser-mvp.worker.js" },
  eh: { mainModule: CDN + "duckdb-eh.wasm", mainWorker: CDN + "duckdb-browser-eh.worker.js" },
};

// Tables, and the files behind them. "daily" is filled month by month.
export const TABLES = {
  daily: "Top 1000 articles per language per day, about a year",
  hourly: "Top 500 articles per language per hour, last 48 hours",
  spikes: "Days a page jumped to at least 3x its usual views",
  stories: "The same article spiking in two or more languages on one day",
  rising: "Pages climbing fastest in the newest hour",
  titles: "English title for non-English articles",
  series: "Full daily history of the pages we forecast",
  forecast: "Predictions: last month (to check) and the next 7 days",
};

let conn = null;
let ready = null;
const loaded = new Set();

async function fetchFile(db, name) {
  const res = await fetch("data/" + name);
  if (!res.ok) throw new Error(`data/${name}: ${res.status}`);
  await db.registerFileBuffer(name, new Uint8Array(await res.arrayBuffer()));
  loaded.add(name);
}

async function makeView(table, files) {
  const list = files.filter(f => loaded.has(f)).map(f => `'${f}'`);
  if (!list.length) return;
  await conn.query(`CREATE OR REPLACE VIEW ${table} AS SELECT * FROM read_parquet([${list.join(",")}])`);
}

export function start(meta, onProgress = () => {}) {
  if (ready) return ready;
  ready = (async () => {
    const bundle = await duckdb.selectBundle(BUNDLES);
    const workerUrl = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
    const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(workerUrl));
    await db.instantiate(bundle.mainModule);
    URL.revokeObjectURL(workerUrl);
    conn = await db.connect();
    // the Parquet reader is an extension: our own copy first, DuckDB's server if that fails
    try {
      await conn.query(`SET custom_extension_repository = '${new URL("data/_ext", location.href).href}'`);
      await conn.query("LOAD parquet");
    } catch {
      await conn.query("RESET custom_extension_repository");
      await conn.query("LOAD parquet");
    }
    onProgress("Loading tables");

    const files = meta.files || [];
    const months = files.filter(f => f.startsWith("daily/")).sort();
    const small = files.filter(f => !f.startsWith("daily/"));
    // small tables and the newest two months first: enough for every view to open
    await Promise.all([...small, ...months.slice(-2)].map(f => fetchFile(db, f).catch(() => {})));
    for (const t of Object.keys(TABLES)) {
      if (t === "daily") await makeView("daily", months);
      else await makeView(t, small.filter(f => f === `${t}.parquet`));
    }
    // the rest of the year in the background
    (async () => {
      for (const f of months.slice(0, -2).reverse()) {
        await fetchFile(db, f).catch(() => {});
        await makeView("daily", months);
      }
      dispatchEvent(new CustomEvent("pulse:daily-complete"));
    })();
    return conn;
  })();
  return ready;
}

// Rows as plain objects. BigInts become numbers, dates become Date objects.
export async function query(sql) {
  const c = await ready;
  const table = await c.query(sql);
  const fields = table.schema.fields.map(f => f.name);
  // whole numbers of any size (DuckDB's sum() gives 128-bit integers) become plain numbers
  const numeric = table.schema.fields.map(f => /^(Int|Uint|Decimal|Float)/i.test(String(f.type)));
  const rows = [];
  for (const row of table) {
    const o = {};
    fields.forEach((name, i) => {
      let v = row[name];
      if (v != null && (typeof v === "bigint" || (numeric[i] && typeof v !== "number"))) v = Number(String(v));
      o[name] = v;
    });
    rows.push(o);
  }
  rows.columns = fields;
  rows.types = table.schema.fields.map(f => String(f.type));
  return rows;
}

export const sqlString = s => "'" + String(s).replaceAll("'", "''") + "'";

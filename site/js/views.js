// The six views. Each has a title and render({arg, main, onCleanup}); some also update(arg)
// to change their argument without a page transition.
import * as db from "./db.js";
import { heatStrip, matrix, seismogram, sparkline, timeChart } from "./charts.js";
import {
  LANG_ORDER, chip, color, day, fmt, full, h, isoDay, key, langName, langSeg, longDate, seg, show,
  state, times, toDate, unkey, waiting,
} from "./util.js";
import { go, openPage } from "./app.js";

const q = db.query, s = db.sqlString;
const intro = (title, text, side) => h("div", { class: "intro" }, h("div", {}, h("h1", {}, title), h("p", { class: "lede" }, text)), side || "");
const englishOf = (lang, row) => (lang !== "en" && row.en_title ? show(row.en_title) : null);

async function ready(box, text) {
  box.replaceChildren(waiting(text));
  await db.start(state.meta);
  box.replaceChildren();
}

function failed(box, err) {
  console.error(err);
  box.replaceChildren(h("div", { class: "error" }, "This part could not load: " + (err?.message || err)));
}

function pageRow({ rank, lang, title, english, spark, views, change, up }) {
  const li = h("li", { class: "row", tabindex: 0, role: "button", "aria-label": `${show(title)}, ${full(views)} views` },
    h("span", { class: "rank num" }, rank),
    h("span", { class: "t" }, h("b", { dir: "auto" }, show(title)), english ? h("span", {}, english) : null),
    h("span", { class: "spark-cell" }, spark ? sparkline(spark, lang) : ""),
    h("span", { class: "v num" }, fmt(views)),
    h("span", { class: "x num " + (up ? "up" : "flat") }, change));
  const open = () => openPage(lang, title);
  li.addEventListener("click", open);
  li.addEventListener("keydown", e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open()));
  return li;
}

// ================================================================== Now
export const now = {
  title: "Now",
  render({ main, onCleanup }) {
    const p = state.pulse;
    const latest = p?.hours?.at(-1);
    main.append(intro("What eight Wikipedias are reading, hour by hour",
      "Each line is one language's total views per hour over the last two days, so you can watch readers wake up across time zones. Beside each line: the page climbing fastest in that language right now."));
    const hero = h("div", { class: "panel seismo" });
    main.append(hero);
    if (p) onCleanup(seismogram(hero, p, { onPick: openPage }));
    else hero.append(h("div", { class: "empty" }, "The hourly data is still arriving."));

    let lang = state.lang, win = "hour";
    const list = h("ol", { class: "rows" });
    const note = h("p", { class: "note" });
    const sec = h("section", { class: "section" },
      h("div", { class: "section-head" },
        h("div", {}, h("h2", {}, "Climbing fastest"),
          h("p", {}, latest ? `Compared with the hours or days before. Latest hour: ${new Date(latest.replace(" ", "T") + "Z").toLocaleString("en", { hour: "numeric", weekday: "long" })}, your time.` : "")),
        seg([{ value: "hour", label: "This hour" }, { value: "day", label: "Last 24 hours" }, { value: "week", label: "Last 7 days" }],
          win, v => { win = v; load(); }, "Time window")),
      h("div", { style: { marginBottom: "14px" } }, langSeg(lang, v => { lang = state.lang = v; load(); })),
      h("div", { class: "panel", style: { padding: "6px" } }, list), note);
    main.append(sec);

    async function load() {
      const mine = ++load.n;
      try {
        await ready(list, "Loading the database (first visit takes a few seconds)");
        let rows;
        if (win === "hour") {
          rows = (await q(`SELECT title, en_title, views, baseline, ratio, spark FROM rising WHERE lang=${s(lang)} ORDER BY score DESC LIMIT 20`))
            .map(r => ({ ...r, spark: r.spark.split(","), change: times(r.ratio), up: r.ratio >= 1.5 }));
          note.textContent = "×3 means three times the page's average over the previous 24 hours. Pages that were not in the top 500 count as if they were just below it, so the real jump is often bigger.";
        } else if (win === "day") {
          const hours = (await q(`SELECT DISTINCT hour FROM hourly ORDER BY hour`)).map(r => +toDate(r.hour));
          rows = await q(`
            WITH h AS (SELECT * FROM hourly WHERE lang=${s(lang)}), m AS (SELECT max(hour) AS mx FROM h),
            cur AS (SELECT title, sum(views)::BIGINT AS views FROM h, m WHERE hour > mx - INTERVAL 24 HOUR GROUP BY title),
            prev AS (SELECT title, sum(views)::BIGINT AS prev FROM h, m WHERE hour <= mx - INTERVAL 24 HOUR GROUP BY title),
            top AS (SELECT cur.*, prev.prev FROM cur LEFT JOIN prev USING (title) ORDER BY views DESC LIMIT 20)
            SELECT top.*, t.en_title, (SELECT list(hour ORDER BY hour) FROM h WHERE h.title = top.title) AS hs,
                   (SELECT list(views ORDER BY hour) FROM h WHERE h.title = top.title) AS vs
            FROM top LEFT JOIN titles t ON t.lang = ${s(lang)} AND t.title = top.title ORDER BY views DESC`);
          rows = rows.map(r => {
            const m = new Map([...r.hs].map((x, i) => [+toDate(x), r.vs.get(i)]));
            const change = r.prev ? (r.views / r.prev - 1) * 100 : null;
            return { ...r, spark: hours.map(t => m.get(t) ?? null),
              change: change == null ? "New" : `${change >= 0 ? "+" : ""}${Math.round(change)}%`, up: change == null || change > 25 };
          });
          note.textContent = "Most-read pages over the last 24 hours, with the change from the 24 hours before.";
        } else {
          rows = await q(`
            WITH d AS (SELECT * FROM daily WHERE lang=${s(lang)} AND date > (SELECT max(date) FROM daily) - INTERVAL 28 DAY),
            m AS (SELECT max(date) AS mx FROM d),
            cur AS (SELECT title, sum(views)::BIGINT AS views FROM d, m WHERE date > mx - INTERVAL 7 DAY GROUP BY title),
            prev AS (SELECT title, sum(views)::BIGINT AS prev FROM d, m WHERE date <= mx - INTERVAL 7 DAY AND date > mx - INTERVAL 14 DAY GROUP BY title),
            top AS (SELECT cur.*, prev.prev FROM cur LEFT JOIN prev USING (title) ORDER BY views DESC LIMIT 20)
            SELECT top.*, t.en_title, (SELECT list(views ORDER BY date) FROM d WHERE d.title = top.title) AS vs
            FROM top LEFT JOIN titles t ON t.lang = ${s(lang)} AND t.title = top.title ORDER BY views DESC`);
          rows = rows.map(r => {
            const change = r.prev ? (r.views / r.prev - 1) * 100 : null;
            return { ...r, spark: [...r.vs], change: change == null ? "New" : `${change >= 0 ? "+" : ""}${Math.round(change)}%`, up: change == null || change > 25 };
          });
          note.textContent = "Most-read pages over the last 7 days, with the change from the week before. Sparklines show the last four weeks.";
        }
        if (mine !== load.n) return;
        list.replaceChildren(...rows.map((r, i) => pageRow({ rank: i + 1, lang, title: r.title, english: englishOf(lang, r),
          spark: r.spark, views: r.views, change: r.change, up: r.up })));
        list.classList.remove("enter"); void list.offsetWidth; list.classList.add("enter");
        if (!rows.length) list.replaceChildren(h("li", { class: "empty" }, "No pages for this window yet."));
      } catch (e) { failed(list, e); }
    }
    load.n = 0;
    load();
  },
};

// ================================================================== Spikes
export const spikes = {
  title: "Spikes",
  _box: null,
  render({ arg, main, onCleanup }) {
    main.append(intro("Sudden spikes",
      "Days when a page drew at least three times its usual readers. When the same article jumps in several languages at once, it usually means news that crossed borders."));
    const stripBox = h("div", { class: "heat" });
    const detail = h("div", { class: "section" });
    main.append(h("div", { class: "panel pad" },
      h("div", { class: "section-head", style: { marginBottom: "8px" } },
        h("div", {}, h("h2", {}, "The last 60 days"), h("p", {}, "Each square is one language on one day. Darker means bigger jumps. Pick a day to see what happened."))),
      stripBox), detail);
    this._box = { stripBox, detail, onCleanup };
    this.update(arg);
  },
  async update(arg) {
    const { stripBox, detail, onCleanup } = this._box;
    try {
      if (!this._cells) {
        await ready(stripBox);
        this._cells = await q(`SELECT strftime(date, '%Y-%m-%d') AS day, lang, count(*) AS n, sum(score) AS score FROM spikes GROUP BY ALL`);
        const last = this._cells.reduce((a, c) => (c.day > a ? c.day : a), "");
        this._days = [];
        for (let i = 59; i >= 0; i--) this._days.push(new Date(Date.parse(last) - i * 864e5).toISOString().slice(0, 10));
      }
      const sel = arg && this._days.includes(arg) ? arg : this._days.at(-1);
      this._stop?.();
      this._stop = heatStrip(stripBox, this._cells, this._days, { selected: sel, onPick: d => go("spikes/" + d) });
      onCleanup(() => { this._stop?.(); this._cells = null; });
      await this.day(sel, detail);
    } catch (e) { failed(stripBox, e); }
  },
  async day(d, box) {
    const [stories, rows] = await Promise.all([
      q(`SELECT en_title, langs, n_langs, views FROM stories WHERE date = DATE ${s(d)} ORDER BY n_langs DESC, score DESC LIMIT 12`),
      q(`SELECT lang, title, en_title, ratio, views, new FROM spikes WHERE date = DATE ${s(d)} ORDER BY score DESC`),
    ]);
    const left = h("div", { class: "panel", style: { padding: "8px" } },
      stories.length ? stories.map(st => h("div", { class: "story", tabindex: 0, role: "button", onclick: () => openPage("en", st.en_title),
        onkeydown: e => e.key === "Enter" && openPage("en", st.en_title) },
        h("b", {}, show(st.en_title)),
        h("div", { class: "langs" }, st.langs.split(",").map(chip), h("span", { class: "faint", style: { fontSize: "13px", marginLeft: "6px" } }, `${fmt(st.views)} views`))))
        : h("div", { class: "empty" }, "No article spiked in more than one language that day."));
    const right = h("div", {});
    for (const lang of LANG_ORDER) {
      const mine = rows.filter(r => r.lang === lang).slice(0, 6);
      if (!mine.length) continue;
      right.append(h("div", { class: "lang-block" },
        h("h3", {}, h("span", { class: "swatch", style: { background: color(lang) } }), langName(lang), lang !== "en" ? h("span", { class: "faint", style: { fontWeight: 400 } }, langName(lang, "native")) : ""),
        h("ol", { class: "rows panel", style: { padding: "4px" } }, mine.map((r, i) => {
          const li = pageRow({ rank: i + 1, lang, title: r.title, english: englishOf(lang, r), views: r.views, change: times(r.ratio), up: true });
          if (r.new) li.querySelector(".t b").append(" ", h("span", { class: "tag hot" }, "new this week"));
          return li;
        }))));
    }
    if (!rows.length) right.append(h("div", { class: "empty" }, "No spikes that day."));
    box.replaceChildren(
      h("div", { class: "section-head" }, h("div", {}, h("h2", {}, longDate(d)),
        h("p", {}, `${rows.length} spikes in ${new Set(rows.map(r => r.lang)).size} languages. ×6 means at least six times its median daily views over the week before.`))),
      h("div", { class: "two enter" },
        h("div", {}, h("h3", { style: { marginBottom: "10px" } }, "In more than one language"), left),
        h("div", {}, h("h3", { style: { marginBottom: "10px" } }, "Every spike that day"), right)));
  },
};

// ================================================================== Compare
const PALETTE = ["#1f4e8c", "#d7263d", "#0f7b6c", "#a87e00", "#6b4aa0"];
export const compare = {
  title: "Compare",
  render({ arg, main, onCleanup }) {
    main.append(intro("Compare any pages",
      "Up to five pages, in any of the eight languages, on one chart. Drag across the chart to zoom into a period; double-click to zoom out."));
    const input = h("input", { class: "field", type: "search", placeholder: "Search a page, in any language or in English", "aria-label": "Search pages", autocomplete: "off" });
    const sug = h("div", { class: "suggest", hidden: true, role: "listbox" });
    const picked = h("div", { class: "picked" });
    const chartBox = h("div", { class: "chart", id: "cmp-chart" });
    const legend = h("div", { class: "legend" });
    let log = false, chart = null;
    const logSeg = seg([{ value: false, label: "Linear" }, { value: true, label: "Log scale" }], log, v => { log = v; chart?.setLog?.(v); }, "Scale");
    const fill = h("button", { class: "btn quiet", type: "button" }, "Fill gaps from Wikimedia");
    const note = h("p", { class: "note" }, "From the daily top 1000 of each language. Gaps mean the page was outside the top 1000 that day; fill them with each page's full history from Wikimedia.");
    main.append(h("div", { class: "panel pad" },
      h("div", { class: "search" }, input, sug), picked,
      h("div", { class: "toolbar", style: { marginTop: "20px" } }, legend, h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap" } }, fill, logSeg)),
      chartBox, note));

    this._ctx = { picked, chartBox, legend, fill, note, onCleanup, setChart: c => { chart?.stop?.(); chart = c; }, getLog: () => log };
    onCleanup(() => chart?.stop?.());

    // search
    let timer, active = -1, results = [];
    input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(search, 160); });
    input.addEventListener("keydown", e => {
      const items = [...sug.querySelectorAll("button")];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items.forEach((b, i) => b.classList.toggle("active", i === active));
      } else if (e.key === "Enter" && items[Math.max(0, active)]) { e.preventDefault(); items[Math.max(0, active)].click(); }
      else if (e.key === "Escape") sug.hidden = true;
    });
    input.addEventListener("blur", () => setTimeout(() => (sug.hidden = true), 150));
    const search = async () => {
      const text = input.value.trim();
      if (text.length < 2) { sug.hidden = true; return; }
      await db.start(state.meta);
      const like = s("%" + text.replaceAll(" ", "_").replaceAll("%", "") + "%");
      results = await q(`SELECT d.lang, d.title, any_value(t.en_title) AS en_title, sum(d.views)::BIGINT AS views
        FROM daily d LEFT JOIN titles t ON t.lang = d.lang AND t.title = d.title
        WHERE d.date > (SELECT max(date) FROM daily) - INTERVAL 60 DAY AND (d.title ILIKE ${like} OR t.en_title ILIKE ${like})
        GROUP BY d.lang, d.title ORDER BY views DESC LIMIT 10`);
      active = -1;
      sug.replaceChildren(...results.map(r => h("button", { type: "button", role: "option", onmousedown: e => e.preventDefault(),
        onclick: () => { this.add(r.lang, r.title); input.value = ""; sug.hidden = true; } },
        chip(r.lang), h("span", { dir: "auto" }, show(r.title), r.lang !== "en" && r.en_title ? h("small", {}, "  " + show(r.en_title)) : ""),
        h("small", { class: "num" }, fmt(r.views)))));
      if (!results.length) sug.replaceChildren(h("div", { class: "empty", style: { padding: "12px" } }, "No page with that name in the last 60 days."));
      sug.hidden = false;
    };
    fill.addEventListener("click", () => this.fillGaps());
    addEventListener("pulse:daily-complete", this._onMore = () => this.draw(), { once: true });
    onCleanup(() => removeEventListener("pulse:daily-complete", this._onMore));
    this.update(arg);
  },
  keys: [],
  add(lang, title) {
    const k = key(lang, title);
    if (this.keys.includes(k)) return;
    go("compare/" + encodeURIComponent([...this.keys, k].slice(-5).join("|")));
  },
  async update(arg) {
    const { chartBox } = this._ctx;
    try {
      await ready(chartBox);
      this.keys = arg ? arg.split("|").filter(Boolean) : await this.defaults();
      this.full = {};
      await this.draw();
    } catch (e) { failed(chartBox, e); }
  },
  async defaults() {
    // the newest story read in the most languages: the same article, language by language
    const st = await q(`SELECT en_title, langs FROM stories ORDER BY date DESC, n_langs DESC, score DESC LIMIT 1`);
    if (st.length) {
      const langs = st[0].langs.split(",");
      const rows = await q(`SELECT lang, title FROM titles WHERE en_title = ${s(st[0].en_title)} AND lang IN (${langs.map(s).join(",")})`);
      const keys = [...(langs.includes("en") ? [key("en", st[0].en_title)] : []), ...rows.map(r => key(r.lang, r.title))];
      if (keys.length >= 2) return keys.slice(0, 5);
    }
    const top = await q(`SELECT title FROM daily WHERE lang='en' AND date > (SELECT max(date) FROM daily) - INTERVAL 7 DAY GROUP BY title ORDER BY sum(views) DESC LIMIT 3`);
    return top.map(r => key("en", r.title));
  },
  async draw() {
    const { picked, chartBox, legend, setChart, getLog } = this._ctx;
    const pages = this.keys.map(unkey);
    picked.replaceChildren(...pages.map((p, i) => h("span", { class: "pick" },
      h("span", { class: "swatch", style: { background: PALETTE[i] } }), chip(p.lang), h("span", { dir: "auto" }, show(p.title)),
      h("button", { type: "button", "aria-label": "Remove " + show(p.title),
        onclick: () => go("compare/" + encodeURIComponent(this.keys.filter(k => k !== key(p.lang, p.title)).join("|"))) }, "×"))));
    if (!pages.length) { chartBox.replaceChildren(h("div", { class: "empty" }, "Search for a page to start.")); legend.replaceChildren(); return; }
    const where = pages.map(p => `(lang=${s(p.lang)} AND title=${s(p.title)})`).join(" OR ");
    const rows = await q(`SELECT lang, title, date, views FROM daily WHERE ${where} ORDER BY date`);
    const range = await q(`SELECT min(date) AS a, max(date) AS b FROM daily`);
    const days = [];
    for (let t = +toDate(range[0].a); t <= +toDate(range[0].b); t += 864e5) days.push(t);
    const series = pages.map((p, i) => {
      const k = key(p.lang, p.title);
      const src = this.full?.[k] || new Map(rows.filter(r => r.lang === p.lang && r.title === p.title).map(r => [+toDate(r.date), r.views]));
      return { label: `${show(p.title)} (${p.lang})`, color: PALETTE[i], points: days.map(t => ({ date: t, value: src.get(t) ?? null })) };
    });
    legend.replaceChildren(...series.map(x => h("span", {}, h("i", { style: { background: x.color } }), x.label)));
    setChart(timeChart(chartBox, series, { log: getLog(), height: 400, emptyText: "None of these pages is in the daily top 1000 yet." }));
  },
  async fillGaps() {
    const { fill, note } = this._ctx;
    fill.disabled = true;
    fill.textContent = "Loading from Wikimedia";
    const range = await q(`SELECT strftime(min(date), '%Y%m%d') AS a, strftime(max(date), '%Y%m%d') AS b FROM daily`);
    let ok = 0;
    for (const k of this.keys) {
      const { lang, title } = unkey(k);
      try {
        const r = await fetch(`https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/${lang}.wikipedia/all-access/user/${encodeURIComponent(title)}/daily/${range[0].a}00/${range[0].b}00`);
        if (!r.ok) throw new Error(r.status);
        const items = (await r.json()).items || [];
        this.full[k] = new Map(items.map(i => [Date.UTC(+i.timestamp.slice(0, 4), +i.timestamp.slice(4, 6) - 1, +i.timestamp.slice(6, 8)), i.views]));
        ok++;
      } catch (e) { console.warn(k, e); }
    }
    fill.disabled = false;
    fill.textContent = "Fill gaps from Wikimedia";
    note.textContent = ok === this.keys.length ? "Full daily history from the Wikimedia pageviews API (people only, no bots)."
      : `Wikimedia answered for ${ok} of ${this.keys.length} pages. The rest still show the top-1000 data.`;
    await this.draw();
  },
};

// ================================================================== Forecast
export const forecast = {
  title: "Forecast",
  render({ arg, main, onCleanup }) {
    const m = state.meta.model;
    main.append(intro("Next week's readers",
      "A gradient-boosting model, trained on a year of daily views, predicts the next seven days for each language's most-read pages. Below, it is tested against simple rules on four weeks it never saw."));
    const list = h("div", { class: "fc-list panel" });
    const chartBox = h("div", { class: "chart", id: "fc-chart" });
    const title = h("div", { class: "section-head", style: { marginBottom: "8px" } });
    const legend = h("div", { class: "legend" });
    let lang = arg ? unkey(arg).lang : state.lang;
    main.append(h("div", { style: { marginBottom: "14px" } }, langSeg(lang, v => { lang = state.lang = v; this.list(v, null); })),
      h("div", { class: "fc" }, list, h("div", { class: "panel pad" }, title, chartBox, legend)));
    if (m) main.append(this.scoreBlock(m));
    this._ctx = { list, chartBox, title, legend, onCleanup };
    onCleanup(() => this._chart?.stop?.());
    this.update(arg);
  },
  async update(arg) {
    const { list } = this._ctx;
    try {
      await ready(list);
      const p = arg ? unkey(arg) : null;
      await this.list(p?.lang || state.lang, p?.title);
    } catch (e) { failed(list, e); }
  },
  async list(lang, title) {
    const { list } = this._ctx;
    const pages = await q(`SELECT f.title, any_value(t.en_title) AS en_title, sum(f.value) AS next7
      FROM forecast f LEFT JOIN titles t ON t.lang = f.lang AND t.title = f.title
      WHERE f.lang = ${s(lang)} AND f.kind = 'forecast' GROUP BY f.title ORDER BY next7 DESC`);
    if (!pages.length) { list.replaceChildren(h("div", { class: "empty" }, "No forecasts for this language yet.")); this._ctx.chartBox.replaceChildren(); return; }
    const pick = title && pages.some(p => p.title === title) ? title : pages[0].title;
    list.replaceChildren(...pages.map(p => h("button", { type: "button", "aria-pressed": String(p.title === pick),
      onclick: () => go("forecast/" + encodeURIComponent(key(lang, p.title))) },
      h("b", { dir: "auto" }, show(p.title)), h("small", {}, (englishOf(lang, p) ? englishOf(lang, p) + ", " : "") + `${fmt(p.next7)} expected this week`))));
    list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    await this.chart(lang, pick);
  },
  async chart(lang, title) {
    const { chartBox, title: head, legend } = this._ctx;
    const w = `lang=${s(lang)} AND title=${s(title)}`;
    const [actual, f] = await Promise.all([
      q(`SELECT date, views FROM series WHERE ${w} AND date > (SELECT max(date) FROM series) - INTERVAL 75 DAY ORDER BY date`),
      q(`SELECT date, kind, value, lo, hi FROM forecast WHERE ${w} ORDER BY date`),
    ]);
    const back = f.filter(r => r.kind === "backtest"), fut = f.filter(r => r.kind === "forecast");
    const lastActual = actual.at(-1);
    const total = fut.reduce((a, r) => a + r.value, 0);
    head.replaceChildren(h("div", {}, h("h2", { dir: "auto" }, show(title)),
      h("p", {}, `About ${fmt(total)} views expected over the next 7 days, ${fmt(fut[0]?.value)} of them tomorrow.`)),
      h("button", { class: "btn quiet", onclick: () => openPage(lang, title) }, "About this page"));
    const c = color(lang);
    const series = [
      { label: "Real views", color: "#142033", points: actual.map(r => ({ date: r.date, value: r.views })) },
      { label: "Predicted a day ahead", color: c, dashed: true, points: back.map(r => ({ date: r.date, value: r.value })) },
      { label: "Forecast", color: c, dots: true, points: (lastActual ? [{ date: lastActual.date, value: lastActual.views }] : []).concat(fut.map(r => ({ date: r.date, value: r.value }))),
        band: fut.map(r => ({ date: r.date, lo: r.lo, hi: r.hi, value: r.value })) },
    ];
    this._chart?.stop?.();
    this._chart = timeChart(chartBox, series, { today: lastActual?.date, height: 380 });
    legend.replaceChildren(
      h("span", {}, h("i", { style: { background: "#142033" } }), "Real views"),
      h("span", { style: { color: c } }, h("i", { class: "dash" }), h("span", { style: { color: "var(--ink)" } }, "What the model predicted the day before")),
      h("span", {}, h("i", { style: { background: c } }), "Next 7 days, shaded: 80% range"));
  },
  scoreBlock(m) {
    const rows = [["Our model", m.model], ["Same as yesterday", m.naive], ["Same day last week", m.seasonal_naive]];
    const best = Math.min(...rows.map(r => r[1]));
    const verdict = m.model === best
      ? `On ${m.test_days} days it had never seen, the model's predictions were off by ${m.model.toFixed(1)}% on average, against ${m.seasonal_naive.toFixed(1)}% for the best simple rule.`
      : `On ${m.test_days} days it had never seen, a simple rule did better than the model (${best.toFixed(1)}% against ${m.model.toFixed(1)}%). Attention to Wikipedia pages is hard to predict, and that result is shown as it is.`;
    const hz = Object.entries(m.by_horizon || {});
    const max = Math.max(...hz.flatMap(([, v]) => [v.model, v.naive]));
    return h("section", { class: "section" },
      h("div", { class: "section-head" }, h("div", {}, h("h2", {}, "How good is it?"), h("p", {}, verdict))),
      h("div", { class: "panel pad" },
        h("div", { class: "score", style: { marginTop: 0 } }, rows.map(([label, v]) =>
          h("div", { class: v === best ? "win" : "" }, h("b", { class: "num" }, v.toFixed(1) + "%"), h("span", {}, label)))),
        hz.length ? h("div", { style: { marginTop: "24px" } },
          h("h3", { style: { marginBottom: "10px" } }, "Error by how far ahead it looks"),
          h("div", { style: { display: "grid", gap: "6px" } }, hz.map(([k, v]) => h("div", { style: { display: "grid", gridTemplateColumns: "92px 1fr 120px", gap: "12px", alignItems: "center", fontSize: "13.5px" } },
            h("span", { class: "muted" }, k === "1" ? "1 day ahead" : `${k} days ahead`),
            h("span", { style: { display: "grid", gap: "3px" } },
              h("span", { style: { height: "8px", width: (v.model / max) * 100 + "%", background: "#142033", borderRadius: "4px" } }),
              h("span", { style: { height: "8px", width: (v.naive / max) * 100 + "%", background: "#c3cfcc", borderRadius: "4px" } })),
            h("span", { class: "num", style: { textAlign: "right" } }, h("b", { style: { fontWeight: 600 } }, v.model.toFixed(1) + "%"), h("span", { class: "faint" }, "  vs " + v.naive.toFixed(1) + "%"))))),
          h("div", { class: "legend" }, h("span", {}, h("i", { style: { background: "#142033", height: "6px" } }), "Model"), h("span", {}, h("i", { style: { background: "#c3cfcc", height: "6px" } }), "Same as yesterday"))) : "",
        h("p", { class: "note" }, `Error measure: symmetric mean absolute percentage error over ${m.pages} pages. Model trained on data up to ${m.trained_until}, then tested on the ${m.test_days} days after.`)));
  },
};

// ================================================================== Languages
export const languages = {
  title: "Languages",
  render({ main, onCleanup }) {
    main.append(intro("Eight languages, eight different weeks",
      "What each Wikipedia read most over the last seven days, and how much of it they shared. Titles in other languages are matched through Wikipedia's own links between languages."));
    const cols = h("div", { class: "cols" });
    const mBox = h("div", { class: "matrix", style: { overflowX: "auto" } });
    const shared = h("div", {});
    main.append(cols, h("section", { class: "section" },
      h("div", { class: "section-head" }, h("div", {}, h("h2", {}, "Shared attention"),
        h("p", {}, "How many of each pair's 100 most-read pages this week are the same article. Pick a square to see them."))),
      h("div", { class: "two" }, h("div", { class: "panel pad" }, mBox), shared)));
    this.load(cols, mBox, shared, onCleanup);
  },
  async load(cols, mBox, shared, onCleanup) {
    try {
      await ready(cols);
      const rows = await q(`
        WITH w AS (SELECT lang, title, sum(views)::BIGINT AS v FROM daily WHERE date > (SELECT max(date) FROM daily) - INTERVAL 7 DAY GROUP BY lang, title),
        r AS (SELECT *, row_number() OVER (PARTITION BY lang ORDER BY v DESC) AS rk FROM w)
        SELECT r.lang, r.title, r.v, r.rk, CASE WHEN r.lang = 'en' THEN r.title ELSE t.en_title END AS en_title
        FROM r LEFT JOIN titles t ON t.lang = r.lang AND t.title = r.title WHERE r.rk <= 100 ORDER BY r.lang, r.rk`);
      cols.replaceChildren(...LANG_ORDER.map(l => h("div", { class: "panel col-lang enter", style: { color: color(l) } },
        h("header", {}, h("b", {}, langName(l, "native")), h("span", { class: "faint", style: { fontSize: "13px" } }, langName(l))),
        h("ol", { style: { color: "var(--ink)" } }, rows.filter(r => r.lang === l && r.rk <= 10).map(r =>
          h("li", { onclick: () => openPage(l, r.title), tabindex: 0, onkeydown: e => e.key === "Enter" && openPage(l, r.title) },
            h("span", {}, h("span", { dir: "auto" }, show(r.title)), englishOf(l, r) ? h("small", {}, englishOf(l, r)) : "", h("small", { class: "num" }, fmt(r.v) + " views"))))))));
      const sets = Object.fromEntries(LANG_ORDER.map(l => [l, new Map(rows.filter(r => r.lang === l && r.en_title).map(r => [r.en_title, r]))]));
      const value = (a, b) => [...sets[a].keys()].filter(k => sets[b].has(k)).length;
      const pick = (a, b) => {
        const both = [...sets[a].keys()].filter(k => sets[b].has(k));
        shared.replaceChildren(h("div", { class: "panel", style: { padding: "8px" } },
          h("div", { style: { padding: "12px 16px 6px" } }, h("h3", {}, `${langName(a)} and ${langName(b)}`),
            h("p", { class: "note", style: { marginTop: "2px" } }, `${both.length} pages in both top 100s, by combined rank.`)),
          h("ol", { class: "rows" }, both.sort((x, y) => sets[a].get(x).rk + sets[b].get(x).rk - sets[a].get(y).rk - sets[b].get(y).rk).slice(0, 12)
            .map((k, i) => pageRow({ rank: i + 1, lang: "en", title: k, english: [a, b].filter(l => l !== "en").map(l => show(sets[l].get(k).title)).join("  /  ") || null,
              views: sets[a].get(k).v + sets[b].get(k).v, change: `#${sets[a].get(k).rk} / #${sets[b].get(k).rk}` })))));
      };
      onCleanup(matrix(mBox, LANG_ORDER, value, { onPick: pick }));
      let best = ["en", "es"], bv = -1;
      for (const a of LANG_ORDER) for (const b of LANG_ORDER) if (a < b && value(a, b) > bv) { bv = value(a, b); best = [a, b]; }
      pick(...best);
    } catch (e) { failed(cols, e); }
  },
};

// ================================================================== SQL
const EXAMPLES = [
  ["Yesterday's number one in each language",
    "SELECT lang, title, views\nFROM daily\nWHERE date = (SELECT max(date) FROM daily) AND rank = 1\nORDER BY views DESC;"],
  ["English Wikipedia's daily readers (top 1000)",
    "SELECT date, sum(views)::BIGINT AS views\nFROM daily\nWHERE lang = 'en'\nGROUP BY date\nORDER BY date;"],
  ["Which weekday Arabic readers read most",
    "SELECT dayofweek(date) AS day_number, dayname(date) AS weekday, round(avg(total)) AS average_views\nFROM (SELECT date, sum(views)::BIGINT AS total FROM daily WHERE lang = 'ar' GROUP BY date)\nGROUP BY day_number, weekday\nORDER BY day_number;"],
  ["Stories that spread to the most languages",
    "SELECT date, en_title, n_langs, langs, views\nFROM stories\nORDER BY n_langs DESC, views DESC\nLIMIT 20;"],
  ["Longest-running number ones",
    "SELECT lang, title, count(*) AS days_at_number_one\nFROM daily\nWHERE rank = 1\nGROUP BY lang, title\nORDER BY days_at_number_one DESC\nLIMIT 15;"],
  ["Where the model missed most",
    "SELECT f.lang, f.title, f.date, f.value AS predicted, s.views AS actual,\n       round(100 * abs(f.value - s.views) / s.views) AS percent_off\nFROM forecast f JOIN series s USING (lang, title, date)\nWHERE f.kind = 'backtest' AND s.views > 1000\nORDER BY percent_off DESC\nLIMIT 20;"],
];

export const sql = {
  title: "SQL",
  render({ main, onCleanup }) {
    main.append(intro("Ask the data yourself",
      "Every chart on this site is a SQL query. This one is yours: it runs on DuckDB inside your browser, over the same tables, with nothing sent to a server."));
    const ed = h("textarea", { class: "editor", spellcheck: "false", "aria-label": "SQL query" });
    ed.value = sessionStorage.getItem("pulse-sql") || EXAMPLES[0][1];
    const run = h("button", { class: "btn", type: "button" }, "Run query");
    const out = h("div", { class: "result" });
    const schema = h("div", { class: "schema panel pad" }, h("h3", {}, "Tables"));
    const examples = h("div", { class: "examples" }, EXAMPLES.map(([label, text]) =>
      h("button", { type: "button", onclick: () => { ed.value = text; go_(); } }, label)));
    main.append(h("div", { class: "sql" },
      h("div", {}, ed, h("div", { class: "toolbar", style: { marginTop: "12px", marginBottom: 0 } },
        h("span", { class: "faint", style: { fontSize: "13px" } }, "Ctrl + Enter runs the query"), run), examples, out),
      schema));
    const go_ = async () => {
      sessionStorage.setItem("pulse-sql", ed.value);
      run.disabled = true;
      out.replaceChildren(waiting("Running"));
      try {
        await db.start(state.meta);
        const t0 = performance.now();
        const rows = await q(ed.value);
        const ms = performance.now() - t0;
        out.replaceChildren(this.table(rows, ms));
        this.autoChart(rows, out, onCleanup);
      } catch (e) {
        out.replaceChildren(h("div", { class: "error" }, String(e.message || e).replace(/^Error:\s*/, "")));
      }
      run.disabled = false;
    };
    run.addEventListener("click", go_);
    ed.addEventListener("keydown", e => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); go_(); }
      if (e.key === "Tab") { e.preventDefault(); ed.setRangeText("  ", ed.selectionStart, ed.selectionEnd, "end"); }
    });
    this.schema(schema);
    go_();
  },
  table(rows, ms) {
    const cols = rows.columns || [];
    const shown = rows.slice(0, 500);
    const cell = v => {
      if (v == null) return h("td", { class: "faint" }, "null");
      if (typeof v === "number") return h("td", { class: "n" }, Number.isInteger(v) ? full(v) : v.toFixed(2));
      if (v instanceof Date) return h("td", {}, isoDay(v));
      if (typeof v === "object" && v.toArray) return h("td", {}, JSON.stringify([...v.toArray()]).slice(0, 80));
      return h("td", { dir: "auto" }, String(v));
    };
    return h("div", {},
      h("div", { class: "result-meta" }, h("span", {}, `${full(rows.length)} row${rows.length === 1 ? "" : "s"}${rows.length > 500 ? ", first 500 shown" : ""}`),
        h("span", {}, `${ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s"}`)),
      h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, cols.map(c => h("th", {}, c)))),
        h("tbody", {}, shown.map(r => h("tr", {}, cols.map(c => cell(this.niceValue(r[c], rows.types[cols.indexOf(c)])))))))));
  },
  niceValue(v, type) {
    if (v != null && /Date|Timestamp/i.test(type)) return toDate(v);
    return v;
  },
  autoChart(rows, out, onCleanup) {
    const cols = rows.columns, types = rows.types;
    if (rows.length < 3 || cols.length < 2) return;
    const numCol = cols.findIndex((c, i) => i > 0 && rows.every(r => r[c] == null || typeof r[c] === "number"));
    if (numCol < 0) return;
    const box = h("div", { class: "chart panel pad", id: "sql-chart", style: { marginTop: "16px" } });
    if (/Date|Timestamp/i.test(types[0])) {
      out.append(box);
      const c = timeChart(box, [{ label: cols[numCol], color: "#1f4e8c", points: rows.map(r => ({ date: toDate(r[cols[0]]), value: r[cols[numCol]] })) }], { height: 300 });
      onCleanup(() => c.stop?.());
    } else if (rows.length <= 30) {
      const max = Math.max(...rows.map(r => r[cols[numCol]] || 0));
      const labelCol = cols.find((c, i) => i !== numCol && typeof rows[0][c] === "string") || cols[0];
      const label = r => (cols.includes("title") && cols.includes("lang") ? `${show(r.title)} (${r.lang})` : show(r[labelCol]));
      box.append(h("div", { style: { display: "grid", gap: "6px" } }, rows.map(r => h("div", { style: { display: "grid", gridTemplateColumns: "minmax(120px, 34%) 1fr 70px", gap: "12px", alignItems: "center", fontSize: "13.5px" } },
        h("span", { dir: "auto", style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, label(r)),
        h("span", { style: { height: "12px", borderRadius: "4px", background: "#1f4e8c", width: Math.max(1, ((r[cols[numCol]] || 0) / max) * 100) + "%" } }),
        h("span", { class: "num", style: { textAlign: "right" } }, fmt(r[cols[numCol]]))))));
      out.append(box);
    }
  },
  async schema(box) {
    try {
      await db.start(state.meta);
      for (const [t, about] of Object.entries(db.TABLES)) {
        const [cols, n] = await Promise.all([q(`DESCRIBE ${t}`), q(`SELECT count(*) AS n FROM ${t}`)]).catch(() => [[], [{ n: 0 }]]);
        box.append(h("details", {}, h("summary", {}, h("code", {}, t), h("span", { class: "faint", style: { fontWeight: 400 } }, `  ${full(n[0].n)} rows`), h("small", {}, about)),
          h("ul", {}, cols.map(c => h("li", {}, h("code", {}, c.column_name), h("span", { class: "faint" }, c.column_type.toLowerCase()))))));
      }
    } catch (e) { failed(box, e); }
  },
};

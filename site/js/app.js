import * as db from "./db.js";
import { ago, chip, color, day, fmt, h, isoDay, key, langName, show, state, wikiUrl } from "./util.js";
import { timeChart } from "./charts.js";
import * as views from "./views.js";

const ROUTES = ["now", "spikes", "compare", "forecast", "languages", "sql"];
const main = document.getElementById("view");
const nav = document.getElementById("nav");
const status = document.getElementById("status");
let current = null, cleanup = [];

// ------------------------------------------------------------------ start
async function boot() {
  try {
    const [meta, pulse] = await Promise.all([
      fetch("data/meta.json", { cache: "no-cache" }).then(r => r.json()),
      fetch("data/pulse.json", { cache: "no-cache" }).then(r => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    state.meta = meta;
    state.pulse = pulse;
  } catch {
    main.replaceChildren(h("div", { class: "empty" }, h("h1", {}, "The data is not here yet"),
      h("p", { class: "lede" }, "The pipeline has not published its first run. It runs every hour; check back soon.")));
    setStatus("No data yet", true);
    return;
  }
  setStatus("Loading the database", true);
  db.start(state.meta).then(() => setStatus(`Updated ${ago(state.meta.updated)}`, false))
    .catch(e => { console.error(e); setStatus("Database failed to load", true); });
  setInterval(() => !status.classList.contains("loading") && setStatus(`Updated ${ago(state.meta.updated)}`, false), 60000);
  addEventListener("hashchange", route);
  addEventListener("resize", moveMark);
  route();
}

function setStatus(text, loading) {
  status.classList.toggle("loading", loading);
  status.querySelector(".txt").textContent = text;
  status.title = state.meta ? `Data up to ${state.meta.latest_hour?.slice(0, 16)} UTC` : "";
}

// ------------------------------------------------------------------ routing
export function go(path) { location.hash = "#/" + path; }

function parse() {
  const [name, ...rest] = location.hash.replace(/^#\/?/, "").split("/");
  return { name: ROUTES.includes(name) ? name : "now", arg: rest.length ? decodeURIComponent(rest.join("/")) : null };
}

async function route() {
  const { name, arg } = parse();
  if (current && current.name === name && views[name].update) {   // same view, new argument: no page change
    current.arg = arg;
    views[name].update(arg);
    return;
  }
  const dir = current && ROUTES.indexOf(name) < ROUTES.indexOf(current.name) ? "back" : "forward";
  document.documentElement.dataset.dir = dir;
  const render = () => {
    cleanup.forEach(f => f && f());
    cleanup = [];
    main.replaceChildren();
    const ctx = { arg, main, onCleanup: f => cleanup.push(f) };
    views[name].render(ctx);
    current = { name, arg };
    markNav(name);
    document.title = `${views[name].title} | Pulse`;
  };
  closeDrawer(true);
  if (document.startViewTransition && current) {
    const t = document.startViewTransition(render);
    t.finished.then(() => main.focus({ preventScroll: true }));
  } else render();
  scrollTo({ top: 0, behavior: current ? "smooth" : "auto" });
}

function markNav(name) {
  document.querySelectorAll("#nav a, .rail a[href^='#/']").forEach(a =>
    a.getAttribute("href") === "#/" + name && !a.classList.contains("logo") ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  moveMark();
}
function moveMark() {          // the black pill slides behind the active tab
  const a = nav.querySelector('[aria-current="page"]');
  const mark = nav.querySelector(".nav-mark");
  if (!a || !mark) return;
  mark.style.width = a.offsetWidth + "px";
  mark.style.transform = `translateX(${a.offsetLeft}px)`;
}

// ------------------------------------------------------------------ light and dark
// The new theme grows as a circle from the button, like a reveal.
document.getElementById("theme").addEventListener("click", e => {
  const root = document.documentElement;
  const next = root.dataset.theme === "dark" ? "light" : "dark";
  const apply = () => {
    root.dataset.theme = next;
    try { localStorage.setItem("pulse-theme", next); } catch {}
    document.querySelector('meta[name="theme-color"]').content = next === "dark" ? "#0c0d10" : "#f3f4f6";
  };
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) { apply(); return; }
  const r = e.currentTarget.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  root.dataset.vt = "theme";
  const t = document.startViewTransition(apply);
  t.ready.then(() => root.animate(
    { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${end}px at ${x}px ${y}px)`] },
    { duration: 750, easing: "cubic-bezier(.2,.7,.1,1)", pseudoElement: "::view-transition-new(root)" }));
  t.finished.finally(() => delete root.dataset.vt);
});

// ------------------------------------------------------------------ article drawer
const drawer = document.getElementById("drawer");
const scrim = document.getElementById("scrim");
let lastFocus = null, drawerStop = null;

export async function openPage(lang, title) {
  lastFocus = document.activeElement;
  document.getElementById("drawer-lang").replaceChildren(chip(lang), " ", langName(lang));
  document.getElementById("drawer-title").textContent = show(title);
  document.getElementById("drawer-title").dir = "auto";
  const body = document.getElementById("drawer-body");
  const chartBox = h("div", { class: "chart", id: "drawer-chart" });
  const summary = h("div", {}, h("div", { class: "skeleton", style: { height: "70px" } }));
  const facts = h("div", { class: "facts" });
  const actions = h("div", { class: "actions" },
    h("a", { class: "btn", href: wikiUrl(lang, title), target: "_blank", rel: "noopener" }, "Read on Wikipedia"),
    h("button", { class: "btn quiet", onclick: () => go("compare/" + encodeURIComponent(key(lang, title))) }, "Compare"));
  body.replaceChildren(summary, facts, h("h3", { style: { margin: "4px 0 8px" } }, "Daily views, last 90 days"), chartBox,
    h("p", { class: "note" }, "Gaps mean the page was outside the top 1000 that day."), actions);
  scrim.hidden = false;
  requestAnimationFrame(() => { scrim.classList.add("open"); drawer.classList.add("open"); });
  drawer.setAttribute("aria-hidden", "false");
  document.getElementById("drawer-close").focus();

  fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`)
    .then(r => (r.ok ? r.json() : null))
    .then(s => summary.replaceChildren(
      s?.description ? h("p", { class: "desc", dir: "auto" }, s.description) : "",
      s?.extract ? h("p", { class: "extract", dir: "auto" }, s.extract) : h("p", { class: "extract faint" }, "No summary available.")))
    .catch(() => summary.replaceChildren(h("p", { class: "extract faint" }, "Wikipedia's summary could not be loaded.")));

  try {
    await db.start(state.meta);
    const t = db.sqlString(title), l = db.sqlString(lang);
    const rows = await db.query(`SELECT date, views, rank FROM daily WHERE lang=${l} AND title=${t}
      AND date > (SELECT max(date) FROM daily) - INTERVAL 90 DAY ORDER BY date`);
    const hr = await db.query(`SELECT sum(views) v FROM hourly WHERE lang=${l} AND title=${t}
      AND hour > (SELECT max(hour) FROM hourly) - INTERVAL 24 HOUR`);
    const best = rows.reduce((a, r) => (!a || r.rank < a.rank ? r : a), null);
    facts.replaceChildren(
      h("div", {}, h("b", { class: "num" }, fmt(hr[0]?.v)), h("span", {}, "views, last 24 hours")),
      h("div", {}, h("b", { class: "num" }, best ? "#" + best.rank : "–"), h("span", {}, best ? `best rank, ${day(best.date)}` : "best rank")),
      h("div", {}, h("b", { class: "num" }, rows.length), h("span", {}, "days in the top 1000")));
    const days = [];
    const last = rows.length ? new Date(rows.at(-1).date) : null;
    if (last) for (let i = 89; i >= 0; i--) days.push(new Date(+last - i * 864e5));
    const byDay = new Map(rows.map(r => [isoDay(r.date), r.views]));
    drawerStop?.stop?.();
    drawerStop = timeChart(chartBox, [{ label: show(title), color: color(lang), points: days.map(d => ({ date: d, value: byDay.get(isoDay(d)) ?? null })) }],
      { height: 220, emptyText: "Not in the daily top 1000 in the last 90 days." });
  } catch (e) { console.error(e); }
}

function closeDrawer(silent) {
  if (!drawer.classList.contains("open")) return;
  drawer.classList.remove("open");
  scrim.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  setTimeout(() => (scrim.hidden = true), 300);
  if (!silent) lastFocus?.focus?.();
}
scrim.addEventListener("click", () => closeDrawer());
document.getElementById("drawer-close").addEventListener("click", () => closeDrawer());
addEventListener("keydown", e => { if (e.key === "Escape") closeDrawer(); });

boot();

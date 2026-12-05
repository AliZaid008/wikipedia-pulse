import * as db from "./db.js";
import { LANG_ORDER, ago, chip, color, countUp, day, fmt, full, h, isoDay, key, langName, show, state, wikiUrl } from "./util.js";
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
  playIntro();
}

// ------------------------------------------------------------------ opening sequence
// Once per visit. A quiet dark screen with one "Enter" button (browsers only allow sound after
// a click). Then "Ali Hamandi presents" and "PULSE" are typed letter by letter with keyboard
// sounds, the last two days of reading draw themselves as one orange line, the hour's views
// count up, and the screen closes into the orange card where that number lives.

// Keyboard sounds, made in the browser (no audio files): a short burst of filtered noise for
// the click and a soft low thump for the key bottoming out, slightly different every time.
const keys = {
  ctx: null,
  start() {
    try { this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)(); this.ctx.resume(); } catch { this.ctx = null; }
  },
  press(heavy = false) {
    const ac = this.ctx;
    if (!ac) return;
    const t = ac.currentTime, len = heavy ? .09 : .05;
    const buf = ac.createBuffer(1, Math.ceil(ac.sampleRate * len), ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, heavy ? 3 : 5);
    const noise = ac.createBufferSource(); noise.buffer = buf;
    const band = ac.createBiquadFilter(); band.type = "bandpass";
    band.frequency.value = (heavy ? 1500 : 2600) + Math.random() * 900; band.Q.value = .9;
    const gain = ac.createGain(); gain.gain.value = (heavy ? .5 : .32) * (.8 + Math.random() * .4);
    noise.connect(band).connect(gain).connect(ac.destination);
    noise.start(t);
    const thump = ac.createOscillator(), tg = ac.createGain();
    thump.frequency.setValueAtTime(heavy ? 120 : 170 + Math.random() * 40, t);
    thump.frequency.exponentialRampToValueAtTime(60, t + .06);
    tg.gain.setValueAtTime(heavy ? .22 : .1, t); tg.gain.exponentialRampToValueAtTime(.0001, t + .08);
    thump.connect(tg).connect(ac.destination);
    thump.start(t); thump.stop(t + .09);
  },
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

function playIntro() {
  if (!state.pulse || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  try { if (sessionStorage.getItem("pulse-intro")) return; sessionStorage.setItem("pulse-intro", "1"); } catch { return; }
  const d3 = window.d3, p = state.pulse;
  const langs = Object.keys(p.lines);
  const totals = p.hours.map((_, j) => langs.reduce((a, l) => a + (p.lines[l][j] || 0), 0));
  const x = d3.scaleLinear().domain([0, totals.length - 1]).range([0, 1000]);
  const y = d3.scaleLinear().domain(d3.extent(totals)).range([92, 8]);
  const pathD = d3.line().x((v, i) => x(i)).y(y).curve(d3.curveMonotoneX)(totals);

  const presents = h("div", { class: "presents" }), word = h("div", { class: "word", "aria-label": "Pulse" }), caret = h("span", { class: "caret" });
  const tagline = h("div", { class: "tagline" }, "what the world reads, ", h("i", {}, "hour by hour"));
  const n = h("div", { class: "n" }, "0"), names = h("div", { class: "langs" });
  const enter = h("button", { class: "enter", type: "button" }, h("span", { class: "ring" }), "Enter");
  // faint real page titles from every language drift behind everything
  const words = LANG_ORDER.flatMap(l => (p.risers[l] || []).map(r => show(r.title))).slice(0, 30);
  const drift = h("div", { class: "drift", "aria-hidden": "true" }, words.map((w, i) => {
    const size = 14 + ((i * 7) % 5) * 7, dur = 38 + (i % 6) * 9;
    return h("span", { style: { left: ((i * 37) % 100) - 10 + "%", top: ((i * 53) % 96) + "%", fontSize: size + "px",
      opacity: (.03 + ((i * 3) % 5) * .011).toFixed(3), animationDuration: dur + "s", animationDelay: -(i * 3.1) + "s",
      "--dx": (i % 2 ? 1 : -1) * (60 + (i % 4) * 30) + "px", "--dy": (i % 3 - 1) * 40 + "px" } }, w);
  }));
  const film = h("div", { class: "intro-film gate", role: "dialog", "aria-label": "Introduction" },
    h("div", { class: "glow" }), drift, h("div", { class: "grain" }), h("div", { class: "vignette" }),
    h("div", { class: "bars-top" }), h("div", { class: "bars-bottom" }),
    h("div", { html: `<svg class="trace" viewBox="0 0 1000 100" preserveAspectRatio="none"><path d="${pathD}"/></svg>` }),
    h("div", { class: "title-card" }, h("div", { class: "line1" }, presents, caret), word, tagline),
    h("div", { class: "center" }, n, h("div", { class: "what" }, "pages read in the last hour, across eight Wikipedias"), names),
    h("div", { class: "gate-ui" }, h("div", { class: "gate-name" }, "Ali Hamandi"),
      h("div", { class: "gate-sub" }, "A live data project"), enter, h("div", { class: "gate-hint" }, "Sound on for the full experience")),
    h("button", { class: "skip", type: "button" }, "Skip intro"));
  document.body.append(film);
  document.documentElement.style.overflow = "hidden";
  document.documentElement.classList.add("intro-behind");
  requestAnimationFrame(() => film.classList.add("ready"));
  enter.focus({ preventScroll: true });

  const path = film.querySelector("path");
  const len = path.getTotalLength();
  path.style.strokeDasharray = `${len}`;
  path.style.strokeDashoffset = `${len}`;
  let done = false, timer = null;

  // type text into el, one letter at a time, with a key sound for each
  async function type(el, text, base, big = false) {
    for (const ch of text) {
      if (done) return;
      if (big) {
        const letter = h("span", { class: "letter" }, ch);
        el.append(letter);
        requestAnimationFrame(() => letter.classList.add("in"));
      } else el.append(ch);
      if (ch !== " ") keys.press(big); else keys.press(true);
      await sleep(base * (0.65 + Math.random() * 0.7) + (ch === " " ? 60 : 0));
    }
  }

  async function run() {
    keys.start();
    film.classList.remove("gate");
    film.classList.add("playing");
    await sleep(700);                                   // letterbox settles
    film.classList.add("t1");
    const me = h("span", { class: "me" });
    presents.append(me);
    await type(me, "Ali Hamandi", 80);
    await type(presents, " presents", 70);
    await sleep(520);
    caret.classList.add("down");
    film.classList.add("t2");
    await type(word, "PULSE", 190, true);
    await sleep(380);
    film.classList.add("t3");
    await sleep(1500);
    if (done) return;
    film.querySelector(".title-card").classList.add("away");
    path.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 2000, easing: "cubic-bezier(.45,0,.2,1)", fill: "forwards" });
    await sleep(400);
    if (done) return;
    film.classList.add("show-n");
    countUp(n, totals.at(-1), full, 1600);
    await sleep(900);
    film.classList.add("show-langs");
    const list = LANG_ORDER.map(l => langName(l, "native"));
    let i = 0;
    timer = setInterval(() => { names.textContent = list[i++ % list.length]; }, 150);
    await sleep(1500);
    finish();
  }

  function finish() {
    if (done) return;
    done = true;
    clearInterval(timer);
    const root = document.documentElement;
    n.textContent = full(totals.at(-1));
    film.querySelector(".title-card")?.classList.add("away");
    const hero = document.querySelector("main .hero");
    const target = hero?.querySelector(".big .num");
    // the dashboard is drawn at 98.5% while the intro plays; work out where things will be at 100%
    const sr = document.querySelector(".shell").getBoundingClientRect();
    const cx = sr.left + sr.width / 2, cy = sr.top + sr.height / 2, S = 0.985;
    const settle = b => b && { left: cx + (b.left - cx) / S, top: cy + (b.top - cy) / S, right: cx + (b.right - cx) / S, bottom: cy + (b.bottom - cy) / S,
      get height() { return this.bottom - this.top; } };
    const r = settle(hero?.getBoundingClientRect());
    const visible = r && r.bottom > 0 && r.top < innerHeight;
    if (target) target.textContent = full(totals.at(-1));     // the card already shows the final number
    film.classList.add("open", "leaving");
    root.classList.remove("intro-behind");                      // dashboard comes into focus
    if (visible && film.classList.contains("show-n")) {
      // FLIP: move the big number from the centre of the screen onto the card's number
      const from = n.getBoundingClientRect(), to = settle(target.getBoundingClientRect());
      const k = to.height / from.height;
      n.animate([{ transform: "none" }, { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${k})` }],
        { duration: 1050, easing: "cubic-bezier(.65,0,.25,1)", fill: "forwards" });
    } else {
      n.style.transition = "opacity .4s"; n.style.opacity = "0";
    }
    requestAnimationFrame(() => {
      if (visible) {
        film.style.clipPath = `inset(${r.top}px ${innerWidth - r.right}px ${innerHeight - r.bottom}px ${r.left}px round 22px)`;
        film.style.backgroundColor = "#f2602b";
      }
      film.style.opacity = "0";
    });
    setTimeout(() => { film.remove(); root.style.overflow = ""; }, 1500);
  }

  film.style.clipPath = "inset(0px 0px 0px 0px round 0px)";
  enter.addEventListener("click", e => { e.stopPropagation(); run(); }, { once: true });
  film.querySelector(".skip").addEventListener("click", e => { e.stopPropagation(); finish(); });
  addEventListener("keydown", function onKey(e) {
    if (done) return removeEventListener("keydown", onKey);
    if (e.key === "Escape") { finish(); removeEventListener("keydown", onKey); }
  });
}

// ------------------------------------------------------------------ cards rise into view
let revealer = null;
function revealOnScroll() {
  revealer?.disconnect();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  revealer = new IntersectionObserver(entries => entries.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add("in"); revealer.unobserve(e.target); }
  }), { rootMargin: "0px 0px -8% 0px" });
  main.querySelectorAll(":scope > .card, :scope > .panel, :scope > section, :scope > .grid, :scope > .cols > *, :scope > .two").forEach(el => {
    if (el.getBoundingClientRect().top > innerHeight * .92) { el.classList.add("reveal"); revealer.observe(el); }
  });
}

// ------------------------------------------------------------------ light that follows the cursor on orange cards
addEventListener("pointermove", e => {
  const card = e.target.closest?.(".hero");
  if (!card) return;
  const r = card.getBoundingClientRect();
  card.style.setProperty("--mx", e.clientX - r.left + "px");
  card.style.setProperty("--my", e.clientY - r.top + "px");
}, { passive: true });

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
    requestAnimationFrame(revealOnScroll);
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

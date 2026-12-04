// Small shared helpers: formatting, colours, titles, DOM.
export const LANG_ORDER = ["en", "ar", "es", "fr", "de", "ru", "ja", "pt"];
export const color = lang => `var(--${lang})`;   // CSS variables, so charts follow light and dark themes

export const state = { meta: null, pulse: null, lang: "en" };

export const langName = (lang, which = "en") => state.meta?.langs?.[lang]?.[which] ?? lang;
export const show = title => String(title ?? "").replaceAll("_", " ");

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en");
export const fmt = n => (n == null || Number.isNaN(n) ? "–" : n >= 10000 ? compact.format(n) : whole.format(Math.round(n)));
export const full = n => (n == null ? "–" : whole.format(Math.round(n)));
export const times = r => (r == null ? "–" : r >= 10 ? `×${Math.round(r)}` : `×${r.toFixed(1)}`);
export const pct = (a, b) => (b ? (a / b - 1) * 100 : null);

export const toDate = v => (v instanceof Date ? v : new Date(typeof v === "number" ? v : String(v).replace(" ", "T") + (String(v).length <= 19 && !String(v).endsWith("Z") ? "Z" : "")));
const dayFmt = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });
const longDay = new Intl.DateTimeFormat("en", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const hourFmt = new Intl.DateTimeFormat("en", { hour: "numeric", weekday: "short" });
export const day = d => dayFmt.format(toDate(d));
export const longDate = d => longDay.format(toDate(d));
export const hour = d => hourFmt.format(toDate(d));
export const isoDay = d => toDate(d).toISOString().slice(0, 10);

export function ago(iso) {
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  if (min < 2) return "just now";
  if (min < 60) return `${min} minutes ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} hour${h > 1 ? "s" : ""} ago` : `${Math.round(h / 24)} days ago`;
}

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}

export const chip = lang => h("span", { class: "lang-chip", style: { background: color(lang) }, title: langName(lang) }, lang.toUpperCase());

export function seg(options, value, onChange, label) {
  const wrap = h("div", { class: "seg", role: "group", "aria-label": label });
  for (const o of options) {
    const b = h("button", { type: "button", "aria-pressed": String(o.value === value) },
      o.lang ? h("span", { class: "swatch", style: { background: color(o.lang) } }) : null, o.label);
    b.addEventListener("click", () => {
      wrap.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
      onChange(o.value);
    });
    wrap.append(b);
  }
  return wrap;
}

export const langSeg = (value, onChange) =>
  seg(LANG_ORDER.map(l => ({ value: l, label: langName(l, "native"), lang: l })), value, onChange, "Language");

export function waiting(text = "Loading the database") {
  return h("div", { class: "waiting", role: "status" },
    h("div", { class: "skeleton" }), h("div", { class: "skeleton" }), h("div", { class: "skeleton" }), h("p", {}, text));
}

// Big numbers count up once when they appear.
export function countUp(el, to, format = fmt, ms = 1100) {
  if (to == null || Number.isNaN(to)) { el.textContent = "–"; return; }
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { el.textContent = format(to); return; }
  const t0 = performance.now();
  const step = t => {
    const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    el.textContent = format(to * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function greeting() {
  const hr = new Date().getHours();
  return hr < 5 ? "Good evening" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
}

export const wikiUrl = (lang, title) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`;

// "en:Title" keys keep a page's language with it in URLs
export const key = (lang, title) => `${lang}:${title}`;
export const unkey = k => { const i = k.indexOf(":"); return { lang: k.slice(0, i), title: k.slice(i + 1) }; };

// Charts, drawn with D3. Every chart redraws on resize.
import { color, fmt, full, h, hour, langName, show, times, toDate, day, LANG_ORDER } from "./util.js";

const d3 = window.d3;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

function onResize(el, draw) {
  let w = 0;
  const ro = new ResizeObserver(() => {
    const nw = Math.round(el.clientWidth);
    if (nw && nw !== w) { w = nw; draw(nw); }
  });
  ro.observe(el);
  return () => ro.disconnect();
}

function tooltip(el) {
  let tip = el.querySelector(":scope > .tip");
  if (!tip) { tip = h("div", { class: "tip", role: "presentation" }); el.append(tip); }
  return {
    show(x, y, html) {
      tip.innerHTML = html;
      tip.classList.add("show");
      const w = tip.offsetWidth, W = el.clientWidth;
      tip.style.left = Math.max(0, Math.min(W - w, x + 14 + w > W ? x - w - 14 : x + 14)) + "px";
      tip.style.top = Math.max(0, y - 10) + "px";
    },
    hide() { tip.classList.remove("show"); },
  };
}

// ------------------------------------------------------------------ seismogram
// One trace per language: total views per hour over the last two days, each scaled to its
// own band so small and big Wikipedias are equally readable.
export function seismogram(el, pulse, { onPick, animate = true } = {}) {
  const langs = LANG_ORDER.filter(l => pulse.lines[l]);
  const hours = pulse.hours.map(toDate);
  let first = animate && !reduceMotion;
  return onResize(el, W => {
    el.innerHTML = "";
    const narrow = W < 760;
    const left = narrow ? 76 : 132, right = narrow ? 14 : Math.min(330, W * 0.28);
    const rowH = narrow ? 46 : 54, top = 8, bottom = 30;
    const H = top + rowH * langs.length + bottom;
    const x = d3.scaleTime().domain(d3.extent(hours)).range([left, W - right - 18]);
    const svg = d3.select(el).append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("height", H)
      .attr("role", "img").attr("aria-label", "Views per hour for each language over the last 48 hours");

    // chart-paper grid: every hour light, every 6 hours stronger with a label
    const g = svg.append("g");
    for (const t of d3.timeHour.range(hours[0], d3.timeHour.offset(hours.at(-1), 1))) {
      const major = t.getHours() % (narrow ? 12 : 6) === 0;
      g.append("line").attr("class", "gridline" + (major ? " major" : "")).attr("x1", x(t)).attr("x2", x(t))
        .attr("y1", top).attr("y2", H - bottom + 4);
      if (major) g.append("g").attr("class", "axis").append("text").attr("x", x(t)).attr("y", H - 8)
        .attr("text-anchor", "middle").text(t.getHours() === 0 ? d3.timeFormat("%a %-d")(t) : d3.timeFormat("%-I %p")(t));
    }

    langs.forEach((lang, i) => {
      const vals = pulse.lines[lang];
      const ext = d3.extent(vals.filter(v => v != null));
      const y0 = top + rowH * (i + 1) - 8, span = rowH * .78;
      const y = d3.scaleLinear().domain(ext[0] === ext[1] ? [0, ext[1] || 1] : ext).range([y0, y0 - span]);
      const pts = vals.map((v, j) => [hours[j], v]).filter(p => p[1] != null);
      const row = svg.append("g").attr("class", "chan");
      row.append("rect").attr("class", "row-hit").attr("x", 0).attr("y", y0 - rowH + 8).attr("width", W).attr("height", rowH);
      row.append("line").attr("class", "gridline").attr("x1", left).attr("x2", W - right - 18).attr("y1", y0).attr("y2", y0);
      row.append("path").attr("class", "trace-fill").style("fill", color(lang))
        .attr("d", d3.area().x(p => x(p[0])).y0(y0).y1(p => y(p[1])).curve(d3.curveMonotoneX)(pts));
      const path = row.append("path").attr("class", "trace").style("stroke", color(lang))
        .attr("d", d3.line().x(p => x(p[0])).y(p => y(p[1])).curve(d3.curveMonotoneX)(pts));
      const last = pts.at(-1);
      if (last) row.append("circle").attr("class", "live-dot").attr("cx", x(last[0])).attr("cy", y(last[1])).attr("r", 3.2).style("fill", color(lang))
        .style("animation-delay", `${i * .25}s`);
      row.append("text").attr("class", "chan-name").attr("x", 0).attr("y", y0 - (narrow || lang === "en" ? 12 : 20)).text(narrow ? lang.toUpperCase() : langName(lang, "native"));
      if (!narrow && lang !== "en") row.append("text").attr("class", "chan-sub").attr("x", 0).attr("y", y0 - 4).text(langName(lang));

      const r = (pulse.risers[lang] || [])[0];
      if (r && !narrow) {
        const a = row.append("g").attr("class", "riser").attr("tabindex", 0).attr("role", "button")
          .attr("aria-label", `${show(r.title)}, ${times(r.ratio)} this hour`)
          .on("click", () => onPick?.(lang, r.title))
          .on("keydown", e => { if (e.key === "Enter") onPick?.(lang, r.title); });
        const tx = W - right + 4, nx = tx + 52;
        a.append("text").attr("class", "ratio").attr("x", tx + 44).attr("y", y0 - 20).attr("text-anchor", "end")
          .text(r.ratio >= 1.15 ? times(r.ratio) : "steady")
          .style("fill", r.ratio >= 1.15 ? null : "var(--ink-3)").style("font-weight", r.ratio >= 1.15 ? null : 400);
        a.append("text").attr("x", nx).attr("y", y0 - 20).text(clip(show(r.title), right - 60));
        if (r.en && lang !== "en") a.append("text").attr("class", "chan-sub").attr("x", nx).attr("y", y0 - 4).text(clip(show(r.en), right - 60));
      }
      if (first) {
        const len = path.node().getTotalLength();
        path.attr("stroke-dasharray", `${len} ${len}`).attr("stroke-dashoffset", len)
          .transition().delay(120 + i * 90).duration(1700).ease(d3.easeCubicInOut).attr("stroke-dashoffset", 0)
          .on("end", () => path.attr("stroke-dasharray", null));
        row.selectAll(".trace-fill, circle").attr("opacity", 0).transition().delay(900 + i * 90).duration(700).attr("opacity", null);
      }
    });

    // "now" marker and hover readout
    if (narrow) {          // no room beside the lines: the fastest climbers go underneath
      const list = h("div", { class: "seismo-list" });
      for (const lang of langs) {
        const r = (pulse.risers[lang] || [])[0];
        if (!r) continue;
        const b = h("button", { type: "button", onclick: () => onPick?.(lang, r.title) },
          h("span", { class: "lang-chip", style: { background: color(lang) } }, lang.toUpperCase()),
          h("span", { class: "nm", dir: "auto" }, show(r.title)),
          h("span", { class: r.ratio >= 1.15 ? "rt" : "rt flat" }, r.ratio >= 1.15 ? times(r.ratio) : "steady"));
        list.append(b);
      }
      el.append(list);
    }
    svg.append("line").attr("class", "now-line").attr("x1", x(hours.at(-1))).attr("x2", x(hours.at(-1))).attr("y1", top).attr("y2", H - bottom + 4);
    const hover = svg.append("line").attr("class", "hover-line").attr("y1", top).attr("y2", H - bottom).style("opacity", 0);
    const tip = tooltip(el);
    svg.on("pointermove", e => {
      const [mx, my] = d3.pointer(e);
      if (mx < left || mx > W - right - 18) { hover.style("opacity", 0); tip.hide(); return; }
      const j = d3.bisectCenter(hours, x.invert(mx));
      hover.attr("x1", x(hours[j])).attr("x2", x(hours[j])).style("opacity", .5);
      tip.show(mx, my, `<div class="d">${hour(hours[j])}</div>` + langs.map(l =>
        `<div class="r"><span><i class="swatch" style="background:${color(l)}"></i>${langName(l)}</span><span class="num">${fmt(pulse.lines[l][j])} views</span></div>`).join(""));
    }).on("pointerleave", () => { hover.style("opacity", 0); tip.hide(); });
    first = false;
  });
}

function clip(text, px) {
  const max = Math.max(6, Math.floor(px / 7.4));
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

// ------------------------------------------------------------------ sparkline
export function sparkline(values, lang, w = 120, hgt = 30) {
  const v = values.map(x => (x == null || x === "" ? null : +x));
  const ok = v.filter(x => x != null);
  const svg = d3.create("svg").attr("class", "spark").attr("width", w).attr("height", hgt).attr("viewBox", `0 0 ${w} ${hgt}`).attr("aria-hidden", true);
  if (ok.length < 2) return svg.node();
  const x = d3.scaleLinear().domain([0, v.length - 1]).range([1, w - 3]);
  const y = d3.scaleLinear().domain([0, d3.max(ok)]).range([hgt - 2, 3]);
  const line = d3.line().defined(d => d != null).x((d, i) => x(i)).y(d => y(d)).curve(d3.curveMonotoneX);
  const area = d3.area().defined(d => d != null).x((d, i) => x(i)).y0(hgt - 2).y1(d => y(d)).curve(d3.curveMonotoneX);
  svg.append("path").attr("class", "area").style("fill", color(lang)).attr("d", area(v));
  svg.append("path").style("stroke", color(lang)).attr("d", line(v));
  const li = v.findLastIndex(d => d != null);
  svg.append("circle").attr("cx", x(li)).attr("cy", y(v[li])).attr("r", 2.4).style("fill", color(lang));
  return svg.node();
}

// ------------------------------------------------------------------ time chart
// series: [{label, color, points: [{date, value}], dashed, band: [{date, lo, hi}]}]
export function timeChart(el, series, { log = false, today = null, height = 380, emptyText = "No data" } = {}) {
  let domain = null;
  const all = series.flatMap(s => s.points.filter(p => p.value != null).map(p => toDate(p.date)));
  if (!all.length) { el.innerHTML = ""; el.append(h("div", { class: "empty" }, emptyText)); return () => {}; }
  const full_ = d3.extent(all.concat(series.flatMap(s => (s.band || []).map(p => toDate(p.date)))));
  let redraw;
  const stop = onResize(el, W => {
    redraw = () => draw(W);
    draw(W);
  });
  function draw(W) {
    el.querySelector("svg")?.remove();
    el.querySelector(".reset")?.remove();
    const m = { t: 12, r: 16, b: 30, l: 54 }, H = height;
    const x = d3.scaleUtc().domain(domain || full_).range([m.l, W - m.r]);
    const inView = p => { const d = toDate(p.date); return d >= x.domain()[0] && d <= x.domain()[1]; };
    const vals = series.flatMap(s => s.points.filter(p => p.value != null && inView(p)).map(p => p.value)
      .concat((s.band || []).filter(inView).map(p => p.hi)));
    const ymax = d3.max(vals) || 1, ymin = d3.min(vals.filter(v => v > 0)) || 1;
    const y = (log ? d3.scaleLog().domain([Math.max(1, ymin * .8), ymax * 1.15]) : d3.scaleLinear().domain([0, ymax * 1.08]))
      .range([H - m.b, m.t]).nice();
    const svg = d3.select(el).insert("svg", ":first-child").attr("viewBox", `0 0 ${W} ${H}`).attr("height", H);
    svg.append("defs").append("clipPath").attr("id", "clip-" + el.id).append("rect")
      .attr("x", m.l).attr("y", 0).attr("width", W - m.l - m.r).attr("height", H);
    const ticks = log ? y.ticks(5).filter(t => String(t)[0] === "1" || String(t)[0] === "3") : y.ticks(5);
    svg.append("g").selectAll("line").data(ticks).join("line").attr("class", "gl")
      .attr("x1", m.l).attr("x2", W - m.r).attr("y1", y).attr("y2", y);
    svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).ticks(Math.max(3, Math.floor(W / 110))).tickSizeOuter(0));
    svg.append("g").attr("class", "axis").attr("transform", `translate(${m.l},0)`)
      .call(d3.axisLeft(y).tickValues(ticks).tickFormat(fmt).tickSize(0).tickPadding(8)).call(g => g.select(".domain").remove());
    const plot = svg.append("g").attr("clip-path", `url(#clip-${el.id})`);
    if (today) {
      const tx = x(toDate(today));
      plot.append("line").attr("class", "today").attr("x1", tx).attr("x2", tx).attr("y1", m.t).attr("y2", H - m.b);
      svg.append("text").attr("class", "today-label").attr("x", tx + 6).attr("y", m.t + 10).text("Today");
    }
    for (const s of series) {
      if (s.band?.length) plot.append("path").attr("class", "band").style("fill", s.color)
        .attr("d", d3.area().x(p => x(toDate(p.date))).y0(p => y(Math.max(log ? 1 : 0, p.lo))).y1(p => y(Math.max(1, p.hi))).curve(d3.curveMonotoneX)(s.band));
      const line = d3.line().defined(p => p.value != null && (!log || p.value > 0)).x(p => x(toDate(p.date))).y(p => y(p.value)).curve(d3.curveMonotoneX);
      const path = plot.append("path").attr("class", "series" + (s.dashed ? " dashed" : "")).style("stroke", s.color).attr("d", line(s.points));
      if (s.dots) plot.append("g").selectAll("circle").data(s.points.filter(p => p.value != null)).join("circle")
        .attr("cx", p => x(toDate(p.date))).attr("cy", p => y(p.value)).attr("r", 2.2).style("fill", s.color);
      if (!reduceMotion && !s.dashed) {
        const len = path.node().getTotalLength();
        path.attr("stroke-dasharray", `${len} ${len}`).attr("stroke-dashoffset", len)
          .transition().duration(900).ease(d3.easeCubicOut).attr("stroke-dashoffset", 0).on("end", () => path.attr("stroke-dasharray", null));
      }
    }
    // drag to zoom, double-click to reset
    const brush = d3.brushX().extent([[m.l, m.t], [W - m.r, H - m.b]]).on("end", e => {
      if (!e.selection) return;
      const [a, b] = e.selection.map(x.invert);
      if (b - a > 2 * 864e5) { domain = [a, b]; draw(W); }
      else svg.select(".brush").call(brush.move, null);
    });
    const bg = svg.append("g").attr("class", "brush").call(brush);
    bg.select(".selection").attr("class", "selection");
    if (domain) {
      const r = h("button", { class: "btn quiet reset", style: { position: "absolute", right: "16px", top: "6px", padding: "5px 10px", fontSize: "13px" } }, "Show all dates");
      r.onclick = () => { domain = null; draw(W); };
      el.append(r);
    }
    svg.on("dblclick", () => { domain = null; draw(W); });
    // hover readout
    const dates = [...new Set(series.flatMap(s => s.points.concat(s.band || []).map(p => +toDate(p.date))))].sort((a, b) => a - b);
    const hl = svg.append("line").attr("class", "today").attr("y1", m.t).attr("y2", H - m.b).attr("opacity", 0);
    const tip = tooltip(el);
    bg.on("pointermove.tip", e => {
      const [mx, my] = d3.pointer(e);
      const t = dates[d3.bisectCenter(dates, +x.invert(mx))];
      if (t == null) return;
      hl.attr("x1", x(t)).attr("x2", x(t)).attr("opacity", 1);
      const rows = series.map(s => {
        const p = s.points.find(q => +toDate(q.date) === t) || (s.band || []).find(q => +toDate(q.date) === t);
        if (!p || p.value == null) return "";
        const range = p.lo != null ? ` <span class="faint">(${fmt(p.lo)}–${fmt(p.hi)})</span>` : "";
        return `<div class="r"><span><i class="swatch" style="background:${s.color}"></i>${s.label}</span><span class="num">${full(p.value)}${range}</span></div>`;
      }).join("");
      if (rows) tip.show(mx, my, `<div class="d">${day(t)}</div>${rows}`); else tip.hide();
    }).on("pointerleave.tip", () => { hl.attr("opacity", 0); tip.hide(); });
  }
  return { stop, setLog(v) { log = v; redraw?.(); } };
}

// ------------------------------------------------------------------ spike heat strip
// days x languages; darker = stronger spikes that day
export function heatStrip(el, cells, days, { selected, onPick }) {
  return onResize(el, W => {
    el.innerHTML = "";
    const left = 34, top = 6, cell = Math.max(9, Math.min(20, Math.floor((W - left - 4) / days.length) - 2)), gap = 2;
    const width = left + days.length * (cell + gap), H = top + LANG_ORDER.length * (cell + gap) + 26;
    const max = d3.max(cells, c => c.score) || 1;
    const svg = d3.select(el).append("svg").attr("width", width).attr("height", H).attr("viewBox", `0 0 ${width} ${H}`)
      .attr("role", "img").attr("aria-label", "Spike strength per day and language");
    LANG_ORDER.forEach((l, i) => svg.append("text").attr("x", 0).attr("y", top + i * (cell + gap) + cell * .78).text(l.toUpperCase()));
    const byKey = new Map(cells.map(c => [c.day + c.lang, c]));
    const tip = tooltip(el);
    days.forEach((d, j) => {
      const col = svg.append("g").attr("class", "col").attr("transform", `translate(${left + j * (cell + gap)},0)`)
        .on("click", () => onPick(d)).style("cursor", "pointer");
      let n = 0;
      LANG_ORDER.forEach((l, i) => {
        const c = byKey.get(d + l);
        n += c?.n || 0;
        col.append("rect").attr("class", "cell").attr("y", top + i * (cell + gap)).attr("width", cell).attr("height", cell).attr("rx", 3)
          .style("fill", c ? "var(--accent)" : "var(--card-2)").attr("opacity", c ? .15 + .85 * Math.sqrt(c.score / max) : 1);
      });
      col.on("pointerenter", e => {
        const [mx, my] = d3.pointer(e, el);
        tip.show(mx, my, `<div class="d">${day(d)}</div><div>${n} spike${n === 1 ? "" : "s"} across languages</div>`);
      }).on("pointerleave", () => tip.hide());
      if (j % 7 === 0 && j < days.length - 4) svg.append("text").attr("x", left + j * (cell + gap)).attr("y", H - 6).text(day(d));
    });
    const si = days.indexOf(selected);
    if (si >= 0) svg.append("rect").attr("class", "sel").attr("x", left + si * (cell + gap) - 2).attr("y", top - 2)
      .attr("width", cell + 4).attr("height", LANG_ORDER.length * (cell + gap) + 2);
    el.scrollLeft = el.scrollWidth;
  });
}

// ------------------------------------------------------------------ overlap matrix
export function matrix(el, langs, value, { onPick }) {
  return onResize(el, W => {
    el.innerHTML = "";
    const left = 92, top = 28, size = Math.min(58, Math.floor((W - left) / langs.length) - 3);
    const H = top + langs.length * (size + 3);
    const svg = d3.select(el).append("svg").attr("width", left + langs.length * (size + 3)).attr("height", H);
    const max = d3.max(langs.flatMap(a => langs.filter(b => b !== a).map(b => value(a, b)))) || 1;
    langs.forEach((a, i) => {
      svg.append("text").attr("x", left - 10).attr("y", top + i * (size + 3) + size / 2 + 4).attr("text-anchor", "end").text(langName(a));
      svg.append("text").attr("x", left + i * (size + 3) + size / 2).attr("y", 14).attr("text-anchor", "middle").text(a.toUpperCase());
      langs.forEach((b, j) => {
        const v = value(a, b), same = a === b;
        const g = svg.append("g").attr("transform", `translate(${left + j * (size + 3)},${top + i * (size + 3)})`);
        g.append("rect").attr("class", same ? "" : "cell").attr("width", size).attr("height", size).attr("rx", 6)
          .style("fill", same ? "var(--card-2)" : "var(--accent)").attr("opacity", same ? 1 : .08 + .92 * (v / max))
          .on("click", same ? null : () => onPick(a, b));
        if (!same) g.append("text").attr("class", "val").attr("x", size / 2).attr("y", size / 2 + 4).attr("text-anchor", "middle")
          .style("fill", v / max > .45 ? "#fff" : "var(--ink)").text(v);
      });
    });
  });
}

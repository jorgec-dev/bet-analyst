/* SVG charts and the shared tooltip. No chart library. */
window.BetAnalyst = window.BetAnalyst || {};

BetAnalyst.charts = (() => {
  const SVG_NS = "http://www.w3.org/2000/svg";

  // HTML builder. Children are added as text nodes, so team names are never parsed as HTML.
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === "class") node.className = value;
      else if (key === "style") node.style.cssText = value;
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  }

  function svg(tag, attrs = {}, text) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /* ---------- tooltip ---------- */
  let tip;
  function showTip(title, rows, x, y) {
    if (!tip) document.body.append((tip = el("div", { class: "tooltip", "aria-live": "polite" })));
    tip.replaceChildren(
      el("div", { class: "tooltip-title" }, title),
      ...rows.map((r) =>
        el("div", { class: "tooltip-row" },
          el("span", { class: "line-key", style: `background:${r.color}` }),
          el("strong", {}, String(r.value)),
          el("span", {}, r.label)))
    );
    tip.hidden = false;
    const box = tip.getBoundingClientRect();
    const left = x + 14 + box.width > innerWidth - 8 ? x - box.width - 14 : x + 14;
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${Math.max(8, Math.min(y - box.height / 2, innerHeight - box.height - 8))}px`;
  }
  function hideTip() {
    if (tip) tip.hidden = true;
  }

  // Pointer hover plus arrow keys for charts with evenly spaced x positions.
  function addInspector(root, { count, xOf, step, onInspect, onLeave }) {
    let index = count - 1;
    const inspect = (i, clientX, clientY) => {
      index = Math.max(0, Math.min(count - 1, i));
      const box = root.getBoundingClientRect();
      const { title, rows } = onInspect(index);
      showTip(title, rows, clientX ?? box.left + xOf(index), clientY ?? box.top + box.height / 2);
    };
    const leave = () => { hideTip(); onLeave(); };
    root.setAttribute("tabindex", "0");
    root.addEventListener("pointermove", (e) =>
      inspect(Math.round((e.clientX - root.getBoundingClientRect().left - xOf(0)) / step), e.clientX, e.clientY));
    root.addEventListener("pointerleave", leave);
    root.addEventListener("focus", () => { if (root.matches(":focus-visible")) inspect(index); });
    root.addEventListener("blur", leave);
    root.addEventListener("keydown", (e) => {
      const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (move) { e.preventDefault(); inspect(index + move); }
      if (e.key === "Escape") leave();
    });
  }

  // Bar with a square baseline end and a rounded data end. dir: -1 up, 1 down.
  function barPath(x, base, width, height, dir) {
    const r = Math.min(4, width / 2, height);
    const end = base + dir * height;
    return `M${x},${base}V${end - dir * r}Q${x},${end} ${x + r},${end}` +
      `H${x + width - r}Q${x + width},${end} ${x + width},${end - dir * r}V${base}Z`;
  }

  /* ---------- goals per match: scored above the line, conceded below ---------- */
  function goalsChart(container, { profile, color, maxGoals, formatDate }) {
    const { games, team } = profile;
    const width = container.clientWidth;
    const pad = { left: 22, right: 4, top: 8, bottom: 26 };
    const unit = Math.min(20, 76 / maxGoals);
    const base = pad.top + maxGoals * unit;
    const height = base + maxGoals * unit + pad.bottom;
    const step = (width - pad.left - pad.right) / games.length;
    const barWidth = Math.min(20, step - 4);
    const xOf = (i) => pad.left + step * (i + 0.5);

    const root = svg("svg", {
      width, height, role: "img",
      "aria-label": `${team.name}: goals scored and conceded in the last ${games.length} matches. Use the arrow keys to step through them.`,
    });
    for (const value of [maxGoals, 0, -maxGoals]) {
      const y = base - value * unit;
      root.append(
        svg("line", { x1: pad.left, x2: width - pad.right, y1: y, y2: y, class: value ? "grid" : "axis" }),
        svg("text", { x: pad.left - 7, y: y + 4, class: "tick", "text-anchor": "end" }, Math.abs(value)));
    }
    const groups = games.map((g, i) => {
      const group = svg("g", { class: "mark" });
      const x = xOf(i) - barWidth / 2;
      if (g.scored) group.append(svg("path", { d: barPath(x, base - 1, barWidth, g.scored * unit - 1, -1), fill: color }));
      if (g.conceded) group.append(svg("path", { d: barPath(x, base + 1, barWidth, g.conceded * unit - 1, 1), fill: "var(--neutral-mark)" }));
      group.append(svg("text", {
        x: xOf(i), y: height - 6, "text-anchor": "middle", class: `result result-${g.result}`,
      }, g.result));
      root.append(group);
      return group;
    });
    const highlight = (active) => groups.forEach((g, i) => g.classList.toggle("dim", active !== null && i !== active));

    addInspector(root, {
      count: games.length, xOf, step,
      onLeave: () => highlight(null),
      onInspect: (i) => {
        const g = games[i];
        highlight(i);
        return {
          title: `${formatDate(g.date)}, ${g.atHome ? "home to" : "away at"} ${g.opponent.name}`,
          rows: [
            { value: g.scored, label: "scored", color },
            { value: g.conceded, label: "conceded", color: "var(--neutral-mark)" },
          ],
        };
      },
    });
    container.replaceChildren(root);
  }

  /* ---------- running points total, both teams on one axis ---------- */
  function pointsChart(container, { series }) {
    const width = container.clientWidth;
    const height = 220;
    const pad = { left: 28, right: 68, top: 12, bottom: 38 };
    const count = Math.max(...series.map((s) => s.profile.games.length));
    const lines = series.map(({ profile, color }) => {
      let total = 0;
      return { name: profile.team.name, tla: profile.team.tla, color, values: profile.games.map((g) => (total += g.points)) };
    });
    const max = Math.max(10, Math.ceil(Math.max(...lines.flatMap((l) => l.values)) / 10) * 10);
    const step = (width - pad.left - pad.right) / Math.max(1, count - 1);
    const xOf = (i) => pad.left + step * i;
    const yOf = (v) => height - pad.bottom - (v / max) * (height - pad.top - pad.bottom);

    const root = svg("svg", {
      width, height, role: "img",
      "aria-label": `Points collected over the last ${count} matches. ` +
        lines.map((l) => `${l.name}: ${l.values.at(-1)}`).join(". ") + ". Use the arrow keys to step through them.",
    });
    for (let v = 0; v <= max; v += 10) {
      root.append(
        svg("line", { x1: pad.left, x2: width - pad.right, y1: yOf(v), y2: yOf(v), class: v ? "grid" : "axis" }),
        svg("text", { x: pad.left - 8, y: yOf(v) + 4, class: "tick", "text-anchor": "end" }, v));
    }
    for (let i = 0; i < count; i++) {
      if (i % 2 === 0) root.append(svg("text", { x: xOf(i), y: height - pad.bottom + 17, class: "tick", "text-anchor": "middle" }, i + 1));
    }
    root.append(svg("text", { x: (pad.left + width - pad.right) / 2, y: height - 3, class: "tick", "text-anchor": "middle" }, "Match in sample, oldest to latest"));

    const crosshair = svg("line", { y1: pad.top, y2: height - pad.bottom, class: "axis", visibility: "hidden" });
    root.append(crosshair);

    // Keep the two end labels at least one line apart when totals are close.
    const labelY = lines.map((l) => yOf(l.values.at(-1)));
    const gap = 15 - Math.abs(labelY[0] - labelY[1]);
    if (gap > 0) {
      const upper = labelY[0] <= labelY[1] ? 0 : 1;
      labelY[upper] -= gap / 2;
      labelY[1 - upper] += gap / 2;
    }
    lines.forEach((l, s) => {
      const last = l.values.length - 1;
      root.append(
        svg("polyline", { points: l.values.map((v, i) => `${xOf(i)},${yOf(v)}`).join(" "), class: "line", stroke: l.color }),
        svg("circle", { cx: xOf(last), cy: yOf(l.values[last]), r: 5, fill: l.color, class: "dot" }),
        svg("text", { x: xOf(last) + 10, y: labelY[s] + 4, class: "end-label" }, `${l.tla} ${l.values[last]}`));
    });

    addInspector(root, {
      count, xOf, step,
      onLeave: () => crosshair.setAttribute("visibility", "hidden"),
      onInspect: (i) => {
        crosshair.setAttribute("x1", xOf(i));
        crosshair.setAttribute("x2", xOf(i));
        crosshair.setAttribute("visibility", "visible");
        return {
          title: `After match ${i + 1} of ${count}`,
          rows: lines.map((l) => ({ value: l.values[i] ?? "–", label: l.name, color: l.color })),
        };
      },
    });
    container.replaceChildren(root);
  }

  return { el, goalsChart, pointsChart, hideTip };
})();

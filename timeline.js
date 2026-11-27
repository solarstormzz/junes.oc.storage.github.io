// ══════════════════════════════════════════════════════════════════════
// TIMELINE.JS — loaded after script.js + features.js on character.html.
//
// A character can have "timeline points": moments before or after "now" (measured in days,
// months or years) that can each change the name, pronouns, age, picture, family and
// relationships, plus carry a private note.
//
// Rules this file keeps:
//   • "Now" IS the real profile. It is never copied or edited by the timeline.
//   • Previewing a point shows a throw-away copy of the character. Nothing is written back to
//     the main profile, and while previewing the main profile's editors are locked.
//   • The note on a point is not linked to anything on the main profile.
//   • Anything a point leaves empty carries over from the point before it (in time), and the
//     very first point on each side of "Now" starts from the main profile.
//
// Data (saved on the character as `timeline`, an array):
//   { id, dir: "past"|"future", n, unit: "days"|"months"|"years", label,
//     name, pronouns, age, image,         // "" = unchanged
//     note,                               // free text, only lives here
//     tree: { parents[], partners[], children[] } | null,   // ids; null = unchanged
//     relationships: [ {charId, name, type, canon, link, description} ] | null,
//     createdAt, updatedAt }
//
// script.js talks to this file only through window.TL, and every call is optional, so a
// problem here can never stop characters from loading or saving.
// ══════════════════════════════════════════════════════════════════════

(function () {
  "use strict";

  const UNIT_DAYS = { days: 1, months: 30.4375, years: 365.25 };
  const UNIT_NAME = { days: ["day", "days"], months: ["month", "months"], years: ["year", "years"] };
  const NOTE_CHARS = 260;      // longer notes start collapsed
  const NOTE_LINES = 4;
  const NOW = "now";

  let activeId = null;                 // null = "Now"
  const openNotes = new Set();         // point ids whose note is expanded

  const $ = (sel, root) => (root || document).querySelector(sel);
  const clone = o => JSON.parse(JSON.stringify(o));
  const charId = () => pageCharId();
  const loadChars = () => getCharacters();
  const loadChar = () => loadChars().find(c => c.id === charId()) || null;

  // ── points: order, labels ─────────────────────────────────────────────
  const keyOf = p => (p.dir === "future" ? 1 : -1) * (Number(p.n) || 0) * (UNIT_DAYS[p.unit] || 365.25);
  const fmtN = n => { const x = Number(n); return Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100); };

  function autoLabel(p) {
    const x = Number(p.n) || 0;
    const [one, many] = UNIT_NAME[p.unit] || UNIT_NAME.years;
    return `${fmtN(x)} ${x === 1 ? one : many} ${p.dir === "future" ? "later" : "earlier"}`;
  }
  const titleOf = p => p.label || autoLabel(p);

  // "Now" can be given a year (or any text, e.g. "Year 1204"). When it is a whole number and a
  // point is measured in whole years, the point's own year is worked out from it.
  const nowYear = c => String((c && c.timelineNow && c.timelineNow.year) || "").trim();
  function pointYear(c, p) {
    const y = nowYear(c);
    if (!/^-?\d+$/.test(y) || p.unit !== "years" || !Number.isInteger(Number(p.n))) return "";
    return String(Number(y) + (p.dir === "future" ? 1 : -1) * Number(p.n));
  }
  // small grey text under a point's title: the "3 years earlier" it hides behind a label, and/or its year
  const subOf = (c, p) => [p.label ? autoLabel(p) : "", pointYear(c, p)].filter(Boolean).join(" · ");

  function pointsOf(c) {
    return (Array.isArray(c && c.timeline) ? c.timeline : []).filter(p => p && typeof p === "object" && p.id);
  }
  function sortPts(list) {
    return list.map((p, i) => ({ p, i })).sort((a, b) => keyOf(a.p) - keyOf(b.p) || a.i - b.i).map(x => x.p);
  }
  const sortedPoints = c => sortPts(pointsOf(c));

  // ── what is true at a point ───────────────────────────────────────────
  // Walk the points on the same side of "Now", earliest first, up to and including the target.
  // Each non-empty field replaces what came before; the start is the main profile.
  function resolve(c, pts, targetId, ignoreOwn) {
    const out = {
      name: c.name || "", pronouns: c.pronouns || "", age: c.age || "",
      image: "", tree: null, relationships: c.relationships || [], from: {},
    };
    const t = pts.find(p => p.id === targetId);
    if (!t) return out;
    const side = Math.sign(keyOf(t));
    const ti = pts.indexOf(t);
    pts.forEach((p, i) => {
      if (i > ti || Math.sign(keyOf(p)) !== side) return;
      if (ignoreOwn && p.id === targetId) return;
      ["name", "pronouns", "age"].forEach(f => { if (p[f]) { out[f] = p[f]; out.from[f] = p; } });
      if (p.image) { out.image = p.image; out.from.image = p; }
      if (p.tree) { out.tree = p.tree; out.from.tree = p; }
      if (Array.isArray(p.relationships)) { out.relationships = p.relationships; out.from.relationships = p; }
    });
    return out;
  }

  // The focal person's direct family on the real (main) tree, including links that come from
  // other characters' trees.
  function mainLinks(c, chars) {
    const eff = buildEffectiveTree(c, chars);
    const m = eff.map[c.id] || {};
    return { parents: [...(m.parents || [])], partners: [...(m.partners || [])], children: [...(m.children || [])] };
  }

  // ── preview (display-only copy of the character) ──────────────────────
  function viewChar(character) {
    if (!activeId) return null;
    const pts = sortedPoints(character);
    const p = pts.find(x => x.id === activeId);
    if (!p) { activeId = null; document.body.classList.remove("tl-viewing"); return null; }
    const r = resolve(character, pts, p.id, false);
    const v = { ...character, name: r.name, pronouns: r.pronouns, age: r.age, relationships: r.relationships, _tlKey: p.id };
    if (r.image) { v.refImage = r.image; v.titleImage = r.image; v.refImages = []; }
    if (r.tree) v._tlTree = r.tree;
    return v;
  }

  function viewChars(chars) {
    if (!activeId) return chars;
    const i = chars.findIndex(c => c.id === charId());
    if (i < 0) return chars;
    const v = viewChar(chars[i]);
    if (!v) return chars;
    const out = chars.slice();
    out[i] = v;
    return out;
  }

  function currentTitle(c) {
    const p = pointsOf(c).find(x => x.id === activeId);
    return p ? titleOf(p) : "";
  }

  // ── navigation ────────────────────────────────────────────────────────
  function goTo(id) {
    const c = loadChar();
    if (!c) return;
    activeId = (id && id !== NOW && pointsOf(c).some(p => p.id === id)) ? id : null;
    document.body.classList.toggle("tl-viewing", !!activeId);
    // the real tree can't be edited while looking at another moment
    if (activeId && typeof _treeEditMode !== "undefined" && _treeEditMode) {
      const t = $("#tree-edit-toggle");
      if (t) { t.checked = false; t.dispatchEvent(new Event("change")); }
    }
    renderViewState(c);
    renderAll(c);
    afterTreeRender();
  }

  function step(dir) {
    const c = loadChar();
    if (!c) return;
    const seq = sequence(c);
    const cur = seq.indexOf(activeId || NOW);
    const next = seq[Math.max(0, Math.min(seq.length - 1, cur + dir))];
    goTo(next);
  }

  function sequence(c) {
    const pts = sortedPoints(c);
    return [...pts.filter(p => keyOf(p) < 0).map(p => p.id), NOW, ...pts.filter(p => keyOf(p) > 0).map(p => p.id)];
  }

  // Called by script.js before it opens an editor for the real profile.
  function blockEdit() {
    if (!activeId) return false;
    const bar = $("#tl-bar");
    if (bar) {
      bar.classList.remove("tl-flash");
      void bar.offsetWidth;
      bar.classList.add("tl-flash");
      try { bar.scrollIntoView({ behavior: "smooth", block: "nearest" }); } catch (_) {}
    }
    return true;
  }

  function afterTreeRender() {
    const toggle = $("#tree-edit-toggle");
    const top = $(".tree-topbar");
    if (!toggle || !top) return;
    toggle.disabled = !!activeId;
    let note = $(".tl-tree-note", top);
    if (activeId) {
      if (!note) { note = document.createElement("span"); note.className = "tl-tree-note"; top.appendChild(note); }
      const c = loadChar();
      note.textContent = `Previewing “${c ? currentTitle(c) : ""}” — go back to Now to edit the tree.`;
    } else if (note) note.remove();
  }

  // ── small renderers ───────────────────────────────────────────────────
  function noteHtml(p) {
    const t = (p.note || "").trim();
    if (!t) return "";
    const long = t.length > NOTE_CHARS || t.split("\n").length > NOTE_LINES;
    const open = openNotes.has(p.id);
    return `<div class="tl-note-wrap${long && !open ? " is-clamped" : ""}">
      <div class="tl-note">${escHtml(t)}</div>
      ${long ? `<button type="button" class="tl-note-toggle" data-tl-note="${escHtml(p.id)}">${open ? "Show less" : "Read more"}</button>` : ""}
    </div>`;
  }

  function chipsHtml(p) {
    const chips = [];
    if (p.name)     chips.push(["Name", p.name]);
    if (p.pronouns) chips.push(["Pronouns", p.pronouns]);
    if (p.age)      chips.push(["Age", p.age]);
    if (p.image)    chips.push(["Picture", ""]);
    if (p.tree)     chips.push(["Family tree", ""]);
    if (Array.isArray(p.relationships)) chips.push(["Relationships", `${p.relationships.length}`]);
    if (!chips.length) return "";
    return `<div class="tl-chips">${chips.map(([k, v]) =>
      `<span class="tl-chip">${escHtml(k)}${v ? `: <b>${escHtml(v)}</b>` : ""}</span>`).join("")}</div>`;
  }

  function renderBar(c) {
    const bar = $("#tl-bar");
    if (!bar) return;
    const pts = sortedPoints(c);
    if (!pts.length) {
      bar.style.display = "none";
      bar.innerHTML = "";
      document.body.classList.remove("tl-viewing");
      return;
    }
    bar.style.display = "";
    const cur = activeId && pts.some(p => p.id === activeId) ? activeId : NOW;
    const seq = sequence(c);
    const byId = new Map(pts.map(p => [p.id, p]));
    const prevScroll = $(".tl-track-wrap", bar)?.scrollLeft || 0;

    const marks = seq.map(id => {
      if (id === NOW) {
        return `<button type="button" class="tl-mark tl-mark--now${cur === NOW ? " is-active" : ""}" data-tl-go="${NOW}" title="The current profile">
          <span class="tl-dot"></span><span class="tl-mark-label">Now</span>
          ${nowYear(c) ? `<span class="tl-mark-sub">${escHtml(nowYear(c))}</span>` : ""}</button>`;
      }
      const p = byId.get(id);
      const side = keyOf(p) < 0 ? "past" : "future";
      return `<button type="button" class="tl-mark tl-mark--${side}${cur === id ? " is-active" : ""}" data-tl-go="${escHtml(id)}" title="${escHtml(titleOf(p))}">
        <span class="tl-dot"></span>
        <span class="tl-mark-label">${escHtml(titleOf(p))}</span>
        ${subOf(c, p) ? `<span class="tl-mark-sub">${escHtml(subOf(c, p))}</span>` : ""}
      </button>`;
    }).join("");

    let detail;
    if (cur === NOW) {
      detail = `<p class="tl-detail tl-detail--now">Showing the current profile. Step through time with ‹ › or pick a point.</p>`;
    } else {
      const p = byId.get(cur);
      detail = `<div class="tl-detail">
        <div class="tl-detail-head">
          <span class="tl-detail-title">${escHtml(titleOf(p))}</span>
          ${subOf(c, p) ? `<span class="tl-detail-sub">${escHtml(subOf(c, p))}</span>` : ""}
        </div>
        ${chipsHtml(p)}
        ${noteHtml(p)}
        <p class="tl-preview-note">Preview only — the main profile isn’t changed by anything you see here.
          <button type="button" class="tl-link" data-tl-go="${NOW}">Back to now</button> ·
          <button type="button" class="tl-link" data-tl-edit="${escHtml(p.id)}">Edit this point</button></p>
      </div>`;
    }

    bar.innerHTML = `
      <div class="tl-bar-top">
        <span class="tl-bar-title">Timeline</span>
        <div class="tl-nav">
          <button type="button" data-tl-step="-1" title="Earlier" aria-label="Earlier point">‹</button>
          <button type="button" data-tl-go="${NOW}" class="tl-nav-now">Now</button>
          <button type="button" data-tl-step="1" title="Later" aria-label="Later point">›</button>
        </div>
      </div>
      <div class="tl-track-wrap"><div class="tl-track">${marks}</div></div>
      ${detail}`;

    const wrap = $(".tl-track-wrap", bar);
    if (wrap) {
      wrap.scrollLeft = prevScroll;
      const act = $(".tl-mark.is-active", wrap);
      if (act && wrap.scrollWidth > wrap.clientWidth) {
        const left = act.offsetLeft - (wrap.clientWidth - act.offsetWidth) / 2;
        try { wrap.scrollTo({ left, behavior: prevScroll ? "smooth" : "auto" }); } catch (_) { wrap.scrollLeft = left; }
      }
    }
    if (!bar.dataset.wired) { bar.dataset.wired = "1"; bar.addEventListener("click", onClick); }
  }

  // Everything a point can hold, in one readable block. Bold = set at this point (or the real
  // profile, for Now); grey = carried over from an earlier point / the main profile.
  function factsHtml(c, pts, p, chars) {
    const isNow = !p;
    const r = isNow ? null : resolve(c, pts, p.id, false);
    const own = f => isNow || r.from[f] === p;
    const nm = id => (chars.find(x => x.id === id) || {}).name || "(deleted character)";
    const cell = (label, inner, isOwn) =>
      `<div class="tl-fact${isOwn ? "" : " is-inh"}"><span class="tl-fact-k">${label}</span><span class="tl-fact-v">${inner}</span></div>`;
    const plain = f => { const v = isNow ? (c[f] || "") : r[f]; return v ? escHtml(v) : "—"; };

    const img = isNow ? (c.refImage || c.titleImage || "") : (r.image || c.refImage || c.titleImage || "");
    const imgHtml = img ? `<img class="tl-fact-img" src="${escHtml(img)}" alt="" loading="lazy" />` : "—";

    const links = isNow ? mainLinks(c, chars) : (r.tree || mainLinks(c, chars));
    const fam = [["Parents", "parents"], ["Partners", "partners"], ["Children", "children"]]
      .filter(([, k]) => (links[k] || []).length)
      .map(([label, k]) => `<b>${label}:</b> ${links[k].map(id => escHtml(nm(id))).join(", ")}`).join(" · ");

    const rels = isNow ? (c.relationships || []) : r.relationships;
    const MAX = 8;
    const relTxt = rels.slice(0, MAX).map(x => {
      const who = x.charId ? nm(x.charId) : (x.name || "Unknown");
      return escHtml(who) + (x.type ? ` <span class="tl-fact-type">(${escHtml(x.type)})</span>` : "");
    }).join(", ") + (rels.length > MAX ? ` <span class="tl-fact-type">+${rels.length - MAX} more</span>` : "");

    return `<div class="tl-facts">
      <div class="tl-facts-grid">
        ${cell("Name", plain("name"), own("name"))}
        ${cell("Pronouns", plain("pronouns"), own("pronouns"))}
        ${cell("Age", plain("age"), own("age"))}
        ${cell("Picture", imgHtml, isNow || (!!r.image && r.from.image === p))}
      </div>
      ${cell("Family", fam || "—", isNow || r.from.tree === p)}
      ${cell("Relationships", rels.length ? relTxt : "—", isNow || r.from.relationships === p)}
    </div>`;
  }

  function renderPanel(c) {
    const panel = $("#panel-timeline");
    if (!panel) return;
    const pts = sortedPoints(c);
    const chars = loadChars();
    const cur = activeId && pts.some(p => p.id === activeId) ? activeId : NOW;

    const nowCard = `<li class="tl-card tl-card--now${cur === NOW ? " is-active" : ""}">
      <div class="tl-card-head">
        <div>
          <span class="tl-card-title">Now${nowYear(c) ? ` · ${escHtml(nowYear(c))}` : ""}</span>
          <span class="tl-card-sub">the current profile</span>
        </div>
        <div class="tl-card-actions">
          <button type="button" class="tl-btn" data-tl-go="${NOW}">View</button>
          <button type="button" class="tl-btn" data-tl-now-edit title="Give Now a year">${nowYear(c) ? "Edit year" : "Set year"}</button>
        </div>
      </div>
      ${factsHtml(c, pts, null, chars)}
    </li>`;

    const card = p => `<li class="tl-card tl-card--${keyOf(p) < 0 ? "past" : "future"}${cur === p.id ? " is-active" : ""}">
      <div class="tl-card-head">
        <div>
          <span class="tl-card-title">${escHtml(titleOf(p))}</span>
          ${subOf(c, p) ? `<span class="tl-card-sub">${escHtml(subOf(c, p))}</span>` : ""}
        </div>
        <div class="tl-card-actions">
          <button type="button" class="tl-btn" data-tl-go="${escHtml(p.id)}">View</button>
          <button type="button" class="tl-btn" data-tl-edit="${escHtml(p.id)}">Edit</button>
          <button type="button" class="tl-btn tl-btn--danger" data-tl-del="${escHtml(p.id)}" title="Delete this point" aria-label="Delete this point">✕</button>
        </div>
      </div>
      ${factsHtml(c, pts, p, chars)}
      ${noteHtml(p)}
    </li>`;

    const past = pts.filter(p => keyOf(p) < 0), future = pts.filter(p => keyOf(p) > 0);
    panel.innerHTML = `
      <div class="tl-panel">
        <div class="tl-panel-head">
          <p class="tl-panel-hint">Add moments before or after now — a name change, a new partner, a birthday.
            “Now” is the real profile and is never changed by the timeline. Dark text was set at that moment;
            <span class="tl-grey">grey</span> text is carried over from earlier.</p>
          <button type="button" class="rel-edit-trigger" data-tl-add>＋ Add point</button>
        </div>
        ${pts.length ? `<ol class="tl-list">${past.map(card).join("")}${nowCard}${future.map(card).join("")}</ol>`
                     : `<ol class="tl-list">${nowCard}</ol>
                        <p class="tl-empty">No timeline points yet. <button type="button" class="rel-empty-add-btn" data-tl-add>Add one</button></p>`}
      </div>`;
    if (!panel.dataset.wired) { panel.dataset.wired = "1"; panel.addEventListener("click", onClick); }
  }

  function renderAll(c) {
    renderBar(c);
    renderPanel(c);
  }

  function onClick(e) {
    const t = e.target.closest("[data-tl-go],[data-tl-step],[data-tl-edit],[data-tl-del],[data-tl-add],[data-tl-note],[data-tl-now-edit]");
    if (!t) return;
    if (t.hasAttribute("data-tl-go"))   return goTo(t.getAttribute("data-tl-go"));
    if (t.hasAttribute("data-tl-step")) return step(parseInt(t.getAttribute("data-tl-step"), 10));
    if (t.hasAttribute("data-tl-edit")) return openEditor(t.getAttribute("data-tl-edit"));
    if (t.hasAttribute("data-tl-del"))  return deletePoint(t.getAttribute("data-tl-del"));
    if (t.hasAttribute("data-tl-add"))  return openEditor(null);
    if (t.hasAttribute("data-tl-now-edit")) return openNowEditor();
    if (t.hasAttribute("data-tl-note")) {
      const id = t.getAttribute("data-tl-note");
      if (openNotes.has(id)) openNotes.delete(id); else openNotes.add(id);
      const c = loadChar();
      if (c) renderAll(c);
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // "NOW" YEAR EDITOR
  // ══════════════════════════════════════════════════════════════════════
  function openNowEditor() {
    const c = loadChar();
    if (!c) return;
    if (!$("#tl-now-overlay")) {
      const w = document.createElement("div");
      w.id = "tl-now-overlay";
      w.className = "editor-overlay";
      w.innerHTML = `
      <div class="editor-modal" style="max-width:440px">
        <div class="editor-modal-header">
          <h2 class="editor-modal-title">Year of “Now”</h2>
          <button type="button" id="tl-now-close" class="editor-close" aria-label="Close">✕</button>
        </div>
        <form id="tl-now-form" class="editor-form">
          <fieldset class="editor-fieldset">
            <legend>Now</legend>
            <label class="editor-label-full">Year
              <input type="text" id="tln-year" placeholder="e.g. 1204" />
              <span class="editor-field-hint">Any text works (“Year 1204”, “Spring, Y12”). If it is a plain number, points measured in whole
                years show their own year too — “3 years earlier” becomes 1201. Leave empty to remove it.</span>
            </label>
          </fieldset>
          <div class="editor-actions">
            <button type="button" class="editor-btn-cancel" id="tl-now-cancel">Cancel</button>
            <button type="submit" class="editor-btn-save">Save</button>
          </div>
        </form>
      </div>`;
      document.body.appendChild(w);
      const close = () => { w.classList.remove("open"); document.body.style.overflow = ""; };
      $("#tl-now-close").addEventListener("click", close);
      $("#tl-now-cancel").addEventListener("click", close);
      $("#tl-now-form").addEventListener("submit", async e => {
        e.preventDefault();
        const chars = loadChars();
        const ch = chars.find(x => x.id === charId());
        if (!ch) return;
        const y = ($("#tln-year").value || "").trim();
        if (y) ch.timelineNow = { year: y }; else delete ch.timelineNow;
        ch.updatedAt = new Date().toISOString();
        const saving = saveCharacters(chars);
        close();
        renderAll(ch);
        const ok = await saving;
        if (!ok) alert("The year couldn’t be synced to GitHub. It is saved on this device — check the sync icon and try again.");
      });
    }
    $("#tln-year").value = nowYear(c);
    $("#tl-now-overlay").classList.add("open");
    document.body.style.overflow = "hidden";
    $("#tln-year").focus();
  }

  // ══════════════════════════════════════════════════════════════════════
  // POINT EDITOR
  // ══════════════════════════════════════════════════════════════════════
  let ed = null;       // { id, tree, treeOn, relOn, relFilled, chars, idx, c, pending }
  // Names typed in the editor that match nobody become new (mini) characters — but only when the
  // point is saved, so cancelling never leaves strays behind. pending: id -> name
  const pendingByName = name => {
    const k = normName(name);
    for (const [id, n] of ed.pending) if (normName(n) === k) return id;
    return null;
  };
  const labelFor = id => ed.pending.has(id) ? ed.pending.get(id) : (ed.idx.labelOf.get(id) || "(deleted character)");

  function ensureModal() {
    if ($("#tl-editor-overlay")) return;
    const wrap = document.createElement("div");
    wrap.id = "tl-editor-overlay";
    wrap.className = "editor-overlay";
    wrap.innerHTML = `
    <div class="editor-modal" style="max-width:760px">
      <div class="editor-modal-header">
        <h2 id="tl-editor-title" class="editor-modal-title">New timeline point</h2>
        <button type="button" id="tl-editor-close" class="editor-close" aria-label="Close">✕</button>
      </div>
      <form id="tl-editor-form" class="editor-form">

        <fieldset class="editor-fieldset">
          <legend>When</legend>
          <div class="editor-row">
            <label>How far from now <input type="number" id="tle-n" min="0" step="any" placeholder="e.g. 3" /></label>
            <label>Unit
              <select id="tle-unit"><option value="days">days</option><option value="months">months</option><option value="years" selected>years</option></select>
            </label>
            <label>Direction
              <select id="tle-dir"><option value="past">before now</option><option value="future">after now</option></select>
            </label>
          </div>
          <div class="editor-row">
            <label>Label (optional) <input type="text" id="tle-label" placeholder="e.g. The summer of the fire" />
              <span class="editor-field-hint">Shown instead of “3 years earlier”.</span></label>
          </div>
        </fieldset>

        <fieldset class="editor-fieldset">
          <legend>Profile at this point</legend>
          <p class="editor-field-hint" style="margin-bottom:.5rem">Leave a field empty to keep it as it was at the previous point
            (or on the current profile). The grey text shows what that is.</p>
          <div class="editor-row">
            <label>Name <input type="text" id="tle-name" /></label>
            <label>Pronouns <input type="text" id="tle-pronouns" /></label>
            <label>Age <input type="text" id="tle-age" /></label>
          </div>
          <div class="editor-row">
            <label>Picture URL <input type="url" id="tle-image" placeholder="https://…" />
              <span class="editor-field-hint">Replaces the reference image while this point is shown.</span></label>
          </div>
        </fieldset>

        <fieldset class="editor-fieldset">
          <legend>Note</legend>
          <label class="editor-label-full">
            <textarea id="tle-note" rows="5" placeholder="What happens here? Any length — long notes are collapsible."></textarea>
          </label>
          <span class="editor-field-hint">Only lives on the timeline; it isn’t linked to anything on the main profile.</span>
        </fieldset>

        <fieldset class="editor-fieldset">
          <legend>Family tree</legend>
          <label class="editor-check"><input type="checkbox" id="tle-tree-on" /> The family tree is different at this point
            <span class="editor-field-hint">Starts as a copy of the previous state; only this point changes.</span></label>
          <div id="tle-tree-body" style="display:none"></div>
        </fieldset>

        <fieldset class="editor-fieldset">
          <legend>Relationships</legend>
          <label class="editor-check"><input type="checkbox" id="tle-rel-on" /> Relationships are different at this point
            <span class="editor-field-hint">Starts as a copy of the previous state; only this point changes.</span></label>
          <div id="tle-rel-body" style="display:none">
            <table class="gallery-editor-table tl-rel-table">
              <thead><tr><th>Name</th><th>Relationship type</th><th>Description</th><th></th></tr></thead>
              <tbody id="tle-rel-rows"></tbody>
            </table>
            <button type="button" id="tle-rel-add" class="add-gallery-btn">+ Add Relationship</button>
          </div>
        </fieldset>

        <div class="editor-actions">
          <div class="editor-delete-zone">
            <button type="button" id="tle-delete" class="editor-btn-delete" style="display:none">Delete Point</button>
          </div>
          <button type="button" class="editor-btn-cancel" id="tle-cancel">Cancel</button>
          <button type="submit" class="editor-btn-save">Save Point</button>
        </div>
      </form>
    </div>`;
    document.body.appendChild(wrap);

    $("#tl-editor-close").addEventListener("click", closeEditor);
    $("#tle-cancel").addEventListener("click", closeEditor);
    $("#tl-editor-form").addEventListener("submit", savePoint);
    $("#tle-delete").addEventListener("click", () => { if (ed && ed.id) deletePoint(ed.id, true); });
    ["tle-n", "tle-unit", "tle-dir"].forEach(id => $("#" + id).addEventListener("input", refreshPlaceholders));
    $("#tle-tree-on").addEventListener("change", onTreeToggle);
    $("#tle-rel-on").addEventListener("change", onRelToggle);
    $("#tle-rel-add").addEventListener("click", () => addRelRow());

    const tb = $("#tle-tree-body");
    tb.addEventListener("click", e => {
      const rm = e.target.closest("[data-tl-rm]");
      if (rm) {
        const role = rm.getAttribute("data-tl-rm"), id = rm.getAttribute("data-id");
        ed.tree[role] = ed.tree[role].filter(x => x !== id);
        renderEdTree();
        return;
      }
      const add = e.target.closest("[data-tl-add-role]");
      if (add) addTreeMember(add.getAttribute("data-tl-add-role"));
    });
    tb.addEventListener("keydown", e => {
      if (e.key !== "Enter" || !e.target.matches("[data-tl-input]")) return;
      e.preventDefault();                       // don't submit the whole form
      addTreeMember(e.target.getAttribute("data-tl-input"));
    });
  }

  const val = id => ($("#" + id)?.value || "").trim();

  // the point as currently typed in the "When" section (used to work out what it inherits)
  function formPoint() {
    const n = Number(val("tle-n"));
    return { id: (ed && ed.id) || "__new", dir: val("tle-dir") === "future" ? "future" : "past",
             unit: val("tle-unit") || "years", n: n > 0 ? n : 1 };
  }
  function inherited() {
    const f = formPoint();
    const others = pointsOf(ed.c).filter(p => p.id !== f.id);
    return resolve(ed.c, sortPts([...others, f]), f.id, true);
  }

  function refreshPlaceholders() {
    if (!ed) return;
    const inh = inherited();
    $("#tle-name").placeholder     = inh.name || "—";
    $("#tle-pronouns").placeholder = inh.pronouns || "—";
    $("#tle-age").placeholder      = inh.age || "—";
    $("#tle-image").placeholder    = inh.image ? inh.image : "https://… (unchanged)";
  }

  function openEditor(pointId) {
    const c = loadChar();
    if (!c) return;
    ensureModal();
    const chars = loadChars();
    const p = pointId ? pointsOf(c).find(x => x.id === pointId) : null;
    ed = {
      id: p ? p.id : null, c, chars, idx: buildPeopleIndex(chars), pending: new Map(),
      tree: p && p.tree ? clone(p.tree) : null,
      treeOn: !!(p && p.tree),
      relOn: !!(p && Array.isArray(p.relationships)),
      relFilled: !!(p && Array.isArray(p.relationships)),
    };
    ensureDatalist("tl-people-list", peopleOptionsHtml(chars, c.id));

    $("#tl-editor-title").textContent = p ? "Edit timeline point" : "New timeline point";
    $("#tle-n").value      = p ? fmtN(p.n) : "";
    $("#tle-unit").value   = p ? p.unit : "years";
    $("#tle-dir").value    = p ? p.dir : "past";
    $("#tle-label").value  = p ? (p.label || "") : "";
    $("#tle-name").value     = p ? (p.name || "") : "";
    $("#tle-pronouns").value = p ? (p.pronouns || "") : "";
    $("#tle-age").value      = p ? (p.age || "") : "";
    $("#tle-image").value    = p ? (p.image || "") : "";
    $("#tle-note").value     = p ? (p.note || "") : "";
    $("#tle-delete").style.display = p ? "" : "none";

    $("#tle-tree-on").checked = ed.treeOn;
    $("#tle-tree-body").style.display = ed.treeOn ? "" : "none";
    if (ed.treeOn) renderEdTree();

    $("#tle-rel-on").checked = ed.relOn;
    $("#tle-rel-body").style.display = ed.relOn ? "" : "none";
    $("#tle-rel-rows").innerHTML = "";
    if (ed.relOn) p.relationships.forEach(r => addRelRow(r));

    refreshPlaceholders();
    $("#tl-editor-overlay").classList.add("open");
    document.body.style.overflow = "hidden";
    $("#tle-n").focus();
  }

  function closeEditor() {
    $("#tl-editor-overlay")?.classList.remove("open");
    document.body.style.overflow = "";
    ed = null;
  }

  // ── family tree section ────────────────────────────────────────────────
  function onTreeToggle() {
    ed.treeOn = $("#tle-tree-on").checked;
    $("#tle-tree-body").style.display = ed.treeOn ? "" : "none";
    if (ed.treeOn) {
      if (!ed.tree) { const inh = inherited(); ed.tree = inh.tree ? clone(inh.tree) : mainLinks(ed.c, ed.chars); }
      renderEdTree();
    }
  }

  function renderEdTree() {
    const body = $("#tle-tree-body");
    if (!body || !ed.tree) return;
    const labelOf = labelFor;
    const section = (role, title, cls) => {
      const pills = (ed.tree[role] || []).map(id => `
        <span class="tree-pill">${escHtml(labelOf(id))}${ed.pending.has(id) ? ' <em class="tl-new">new</em>' : ""}
          <button type="button" class="tree-pill-rm" data-tl-rm="${role}" data-id="${escHtml(id)}" title="Remove">✕</button></span>`).join("");
      return `<div class="tree-sb-section tl-tree-section">
        <p class="tree-sb-role ${cls}">${title}</p>
        <div class="tree-pills">${pills || '<span class="tree-pill-empty">None</span>'}</div>
        <div class="tree-add-row">
          <input type="text" class="tree-add-input" data-tl-input="${role}" list="tl-people-list" placeholder="Add name (new names create a character)…" autocomplete="off" />
          <button type="button" class="tree-add-btn" data-tl-add-role="${role}" title="Add">+</button>
        </div>
      </div>`;
    };
    body.innerHTML = `
      <p class="editor-field-hint" style="margin:.5rem 0">This character’s direct family at this point. Pick anyone from the suggestions — or type a new name to create them as a new character when you save. Their relatives’ own families stay as they are on the main tree.</p>
      <div class="tl-tree-grid">
        ${section("parents", "Parents", "tree-sb-role--parent")}
        ${section("partners", "Partners", "tree-sb-role--partner")}
        ${section("children", "Children", "tree-sb-role--child")}
      </div>
      <p class="tl-msg" id="tle-tree-msg" aria-live="polite"></p>`;
  }

  function addTreeMember(role) {
    const input = $(`[data-tl-input="${role}"]`, $("#tle-tree-body"));
    const text = (input?.value || "").trim();
    if (!text) return;
    const say = (t, info) => {                       // look the element up each time: renderEdTree() replaces it
      const msg = $("#tle-tree-msg");
      if (msg) { msg.textContent = t; msg.classList.toggle("tl-msg--info", !!info); }
    };
    const found = findPeople(ed.chars, text, ed.idx);
    if (found.length > 1) return say(`More than one character is called “${text}” — pick one from the suggestions (the entries with the fandom in brackets).`);
    let id, created = false;
    if (found.length === 1) id = found[0].id;
    else {
      id = pendingByName(text);
      if (!id) { id = generateId(); ed.pending.set(id, text); created = true; }
    }
    if (id === ed.c.id) return say("A character can’t be their own relative.");
    if (ed.tree[role].includes(id)) return say(`${text} is already listed here.`);
    ed.tree[role].push(id);
    renderEdTree();
    if (created) say(`“${text}” will be created as a new character when you save this point.`, true);
    $(`[data-tl-input="${role}"]`, $("#tle-tree-body"))?.focus();
  }

  // ── relationships section ──────────────────────────────────────────────
  function onRelToggle() {
    ed.relOn = $("#tle-rel-on").checked;
    $("#tle-rel-body").style.display = ed.relOn ? "" : "none";
    if (ed.relOn && !ed.relFilled) {
      ed.relFilled = true;
      inherited().relationships.forEach(r => addRelRow(r));
    }
  }

  function addRelRow(rel) {
    rel = rel || {};
    const tbody = $("#tle-rel-rows");
    if (!tbody) return;
    const person = rel.charId ? ed.chars.find(c => c.id === rel.charId) : null;
    const label = person ? ed.idx.labelOf.get(person.id) : (rel.name || "");
    const tr = document.createElement("tr");
    tr.className = "tl-rel-row";
    tr.dataset.charId = person ? person.id : "";
    tr.dataset.origLabel = label;
    tr.dataset.canon = rel.canon || "";      // not editable here, but kept as it was
    tr.dataset.link = rel.link || "";
    tr.innerHTML = `
      <td><input type="text" class="tl-r-name" list="tl-people-list" placeholder="Name (new names create a character)" autocomplete="off" value="${escHtml(label)}" /></td>
      <td><input type="text" class="tl-r-type" placeholder="e.g. best friend, rival" value="${escHtml(rel.type || "")}" /></td>
      <td><textarea class="tl-r-desc" rows="2" placeholder="Short description…">${escHtml(rel.description || "")}</textarea></td>
      <td><button type="button" class="rm-rel-row" title="Remove">✕</button></td>`;
    tr.querySelector(".rm-rel-row").addEventListener("click", () => tr.remove());
    tbody.appendChild(tr);
  }

  // ── save / delete ──────────────────────────────────────────────────────
  async function savePoint(e) {
    e.preventDefault();
    if (!ed) return;

    const n = Number(val("tle-n"));
    if (!(n > 0)) { alert("Enter how far from now this point is — a number above 0 (for example 3 years, 6 months or 10 days)."); $("#tle-n").focus(); return; }
    const image = val("tle-image");
    if (image && !cleanUrl(image)) { alert("That picture URL isn’t allowed."); return; }

    // relationships
    let relationships = null;
    if (ed.relOn) {
      const rows = Array.from(document.querySelectorAll("#tle-rel-rows .tl-rel-row")).map(tr => ({
        tr,
        name: (tr.querySelector(".tl-r-name")?.value || "").trim(),
        type: (tr.querySelector(".tl-r-type")?.value || "").trim(),
        description: (tr.querySelector(".tl-r-desc")?.value || "").trim(),
      })).filter(r => r.name || r.type || r.description);
      if (rows.some(r => !r.name)) { alert("Every relationship needs a name — fill in the Name column (or remove the row)."); return; }
      const ambiguous = [];
      rows.forEach(r => {
        const prev = r.tr.dataset.charId ? ed.chars.find(c => c.id === r.tr.dataset.charId) : null;
        if (prev && r.name === r.tr.dataset.origLabel) { r.person = prev; return; }
        const found = findPeople(ed.chars, r.name, ed.idx);
        if (found.length === 1) r.person = found[0];
        else if (found.length > 1) ambiguous.push(r.name);
        else {                                   // nobody by that name yet: becomes a new character on save
          let id = pendingByName(r.name);
          if (!id) { id = generateId(); ed.pending.set(id, r.name); }
          r.person = { id, name: r.name };
        }
      });
      if (ambiguous.length) {
        alert(`More than one character is called: ${[...new Set(ambiguous)].join(", ")}.\nPick one from the suggestions (the entries with the fandom in brackets).`);
        return;
      }
      if (rows.some(r => r.person && r.person.id === ed.c.id)) { alert("A character can’t have a relationship with themselves."); return; }
      relationships = rows.map(r => ({
        charId: r.person ? r.person.id : null,
        name: r.person ? r.person.name : r.name,
        type: r.type,
        canon: r.tr.dataset.canon || "",
        link: r.tr.dataset.link || "",
        description: r.description,
      }));
    }

    const chars = loadChars();
    const c = chars.find(x => x.id === ed.c.id);
    if (!c) { alert("Couldn’t find this character in storage. Try reloading the page."); return; }
    const list = Array.isArray(c.timeline) ? c.timeline : [];
    const existing = ed.id ? list.find(p => p.id === ed.id) : null;
    const now = new Date().toISOString();

    // Create the new characters (mini profiles, like the Relationships editor does) that this point uses.
    const usedIds = new Set([...(ed.treeOn && ed.tree ? [...ed.tree.parents, ...ed.tree.partners, ...ed.tree.children] : []),
                             ...(relationships || []).map(r => r.charId).filter(Boolean)]);
    ed.pending.forEach((name, id) => {
      if (usedIds.has(id) && !chars.some(x => x.id === id)) chars.push(makeMini(name, c, id));
    });
    const point = {
      id: existing ? existing.id : generateId(),
      dir: val("tle-dir") === "future" ? "future" : "past",
      n,
      unit: ["days", "months", "years"].includes(val("tle-unit")) ? val("tle-unit") : "years",
      label: val("tle-label"),
      name: val("tle-name"),
      pronouns: val("tle-pronouns"),
      age: val("tle-age"),
      image,
      note: ($("#tle-note").value || "").trim(),
      tree: ed.treeOn && ed.tree ? clone(ed.tree) : null,
      relationships,
      createdAt: existing ? (existing.createdAt || now) : now,
      updatedAt: now,
    };
    c.timeline = existing ? list.map(p => (p.id === existing.id ? point : p)) : [...list, point];
    c.updatedAt = now;

    // Persist first (saveCharacters writes localStorage synchronously), then update the UI.
    const saving = saveCharacters(chars);
    closeEditor();
    goTo(point.id);
    const ok = await saving;
    if (!ok) alert("The timeline point couldn’t be synced to GitHub. It is saved on this device — check the sync icon and try again.");
  }

  async function deletePoint(id, fromEditor) {
    const chars = loadChars();
    const c = chars.find(x => x.id === charId());
    if (!c) return;
    const p = pointsOf(c).find(x => x.id === id);
    if (!p) return;
    if (!confirm(`Delete the timeline point “${titleOf(p)}”? This cannot be undone.`)) return;
    c.timeline = (c.timeline || []).filter(x => x.id !== id);
    c.updatedAt = new Date().toISOString();
    openNotes.delete(id);
    const saving = saveCharacters(chars);
    if (fromEditor) closeEditor();
    if (activeId === id) activeId = null;
    document.body.classList.toggle("tl-viewing", !!activeId);
    renderViewState(c);
    renderAll(c);
    afterTreeRender();
    const ok = await saving;
    if (!ok) alert("The point was removed on this device, but syncing to GitHub failed — it may reappear after a refresh.");
  }

  // ── entry point used by script.js ──────────────────────────────────────
  function render(character) {
    renderAll(character);
    afterTreeRender();
  }

  window.TL = {
    render, viewChar, viewChars, blockEdit, afterTreeRender, goTo,
    isViewing: () => !!activeId,
    // exposed for tests / console debugging
    _resolve: resolve, _sorted: sortedPoints, _autoLabel: autoLabel,
  };
})();

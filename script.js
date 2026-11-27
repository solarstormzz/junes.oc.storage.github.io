// ══════════════════════════════════════════════════════════════════════
// GITHUB GIST SYNC
// ══════════════════════════════════════════════════════════════════════

const STORAGE_TOKEN = "oc_gh_token";
const STORAGE_GIST  = "oc_gh_gist";
const STORAGE_LOCAL = "oc_characters";
const GIST_FILENAME = "characters.json";

function getCreds() {
  return {
    token:  localStorage.getItem(STORAGE_TOKEN) || "",
    gistId: localStorage.getItem(STORAGE_GIST)  || "",
  };
}

function isConnected() {
  const { token, gistId } = getCreds();
  return !!(token && gistId);
}

async function gistGet() {
  const { token, gistId } = getCreds();
  const res = await fetch(`https://api.github.com/gists/${gistId}`, {
    headers: { Authorization: `token ${token}`, Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${res.statusText}`);
  const data = await res.json();
  const raw  = data.files?.[GIST_FILENAME]?.content;
  if (!raw) throw new Error(`File "${GIST_FILENAME}" not found in Gist.`);
  return JSON.parse(raw);
}

async function gistPut(characters) {
  const { token, gistId } = getCreds();
  const res = await fetch(`https://api.github.com/gists/${gistId}`, {
    method: "PATCH",
    headers: {
      Authorization: `token ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ files: { [GIST_FILENAME]: { content: JSON.stringify(characters, null, 2) } } }),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${res.statusText}`);
}

function setStatus(state, message) {
  const el = document.getElementById("sync-status");
  if (!el) return;
  el.className = "sync-status";
  if (state === "syncing") { el.classList.add("sync-syncing"); el.title = "Syncing with GitHub…"; }
  if (state === "ok")      { el.classList.add("sync-ok");      el.title = message || "Synced with GitHub"; }
  if (state === "error")   { el.classList.add("sync-error");   el.title = message || "Sync failed"; }
  if (state === "off")     { el.title = "Not connected to GitHub"; }
}

function getCharacters() {
  return JSON.parse(localStorage.getItem(STORAGE_LOCAL) || "[]");
}

async function loadFromGist() {
  setStatus("syncing");
  try {
    const characters = await gistGet();
    const migrated = migrateToIds(characters);
    localStorage.setItem(STORAGE_LOCAL, JSON.stringify(characters));
    setStatus("ok");
    // Old name-based data was converted: write the converted version back to the Gist too.
    if (migrated) await saveCharacters(characters);
    return characters;
  } catch (err) {
    setStatus("error", err.message);
    console.error("Gist load error:", err);
    return getCharacters();
  }
}

async function saveCharacters(list) {
  let localOk = true;
  try {
    localStorage.setItem(STORAGE_LOCAL, JSON.stringify(list));
  } catch (err) {
    localOk = false;
    console.error("localStorage save error:", err);
  }
  if (!isConnected()) return localOk;
  setStatus("syncing");
  try {
    await gistPut(list);
    const now = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    setStatus("ok", `Last synced ${now}`);
    return true;
  } catch (err) {
    setStatus("error", err.message);
    console.error("Gist save error:", err);
    return false;
  }
}

// ══════════════════════════════════════════════════════════════════════
// CHARACTER IDS
// Everything that points at another character (relationships, family trees,
// gallery tags, story tags) stores that character's `id`. Names are only used
// for display and for typing — they are resolved to an id when you save.
// ══════════════════════════════════════════════════════════════════════

function normName(n) { return (n || "").toLowerCase().trim(); }

// Display labels. Normally the name; if two characters share a name the fandom is
// added in brackets, and if that still clashes a short id tail is appended.
function buildPeopleIndex(chars) {
  const byName = new Map();
  chars.forEach(c => {
    const k = normName(c.name);
    if (!k) return;
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(c);
  });
  const clean = s => String(s).replace(/,/g, " ").replace(/\s+/g, " ").trim();
  const labelOf = new Map();
  chars.forEach(c => {
    let label = clean(c.name || "Unnamed");
    if ((byName.get(normName(c.name)) || []).length > 1) label += ` (${clean(c.fandom || "no fandom")})`;
    labelOf.set(c.id, label);
  });
  const counts = new Map();
  chars.forEach(c => { const l = normName(labelOf.get(c.id)); counts.set(l, (counts.get(l) || 0) + 1); });
  chars.forEach(c => {
    if (counts.get(normName(labelOf.get(c.id))) > 1) labelOf.set(c.id, labelOf.get(c.id) + " #" + String(c.id).slice(-4));
  });
  const byLabel = new Map();
  chars.forEach(c => {
    const l = normName(labelOf.get(c.id));
    if (!byLabel.has(l)) byLabel.set(l, []);
    byLabel.get(l).push(c);
  });
  return { byName, byLabel, labelOf };
}

// Typed text -> matching characters. A label match (unique) wins, otherwise a name match.
// 0 results = unknown, 1 = resolved, 2+ = ambiguous.
function findPeople(chars, text, idx) {
  idx = idx || buildPeopleIndex(chars);
  const k = normName(text);
  if (!k) return [];
  const byLabel = idx.byLabel.get(k);
  if (byLabel && byLabel.length === 1) return byLabel;
  return idx.byName.get(k) || [];
}

function resolveTagText(text, chars, ownerId) {
  const idx = buildPeopleIndex(chars);
  const ids = [], unknown = [], ambiguous = [];
  (text || "").split(",").map(t => t.trim()).filter(Boolean).forEach(t => {
    const found = findPeople(chars, t, idx);
    if (found.length === 1) {
      if (found[0].id !== ownerId && !ids.includes(found[0].id)) ids.push(found[0].id);
    } else if (found.length > 1) ambiguous.push(t);
    else unknown.push(t);
  });
  return { ids, unknown, ambiguous };
}

function tagProblems(r) {
  const out = [];
  if (r.unknown.length)   out.push(`No character called: ${r.unknown.join(", ")}.`);
  if (r.ambiguous.length) out.push(`More than one character is called: ${r.ambiguous.join(", ")} — pick one from the suggestions (the entries with the fandom in brackets).`);
  return out.join("\n");
}

// Tags as editable text: current names of the tagged ids, plus any legacy names that
// could not be matched to a character (they stay visible so you can fix them).
function tagsToText(item, chars) {
  chars = chars || getCharacters();
  const idx = buildPeopleIndex(chars);
  const names = (item?.characterIds || []).map(id => idx.labelOf.get(id)).filter(Boolean);
  return [...names, ...(item?.unresolvedTags || [])].join(", ");
}

function peopleOptionsHtml(chars, excludeId) {
  const idx = buildPeopleIndex(chars);
  return chars.filter(c => c.id !== excludeId && c.name)
    .map(c => `<option value="${escHtml(idx.labelOf.get(c.id))}">`).join("");
}

function ensureDatalist(id, html) {
  let dl = document.getElementById(id);
  if (!dl) { dl = document.createElement("datalist"); dl.id = id; document.body.appendChild(dl); }
  dl.innerHTML = html;
}

function makeMini(name, from, id) {
  const now = new Date().toISOString();
  return {
    id: id || generateId(), mini: true, idLinks: true, name: String(name).trim(),
    fandom: from?.fandom || "", pronouns: "", age: "", birthday: "", heritage: "", occupation: "",
    appearance: "", overview: "", background: "", history: "", nicknames: "",
    refImage: "", titleImage: "", refImages: [], links: {}, customLinks: [],
    gallery: [], otherArt: [], relationships: [], treeData: {}, details: [], stories: [],
    createdAt: now, updatedAt: now,
  };
}

// Deterministic id for minis created by the migration, so two devices migrating the
// same old data end up with the same ids instead of duplicate minis.
function stableMiniId(name) {
  const s = normName(name);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return "m" + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// One-time, idempotent conversion of name-based data to id-based data.
// Characters that were converted carry `idLinks: true`. Returns true if anything changed.
function migrateToIds(chars) {
  const pending = chars.filter(c => !c.idLinks);
  if (!pending.length) return false;

  const byName = new Map();
  chars.forEach(c => {
    const k = normName(c.name);
    if (!k) return;
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(c);
  });
  const lookup = name => {
    const list = byName.get(normName(name)) || [];
    return list.find(c => !c.mini) || list[0] || null;
  };
  // Existing character by that name, otherwise a (hidden) mini profile so the link has a target.
  const ensure = (name, from) => {
    const hit = lookup(name);
    if (hit) return hit.id;
    const mini = makeMini(name, from, stableMiniId(name));
    chars.push(mini);
    byName.set(normName(name), [mini]);
    return mini.id;
  };

  pending.forEach(c => {
    c.relationships = (c.relationships || []).map(r => {
      const id = r.name ? ensure(r.name, c) : null;
      return { ...r, charId: id && id !== c.id ? id : null };
    });

    const oldTree = c.treeData && typeof c.treeData === "object" ? c.treeData : {};
    const newTree = {};
    const toId = n => (normName(n) === normName(c.name) ? c.id : ensure(n, c));
    Object.entries(oldTree).forEach(([k, v]) => {
      if (!v || typeof v !== "object" || Array.isArray(v)) return;
      const kid = toId(k);
      const node = newTree[kid] || (newTree[kid] = { parents: [], partners: [], children: [] });
      ["parents", "partners", "children"].forEach(role => {
        (Array.isArray(v[role]) ? v[role] : []).forEach(n => {
          const id = toId(n);
          if (id !== kid && !node[role].includes(id)) node[role].push(id);
        });
      });
    });
    c.treeData = newTree;

    const convertTags = list => (list || []).forEach(x => {
      if (x.characterIds) return;
      const ids = [], unresolved = [];
      (x.characters || "").split(",").map(t => t.trim()).filter(Boolean).forEach(t => {
        const m = lookup(t);
        if (m) { if (m.id !== c.id && !ids.includes(m.id)) ids.push(m.id); }
        else unresolved.push(t);
      });
      x.characterIds = ids;
      if (unresolved.length) x.unresolvedTags = unresolved;
      delete x.characters;
    });
    convertTags(c.gallery);
    convertTags(c.stories);

    c.idLinks = true;
  });
  return true;
}

function ensureMigrated() {
  const chars = getCharacters();
  if (migrateToIds(chars)) saveCharacters(chars);
}

// Call after removing a character: nothing may keep pointing at a missing id.
// Relationship rows keep their text (as a plain, unlinked name); trees and tags just drop it.
function purgeCharId(chars, id, deletedName) {
  const roles = ["parents", "partners", "children"];
  chars.forEach(c => {
    (c.relationships || []).forEach(r => {
      if (r.charId === id) { r.charId = null; r.name = deletedName || r.name || ""; }
    });
    [...(c.gallery || []), ...(c.stories || [])].forEach(x => {
      if (x.characterIds) x.characterIds = x.characterIds.filter(i => i !== id);
    });
    if (Array.isArray(c.treeCollapsed)) c.treeCollapsed = c.treeCollapsed.filter(k => !k.startsWith(id + "|"));
    // timeline points keep their own relationship / family snapshots
    (c.timeline || []).forEach(p => {
      (p.relationships || []).forEach(r => {
        if (r.charId === id) { r.charId = null; r.name = deletedName || r.name || ""; }
      });
      if (p.tree) roles.forEach(r => { p.tree[r] = (p.tree[r] || []).filter(i => i !== id); });
    });
    if (c.treeData && typeof c.treeData === "object") {
      delete c.treeData[id];
      Object.values(c.treeData).forEach(nd => roles.forEach(r => { nd[r] = (nd[r] || []).filter(i => i !== id); }));
    }
  });
}

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ══════════════════════════════════════════════════════════════════════
// SETUP MODAL
// ══════════════════════════════════════════════════════════════════════

function openSetup() {
  const overlay = document.getElementById("setup-overlay");
  if (!overlay) return;
  const { token, gistId } = getCreds();
  const tokenEl = document.getElementById("setup-token");
  const gistEl  = document.getElementById("setup-gist");
  if (tokenEl) tokenEl.value = token;
  if (gistEl)  gistEl.value  = gistId;
  clearSetupError();
  refreshBackupUI();
  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeSetup() {
  document.getElementById("setup-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
}

function showSetupError(msg) {
  const el = document.getElementById("setup-error");
  if (!el) return;
  el.textContent = msg;
  el.style.display = "block";
}

function clearSetupError() {
  const el = document.getElementById("setup-error");
  if (el) el.style.display = "none";
}

async function handleSetupSave() {
  const token  = document.getElementById("setup-token")?.value.trim();
  const gistId = document.getElementById("setup-gist")?.value.trim();
  clearSetupError();
  if (!token)  { showSetupError("Please enter your Personal Access Token."); return; }
  if (!gistId) { showSetupError("Please enter your Gist ID."); return; }
  const btn = document.getElementById("setup-save");
  if (btn) { btn.textContent = "Connecting…"; btn.disabled = true; }
  try {
    const res = await fetch(`https://api.github.com/gists/${gistId}`, {
      headers: { Authorization: `token ${token}`, Accept: "application/vnd.github+json" },
    });
    if (res.status === 401) throw new Error("Invalid token — check it hasn't expired and has the gist scope.");
    if (res.status === 404) throw new Error("Gist not found — double-check the ID from the URL.");
    if (!res.ok) throw new Error(`GitHub error ${res.status}: ${res.statusText}`);
    const data = await res.json();
    if (!data.files?.[GIST_FILENAME]) {
      throw new Error(`No file named "${GIST_FILENAME}" in that Gist. Make sure the filename is exactly characters.json`);
    }
    localStorage.setItem(STORAGE_TOKEN, token);
    localStorage.setItem(STORAGE_GIST,  gistId);
    closeSetup();
    await loadFromGist();
    const grid = document.getElementById("char-sections-container");
    if (grid) renderIndexSections(grid);
    updateSettingsBtnStyle();
  } catch (err) {
    showSetupError(err.message);
  } finally {
    if (btn) { btn.textContent = "Connect & Sync"; btn.disabled = false; }
  }
}

function handleSetupClear() {
  if (!confirm("Disconnect GitHub sync? Your locally cached characters stay, but won't sync to GitHub until you reconnect.")) return;
  localStorage.removeItem(STORAGE_TOKEN);
  localStorage.removeItem(STORAGE_GIST);
  setStatus("off");
  updateSettingsBtnStyle();
  closeSetup();
}

function updateSettingsBtnStyle() {
  const btn = document.getElementById("nav-settings-btn");
  if (!btn) return;
  if (isConnected()) {
    btn.title = "GitHub Sync: connected";
    btn.classList.add("settings-connected");
  } else {
    btn.title = "Set up GitHub Sync";
    btn.classList.remove("settings-connected");
  }
}

// ══════════════════════════════════════════════════════════════════════
// BACKUP — export / import
// ══════════════════════════════════════════════════════════════════════

const STORAGE_PREIMPORT = "oc_pre_import_backup";   // safety copy so an import can be undone
const BACKUP_FORMAT     = "characters-backup";
const MAX_BACKUP_BYTES  = 25 * 1024 * 1024;

let _pendingImport = null;   // { fileName, incoming, skipped, plan }

function plural(n, word) { return `${n} ${word}${n === 1 ? "" : "s"}`; }

function backupFileName() {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  return `characters-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.json`;
}

function setBackupMsg(text, isError) {
  const el = document.getElementById("backup-msg");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("backup-msg--error", !!isError);
}

// Everything in the file is rendered through escHtml, but links are put into href/src,
// so refuse script-ish URLs coming from an imported file.
const UNSAFE_URL = /^\s*(javascript|vbscript|data:text\/html)/i;
const cleanUrl = u => (typeof u === "string" && !UNSAFE_URL.test(u)) ? u : "";

function normalizeTimeline(list) {
  if (!Array.isArray(list)) return [];
  const roles = ["parents", "partners", "children"];
  return list.filter(p => p && typeof p === "object" && !Array.isArray(p)).map(p => {
    const q = { ...p };
    q.id = (typeof q.id === "string" && q.id.trim()) ? q.id : generateId();
    q.dir = q.dir === "future" ? "future" : "past";
    q.unit = ["days", "months", "years"].includes(q.unit) ? q.unit : "years";
    q.n = Number.isFinite(Number(q.n)) && Number(q.n) > 0 ? Number(q.n) : 1;
    q.image = cleanUrl(q.image);
    ["label", "name", "pronouns", "age", "note"].forEach(k => { q[k] = typeof q[k] === "string" ? q[k] : ""; });
    if (q.tree && typeof q.tree === "object" && !Array.isArray(q.tree)) {
      q.tree = { ...q.tree };
      roles.forEach(r => { q.tree[r] = Array.isArray(q.tree[r]) ? q.tree[r].filter(x => typeof x === "string") : []; });
    } else q.tree = null;
    q.relationships = Array.isArray(q.relationships)
      ? q.relationships.filter(x => x && typeof x === "object").map(x => ({ ...x, link: cleanUrl(x.link) }))
      : null;
    return q;
  });
}

function normalizeImported(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (typeof raw.name !== "string" || !raw.name.trim()) return null;
  const c = { ...raw };
  c.id = (typeof c.id === "string" && c.id.trim()) ? c.id : generateId();
  ["gallery", "otherArt", "relationships", "details", "stories", "customLinks", "refImages"].forEach(k => {
    if (!Array.isArray(c[k])) c[k] = [];
  });
  if (!c.treeData || typeof c.treeData !== "object" || Array.isArray(c.treeData)) c.treeData = {};
  if (!c.links || typeof c.links !== "object" || Array.isArray(c.links)) c.links = {};
  if (c.treeCollapsed !== undefined && !Array.isArray(c.treeCollapsed)) delete c.treeCollapsed;
  if (c.deceased !== undefined && typeof c.deceased !== "boolean") c.deceased = !!c.deceased;

  c.refImage   = cleanUrl(c.refImage);
  c.titleImage = cleanUrl(c.titleImage);
  Object.keys(c.links).forEach(k => { c.links[k] = cleanUrl(c.links[k]); });
  const objs = arr => arr.filter(x => x && typeof x === "object");
  c.refImages     = objs(c.refImages).map(x => ({ ...x, src: cleanUrl(x.src) }));
  c.gallery       = objs(c.gallery).map(x => ({ ...x, src: cleanUrl(x.src) }));
  c.otherArt      = objs(c.otherArt).map(x => ({ ...x, src: cleanUrl(x.src) }));
  c.customLinks   = objs(c.customLinks).map(x => ({ ...x, url: cleanUrl(x.url) }));
  c.relationships = objs(c.relationships).map(x => ({ ...x, link: cleanUrl(x.link) }));
  c.details       = objs(c.details);
  c.stories       = objs(c.stories);
  if (c.timeline !== undefined) c.timeline = normalizeTimeline(c.timeline);
  if (c.timelineNow !== undefined) {
    const y = c.timelineNow && typeof c.timelineNow.year === "string" ? c.timelineNow.year.trim() : "";
    if (y) c.timelineNow = { year: y }; else delete c.timelineNow;
  }
  [...c.gallery, ...c.stories].forEach(x => { if (x.characterIds && !Array.isArray(x.characterIds)) delete x.characterIds; });
  return c;
}

function parseBackupText(text) {
  let data;
  try { data = JSON.parse(text); }
  catch (_) { throw new Error("That file isn't valid JSON."); }
  const list = Array.isArray(data) ? data
             : (data && Array.isArray(data.characters)) ? data.characters
             : null;
  if (!list) throw new Error("That doesn't look like a character backup (no characters list found).");
  const byId = new Map();
  let skipped = 0;
  list.forEach(raw => {
    const c = normalizeImported(raw);
    if (!c) { skipped++; return; }
    byId.set(c.id, c);                 // same id twice in the file: the later one wins
  });
  return { incoming: [...byId.values()], skipped };
}

// Merge: add what's new, replace an existing character only when the file's copy is newer.
function planMerge(incoming, current) {
  const merged = current.slice();
  const idx = new Map(current.map((c, i) => [c.id, i]));
  const plan = { added: 0, updated: 0, same: 0, keptLocal: 0, merged };
  incoming.forEach(inc => {
    if (!idx.has(inc.id)) { merged.push(inc); plan.added++; return; }
    const i = idx.get(inc.id), cur = merged[i];
    const a = cur.updatedAt || "", b = inc.updatedAt || "";
    if (b > a) { merged[i] = inc; plan.updated++; }
    else if (JSON.stringify(inc) === JSON.stringify(cur)) plan.same++;
    else plan.keptLocal++;
  });
  return plan;
}

function exportBackup() {
  const characters = getCharacters();
  const payload = {
    format: BACKUP_FORMAT, version: 1,
    exportedAt: new Date().toISOString(),
    count: characters.length,
    characters,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url  = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = backupFileName();
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  setBackupMsg(`Downloaded ${plural(characters.length, "character")}.`);
}

function showImportPanel() {
  const panel = document.getElementById("backup-import-panel");
  if (!panel || !_pendingImport) return;
  const { fileName, incoming, skipped, plan } = _pendingImport;
  const current = getCharacters();
  const incomingIds = new Set(incoming.map(c => c.id));
  const wouldRemove = current.filter(c => !incomingIds.has(c.id)).length;
  const bits = [];
  if (plan.added)     bits.push(`${plural(plan.added, "new character")} added`);
  if (plan.updated)   bits.push(`${plural(plan.updated, "character")} updated (the file's copy is newer)`);
  if (plan.keptLocal) bits.push(`${plural(plan.keptLocal, "character")} kept as they are here (your copy is newer or equal)`);
  if (plan.same)      bits.push(`${plural(plan.same, "character")} already identical`);
  panel.innerHTML = `
    <p class="backup-import-head"><strong>${escHtml(fileName)}</strong> contains ${plural(incoming.length, "character")}${
      skipped ? ` <span class="backup-muted">(${plural(skipped, "unreadable entry")} skipped)</span>` : ""}.</p>
    <ul class="backup-list">
      <li><strong>Merge</strong>: ${bits.length ? bits.join(", ") : "nothing would change"}.</li>
      <li><strong>Replace</strong>: your characters become exactly the file's${
        wouldRemove ? `, so ${plural(wouldRemove, "character")} that aren't in the file would be removed` : ""}.</li>
    </ul>
    <div class="backup-actions">
      <button type="button" id="import-merge" class="editor-btn-save backup-btn">Merge</button>
      <button type="button" id="import-replace" class="editor-btn-delete backup-btn">Replace everything</button>
      <button type="button" id="import-cancel" class="editor-btn-cancel backup-btn">Cancel</button>
    </div>
    <p class="backup-muted">A copy of your current characters is kept, so you can undo the import.</p>`;
  panel.style.display = "";
  panel.querySelector("#import-merge").addEventListener("click",   () => applyImport("merge"));
  panel.querySelector("#import-replace").addEventListener("click", () => applyImport("replace"));
  panel.querySelector("#import-cancel").addEventListener("click",  cancelImport);
}

function cancelImport() {
  _pendingImport = null;
  const panel = document.getElementById("backup-import-panel");
  if (panel) { panel.style.display = "none"; panel.innerHTML = ""; }
}

async function handleBackupFile(file) {
  cancelImport();
  setBackupMsg("");
  if (!file) return;
  if (file.size > MAX_BACKUP_BYTES) { setBackupMsg("That file is too large to be a character backup.", true); return; }
  try {
    const { incoming, skipped } = parseBackupText(await file.text());
    if (!incoming.length) { setBackupMsg("No readable characters found in that file.", true); return; }
    _pendingImport = { fileName: file.name, incoming, skipped, plan: planMerge(incoming, getCharacters()) };
    showImportPanel();
  } catch (err) {
    setBackupMsg(err.message || "Couldn't read that file.", true);
  }
}

async function applyImport(mode) {
  const p = _pendingImport;
  if (!p) return;
  const current = getCharacters();

  let savedCopy = true;
  try {
    localStorage.setItem(STORAGE_PREIMPORT, JSON.stringify({ savedAt: new Date().toISOString(), characters: current }));
  } catch (_) { savedCopy = false; }
  if (!savedCopy && mode === "replace" &&
      !confirm("There isn't room to keep an undo copy of your current characters. Replace them anyway?")) return;

  const next = mode === "replace" ? p.incoming : planMerge(p.incoming, current).merged;
  migrateToIds(next);   // a backup made before IDs existed is converted here
  const ok = await saveCharacters(next);
  cancelImport();
  const container = document.getElementById("char-sections-container");
  if (container) renderIndexSections(container);
  refreshBackupUI();
  setBackupMsg(
    `${mode === "replace" ? "Replaced with" : "Merged in"} ${plural(p.incoming.length, "character")}. ` +
    `You now have ${plural(next.length, "character")}.` +
    (ok ? "" : " Saved here, but syncing to GitHub failed — check the sync icon."),
    !ok);
}

async function undoImport() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_PREIMPORT) || "null"); } catch (_) {}
  if (!saved || !Array.isArray(saved.characters)) { refreshBackupUI(); return; }
  if (!confirm(`Restore the ${plural(saved.characters.length, "character")} you had before the last import?`)) return;
  const ok = await saveCharacters(saved.characters);
  try { localStorage.removeItem(STORAGE_PREIMPORT); } catch (_) {}
  const container = document.getElementById("char-sections-container");
  if (container) renderIndexSections(container);
  refreshBackupUI();
  setBackupMsg(`Restored ${plural(saved.characters.length, "character")}.` +
    (ok ? "" : " Saved here, but syncing to GitHub failed — check the sync icon."), !ok);
}

function refreshBackupUI() {
  const btn = document.getElementById("backup-undo");
  if (!btn) return;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_PREIMPORT) || "null"); } catch (_) {}
  if (saved && Array.isArray(saved.characters)) {
    const when = saved.savedAt ? new Date(saved.savedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
    btn.textContent = `Undo last import${when ? ` (restores the ${plural(saved.characters.length, "character")} from ${when})` : ""}`;
    btn.style.display = "";
  } else {
    btn.style.display = "none";
  }
}

function wireBackupUI() {
  document.getElementById("backup-export")?.addEventListener("click", exportBackup);
  const fileInput = document.getElementById("backup-file");
  document.getElementById("backup-import-btn")?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", async () => {
    const f = fileInput.files && fileInput.files[0];
    await handleBackupFile(f);
    fileInput.value = "";            // lets you pick the same file again
  });
  document.getElementById("backup-undo")?.addEventListener("click", undoImport);
  refreshBackupUI();
}


// ══════════════════════════════════════════════════════════════════════
// CHARACTER PAGE
// ══════════════════════════════════════════════════════════════════════

let _charPageWired = false;

function loadCharacterPage() {
  if (!document.getElementById("char-name")) return;

  const id         = new URLSearchParams(window.location.search).get("id");
  const characters = getCharacters();
  const character  = characters.find(c => c.id === id);

  if (!character) {
    const sheet = document.querySelector(".char-sheet");
    if (sheet) sheet.innerHTML = "<p style='padding:2rem'>Character not found.</p>";
    return;
  }

  setText("char-fandom",     character.fandom);
  setText("char-birthday",   character.birthday);
  setText("char-heritage",   character.heritage);
  setText("char-occupation", character.occupation);
  const statusRow = document.getElementById("char-status-row");
  if (statusRow) statusRow.style.display = character.deceased ? "" : "none";
  setFormattedText("char-appearance", character.appearance);

  renderAllLinks(character.links || {}, character.customLinks || []);
  renderBackgroundHistory(character.background, character.history);
  setFormattedText("char-overview", character.overview);

  // name / pronouns / age / ref image / relationships / tree: shown as of the timeline's current
  // moment (the real profile when the timeline is on "Now")
  renderViewState(character);
  try { window.TL && window.TL.render && window.TL.render(character); } catch (err) { console.error("timeline:", err); }

  renderGallery(character.gallery || [], id);
  renderOtherArt(character.otherArt || []);
  document.title = (character.name || "Character") + " — Character Sheet";

  renderDetails(character.details || [], character, id);

  // loadCharacterPage() runs again after every edit — only attach listeners the first time,
  // otherwise every click fires multiple times.
  if (_charPageWired) return;
  _charPageWired = true;
  initOverviewTabs(id);

  document.getElementById("char-page-edit-btn")
    ?.addEventListener("click", () => openCharPageEditor(id));
  document.getElementById("edit-relationships-btn")
    ?.addEventListener("click", () => openRelationshipEditor(id));
  document.getElementById("edit-details-btn")
    ?.addEventListener("click", () => openDetailsEditor(id));
  document.getElementById("edit-overview-btn")
    ?.addEventListener("click", () => openOverviewEditor(id));
  document.getElementById("gallery-edit-btn")
    ?.addEventListener("click", () => openGalleryEditor(id));
  document.getElementById("gallery-add-btn")
    ?.addEventListener("click", () => openGalleryEditor(id, true));
  document.getElementById("otherart-edit-btn")
    ?.addEventListener("click", () => openOtherArtEditor(id));
  document.getElementById("otherart-add-btn")
    ?.addEventListener("click", () => openOtherArtEditor(id, true));

  // Arrived from "Make full profile" — open the full editor straight away
  if (new URLSearchParams(window.location.search).get("edit") === "1") {
    const url = new URL(window.location.href);
    url.searchParams.delete("edit");
    window.history.replaceState({}, "", url.toString());
    openCharPageEditor(id);
  }
}

// The parts of the page that the timeline can change. `character` is the real, saved profile;
// when the timeline previews another moment, a throw-away copy is shown instead.
let _lastViewKey = "now";
function renderViewState(character) {
  let view = character;
  try { view = (window.TL && window.TL.viewChar && window.TL.viewChar(character)) || character; }
  catch (err) { console.error("timeline:", err); }
  const key = view._tlKey || "now";
  if (key !== _lastViewKey) { _lastViewKey = key; _refIdx = 0; }
  setText("char-name",     view.name);
  setText("char-pronouns", view.pronouns);
  setText("char-age",      view.age);
  renderRefCarousel(view);
  renderRelationships(view.relationships || [], character.id);
  if (document.getElementById("tree-svg")) {
    if (!_treeEditMode) showTreeDefaultSidebar(character.id);
    redrawTree(character.id);
  }
}

// ══════════════════════════════════════════════════════════════════════
// REF SHEET CAROUSEL
// ══════════════════════════════════════════════════════════════════════

let _refSheets = [];
let _refIdx = 0;
let _refWired = false;

function getRefSheets(character) {
  const sheets = [];
  if (character.refImage) sheets.push({ src: character.refImage, label: "" });
  (character.refImages || []).forEach(r => { if (r && r.src) sheets.push({ src: r.src, label: r.label || "" }); });
  return sheets;
}

function showRefSheet(idx) {
  const wrap = document.querySelector(".char-ref-wrap");
  const img  = document.querySelector(".char-ref");
  if (!wrap || !img || !_refSheets.length) return;
  const n = _refSheets.length;
  _refIdx = ((idx % n) + n) % n;
  const sheet = _refSheets[_refIdx];
  img.src = sheet.src;
  img.alt = sheet.label || `Character reference sheet ${_refIdx + 1}`;
  const label = wrap.querySelector(".ref-caption-label");
  if (label) label.textContent = (sheet.label ? sheet.label + " · " : "") + `${_refIdx + 1} / ${n}`;
  wrap.querySelectorAll(".ref-dot").forEach((d, i) => d.classList.toggle("active", i === _refIdx));
}

function renderRefCarousel(character) {
  const wrap = document.querySelector(".char-ref-wrap");
  const img  = document.querySelector(".char-ref");
  if (!wrap || !img) return;

  _refSheets = getRefSheets(character);
  if (!_refSheets.length) { wrap.style.display = "none"; return; }

  if (!wrap.querySelector(".ref-nav-prev")) {
    wrap.insertAdjacentHTML("beforeend", `
      <button type="button" class="ref-nav-btn ref-nav-prev" aria-label="Previous reference sheet">‹</button>
      <button type="button" class="ref-nav-btn ref-nav-next" aria-label="Next reference sheet">›</button>
      <div class="ref-caption"><span class="ref-caption-label"></span><span class="ref-dots"></span></div>`);
    wrap.querySelector(".ref-nav-prev").addEventListener("click", () => showRefSheet(_refIdx - 1));
    wrap.querySelector(".ref-nav-next").addEventListener("click", () => showRefSheet(_refIdx + 1));
  }

  const dots = wrap.querySelector(".ref-dots");
  dots.innerHTML = _refSheets.map((_, i) =>
    `<button type="button" class="ref-dot" data-i="${i}" aria-label="Show reference sheet ${i + 1}"></button>`).join("");
  dots.querySelectorAll(".ref-dot").forEach(d =>
    d.addEventListener("click", () => showRefSheet(parseInt(d.dataset.i, 10))));

  wrap.classList.toggle("has-multiple", _refSheets.length > 1);
  wrap.style.display = "block";
  showRefSheet(Math.min(_refIdx, _refSheets.length - 1));

  if (_refWired) return;
  _refWired = true;

  // Swipe on touch devices
  let startX = null;
  wrap.addEventListener("touchstart", e => { startX = e.touches[0].clientX; }, { passive: true });
  wrap.addEventListener("touchend", e => {
    if (startX === null || _refSheets.length < 2) return;
    const dx = e.changedTouches[0].clientX - startX;
    startX = null;
    if (Math.abs(dx) > 40) showRefSheet(_refIdx + (dx < 0 ? 1 : -1));
  }, { passive: true });

  // Arrow keys (not while typing or with a modal open)
  document.addEventListener("keydown", e => {
    if (_refSheets.length < 2 || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const t = e.target;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    if (document.querySelector(".editor-overlay.open, .lightbox.open")) return;
    showRefSheet(_refIdx + (e.key === "ArrowRight" ? 1 : -1));
  });
}

function pageCharId() {
  return new URLSearchParams(window.location.search).get("id");
}

function renderAllLinks(links, customLinks) {
  const list = document.getElementById("char-links-list");
  if (!list) return;
  list.innerHTML = "";
  const fixed = [
    { href: links.unvale,       label: "Unvale" },
    { href: links.characterhub, label: "CharacterHub" },
    { href: links.artfight,     label: "Artfight" },
    { href: links.artattack,    label: "Art Attack" },
    { href: links.toyhouse,     label: "Toyhou.se" },
    { href: links.spotify,      label: "Playlist" },
  ];
  fixed.forEach(({ href, label }) => {
    if (!href) return;
    const li = document.createElement("li");
    li.innerHTML = `<a href="${escHtml(href)}" target="_blank" rel="noopener">${escHtml(label)}</a>`;
    list.appendChild(li);
  });
  (customLinks || []).forEach(({ url, title }) => {
    if (!url) return;
    const li = document.createElement("li");
    li.innerHTML = `<a href="${escHtml(url)}" target="_blank" rel="noopener">${escHtml(title || url)}</a>`;
    list.appendChild(li);
  });
}

// ══════════════════════════════════════════════════════════════════════
// OVERVIEW / DETAILS / RELATIONSHIPS / TREE TABS
// ══════════════════════════════════════════════════════════════════════

function initOverviewTabs(charId) {
  const tabs = {
    overview:      document.getElementById("tab-overview"),
    details:       document.getElementById("tab-details"),
    relationships: document.getElementById("tab-relationships"),
    tree:          document.getElementById("tab-tree"),
    timeline:      document.getElementById("tab-timeline"),
    stories:       document.getElementById("tab-stories"),
  };
  const panels = {
    overview:      document.getElementById("panel-overview"),
    details:       document.getElementById("panel-details"),
    relationships: document.getElementById("panel-relationships"),
    tree:          document.getElementById("panel-tree"),
    timeline:      document.getElementById("panel-timeline"),
    stories:       document.getElementById("panel-stories"),
  };
  const editRelBtn      = document.getElementById("edit-relationships-btn");
  const editDetailsBtn  = document.getElementById("edit-details-btn");
  const editOverviewBtn = document.getElementById("edit-overview-btn");
  const addStoryBtn     = document.getElementById("add-story-btn");
  if (editRelBtn)     editRelBtn.style.display     = "none";
  if (editDetailsBtn) editDetailsBtn.style.display = "none";
  if (addStoryBtn)    addStoryBtn.style.display    = "none";
  // overview edit btn is visible by default (overview tab starts active)

  function activate(key) {
    Object.values(tabs).forEach(t => t && t.classList.remove("active"));
    Object.values(panels).forEach(p => p && (p.style.display = "none"));
    if (tabs[key])   tabs[key].classList.add("active");
    if (panels[key]) panels[key].style.display = "";
    if (editRelBtn)      editRelBtn.style.display      = key === "relationships" ? "" : "none";
    if (editDetailsBtn)  editDetailsBtn.style.display  = key === "details"       ? "" : "none";
    if (editOverviewBtn) editOverviewBtn.style.display = key === "overview"      ? "" : "none";
    if (addStoryBtn)     addStoryBtn.style.display     = key === "stories"       ? "" : "none";
    if (key === "tree")    renderTree(charId);
    if (key === "stories") renderStories(charId);
  }

  tabs.overview?.addEventListener("click",      () => activate("overview"));
  tabs.details?.addEventListener("click",       () => activate("details"));
  tabs.relationships?.addEventListener("click", () => activate("relationships"));
  tabs.tree?.addEventListener("click",          () => activate("tree"));
  tabs.timeline?.addEventListener("click",      () => activate("timeline"));
  tabs.stories?.addEventListener("click",       () => activate("stories"));

  addStoryBtn?.addEventListener("click", () => openStoryEditor(charId, null));
}

// ══════════════════════════════════════════════════════════════════════
// DETAILS PANEL
// ══════════════════════════════════════════════════════════════════════

const DETAILS_PRESETS = [
  { key: "fullName",           label: "Full Legal Name" },
  { key: "nickname",           label: "Nickname" },
  { key: "alias",              label: "Alias" },
  { key: "title",              label: "Title" },
  { key: "sexuality",          label: "Sexuality" },
  { key: "relationshipStatus", label: "Relationship Status" },
  { key: "gender",             label: "Gender" },
  { key: "height",             label: "Height" },
  { key: "build",              label: "Build" },
  { key: "eyeColor",           label: "Eye Colour" },
  { key: "hairColor",          label: "Hair Colour" },
  { key: "skinColor",          label: "Skin Colour" },
  { key: "fashionStyle",       label: "Fashion Style" },
  { key: "species",            label: "Species / Race" },
  { key: "birthplace",         label: "Birthplace" },
  { key: "mbti",               label: "MBTI" },
  { key: "virtues",            label: "Virtues" },
  { key: "personality",        label: "Personality" },
  { key: "likes",              label: "Likes" },
  { key: "dislikes",           label: "Dislikes" },
  { key: "fears",              label: "Fears" },
  { key: "hobbies",            label: "Hobbies" },
  { key: "goals",              label: "Goals" },
  { key: "flaws",              label: "Flaws" },
  { key: "trivia",             label: "Trivia" },
];

// Fields now size themselves automatically based on how much text they hold,
// instead of the old manual Half/Full toggle — long values span the full row.
function isWideDetail(value) {
  const v = value || "";
  return v.length > 60 || /\r|\n/.test(v);
}

function renderDetails(details, character, charId) {
  const panel = document.getElementById("panel-details");
  if (!panel) return;

  let effectiveDetails = details || [];

  const hasNicknameField = effectiveDetails.some(d => d.key === "nickname" || (d.label || "").toLowerCase() === "nickname");
  if (character.nicknames && character.nicknames.trim() && !hasNicknameField) {
    effectiveDetails = [{ key: "nickname", label: "Nickname", value: character.nicknames }, ...effectiveDetails];
  }

  const filled = effectiveDetails.filter(d => (d.value || "").trim());

  if (!filled.length) {
    panel.innerHTML = `
      <p class="details-empty-state">No details added yet.
        <button class="rel-empty-add-btn" id="details-empty-add-btn">Add some</button>
      </p>`;
    panel.querySelector("#details-empty-add-btn")?.addEventListener("click", () => openDetailsEditor(charId));
    return;
  }

  const html = `<div class="details-grid">${filled.map(d => `
    <div class="details-field">
      <span class="details-label">${escHtml(d.label || d.key || "")}</span>
      <span class="details-value char-formatted">${escHtml(d.value || "")}</span>
    </div>`).join("")}</div>`;

  panel.innerHTML = html;
}

// ── Details editor modal ───────────────────────────────────────────────

let detailsEditingCharId = null;
// FIX 2: track whether the details editor has unsaved changes
let _detailsDirty = false;

function _markDetailsDirty() { _detailsDirty = true; }

function openDetailsEditor(charId) {
  const overlay = document.getElementById("details-editor-overlay");
  if (!overlay) return;
  detailsEditingCharId = charId;
  _detailsDirty = false;

  const characters = getCharacters();
  const character  = characters.find(c => c.id === charId);
  const existing   = character?.details || [];

  const tbody = document.getElementById("details-editor-rows");
  if (tbody) {
    tbody.innerHTML = "";
    const hasNicknameRow = existing.some(d => d.key === "nickname");
    if (character?.nicknames && character.nicknames.trim() && !hasNicknameRow) {
      addDetailsRow({ key: "nickname", label: "Nickname", value: character.nicknames });
    }
    existing.forEach(d => addDetailsRow(d));
  }

  renderPresetChips(existing);

  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function renderPresetChips(existing) {
  const container = document.getElementById("details-preset-chips");
  if (!container) return;
  const existingKeys = new Set(existing.map(d => d.key).filter(Boolean));
  container.innerHTML = DETAILS_PRESETS.map(p => {
    const added = existingKeys.has(p.key);
    return `<button type="button" class="details-preset-chip${added ? " chip-added" : ""}"
      data-key="${escHtml(p.key)}" data-label="${escHtml(p.label)}"
      ${added ? "disabled" : ""}>${escHtml(p.label)}</button>`;
  }).join("");

  container.querySelectorAll(".details-preset-chip:not(.chip-added)").forEach(btn => {
    btn.addEventListener("click", () => {
      addDetailsRow({ key: btn.dataset.key, label: btn.dataset.label, value: "" });
      btn.classList.add("chip-added");
      btn.disabled = true;
      _markDetailsDirty();
      const tbody = document.getElementById("details-editor-rows");
      tbody?.lastElementChild?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  });
}

// ── Reorder support ──────────────────────────────────────────────────
// Built on Pointer Events (not the native HTML5 drag-and-drop API) so that
// reordering works the same way with mouse, touch, and pen — native DnD
// never fires from touch input on phones/tablets, which is why dragging
// previously only worked on desktop.
let _dragState = null;

function startRowDrag(handle, row, tbody, pointerId) {
  handle.setPointerCapture(pointerId);
  row.classList.add("det-dragging");
  _dragState = { row, tbody, pointerId };

  const onMove = ev => {
    if (!_dragState || ev.pointerId !== pointerId) return;
    const y = ev.clientY;
    const siblings = Array.from(tbody.querySelectorAll(".details-editor-row")).filter(r => r !== row);
    for (const sib of siblings) {
      const rect = sib.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      if (y < mid) {
        if (sib.previousElementSibling !== row) tbody.insertBefore(row, sib);
        break;
      } else if (sib === siblings[siblings.length - 1]) {
        if (sib.nextElementSibling !== row) tbody.insertBefore(row, sib.nextElementSibling);
        break;
      }
    }
  };

  const onUp = ev => {
    if (ev.pointerId !== pointerId) return;
    handle.releasePointerCapture(pointerId);
    row.classList.remove("det-dragging");
    handle.removeEventListener("pointermove", onMove);
    handle.removeEventListener("pointerup", onUp);
    handle.removeEventListener("pointercancel", onUp);
    _dragState = null;
    _markDetailsDirty();
  };

  handle.addEventListener("pointermove", onMove);
  handle.addEventListener("pointerup", onUp);
  handle.addEventListener("pointercancel", onUp);
}

function addDetailsRow(field) {
  field = field || {};
  const tbody = document.getElementById("details-editor-rows");
  if (!tbody) return;

  const row = document.createElement("div");
  row.className = "details-editor-row";
  row.innerHTML = `
    <span class="det-drag-handle" title="Drag to reorder">⠿</span>
    <input type="text" class="det-label" placeholder="Field name" value="${escHtml(field.label || "")}" />
    <textarea class="det-value" rows="2" placeholder="Value…">${escHtml(field.value || "")}</textarea>
    <button type="button" class="rm-details-row" title="Remove">✕</button>
    <input type="hidden" class="det-key" value="${escHtml(field.key || "")}" />
  `;

  const handle = row.querySelector(".det-drag-handle");
  handle.addEventListener("pointerdown", e => {
    e.preventDefault();
    startRowDrag(handle, row, tbody, e.pointerId);
  });

  // Mark dirty on any input change
  row.querySelector(".det-label").addEventListener("input", _markDetailsDirty);
  row.querySelector(".det-value").addEventListener("input", _markDetailsDirty);

  row.querySelector(".rm-details-row").addEventListener("click", () => {
    const keyInp = row.querySelector(".det-key");
    if (keyInp?.value) {
      const chip = document.querySelector(`.details-preset-chip[data-key="${keyInp.value}"]`);
      if (chip) { chip.classList.remove("chip-added"); chip.disabled = false; }
    }
    row.remove();
    _markDetailsDirty();
  });
  tbody.appendChild(row);
}

function closeDetailsEditor(force) {
  if (!force) {
    const msg = _detailsDirty
      ? "You have unsaved changes. Discard them and close?"
      : "Close the details editor? Any unsaved changes will be lost.";
    if (!confirm(msg)) return;
  }
  document.getElementById("details-editor-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
  detailsEditingCharId = null;
  _detailsDirty = false;
}

async function handleDetailsFormSubmit(e) {
  e.preventDefault();
  if (!detailsEditingCharId) return;

  const rows = Array.from(document.querySelectorAll("#details-editor-rows .details-editor-row"));
  const details = rows.map(row => ({
    key:   (row.querySelector(".det-key")?.value   || "").trim() || null,
    label: (row.querySelector(".det-label")?.value || "").trim(),
    value: (row.querySelector(".det-value")?.value || "").trim(),
  })).filter(d => d.label && d.value);

  const characters = getCharacters();
  const idx = characters.findIndex(c => c.id === detailsEditingCharId);
  if (idx !== -1) {
    characters[idx].details   = details;
    // Nicknames now live only in Details (any existing one was loaded into the editor as a row)
    characters[idx].nicknames = "";
    characters[idx].updatedAt = new Date().toISOString();
  }

  _detailsDirty = false;
  closeDetailsEditor(true);

  const character = characters[idx];
  renderDetails(details, character, detailsEditingCharId);
  await saveCharacters(characters);
}

// ══════════════════════════════════════════════════════════════════════
// FAMILY TREE
// ══════════════════════════════════════════════════════════════════════

const T = {
  NODE_R:    38,   // circle radius
  GAP_H:     90,   // horizontal gap between neighbouring circles
  ROW_H:    150,   // vertical distance between generations (leaves room for 3-line labels + connectors)
  MIN_VIEW_W: 640, // smallest viewBox width used when fitting a (small) tree
  LABEL_W:  110,   // max px width for text wrap
  LABEL_MAX: 20,   // chars before we start wrapping label
};

function getTreeMap(character) {
  const raw = character.treeData || {};
  const map = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      map[k] = {
        parents:  Array.isArray(v.parents)  ? v.parents  : [],
        partners: Array.isArray(v.partners) ? v.partners : [],
        children: Array.isArray(v.children) ? v.children : [],
      };
    }
  }
  return map;
}

// Own tree + whatever other characters' trees say about this character.
// If somebody else's tree mentions this character, that part of the family also shows up on
// their own Tree tab. This is display-only: nothing is copied into this character's treeData,
// so removing it on the other profile removes it here too.
//
// Returns:
//   map              id -> { parents, partners, children } (symmetric: every link exists both ways)
//   inheritedByNode  id -> { parents|partners|children: [{ id, from: { id, name } }] }
//                    for links that only exist in another profile's tree
//   via              id -> { id, name } for people who are on the tree ONLY because of another profile
// Tree nodes are character ids; ids whose character no longer exists are dropped.
function buildEffectiveTree(character, allChars) {
  const focalId = character.id;
  const known = new Set((allChars || []).map(c => c.id));
  const alive = id => !allChars || known.has(id);

  const map = {};
  const ensure = n => map[n] || (map[n] = { parents: [], partners: [], children: [] });
  const push = (arr, v) => { if (!arr.includes(v)) arr.push(v); };
  const edgeKey = (type, a, b) =>
    type === "pc" ? `pc|${a}|${b}` : `pt|${[a, b].sort().join("|")}`;
  const have = new Set();

  // returns true if the edge was new
  function addEdge(type, a, b) {
    if (!a || !b || a === b || !alive(a) || !alive(b)) return false;
    const k = edgeKey(type, a, b);
    if (have.has(k)) return false;
    have.add(k);
    if (type === "pc") { push(ensure(a).children, b); push(ensure(b).parents, a); }
    else               { push(ensure(a).partners, b); push(ensure(b).partners, a); }
    return true;
  }

  // Walk a raw tree map. Children and partner lists first, parent lists second, so the order
  // the user gave in a parent's "children" list (= birth order) is kept.
  function edgesFrom(tm) {
    const out = [];
    Object.entries(tm).forEach(([k, v]) => {
      v.children.forEach(c => out.push(["pc", k, c]));
      v.partners.forEach(p => out.push(["pt", k, p]));
    });
    Object.entries(tm).forEach(([k, v]) => {
      v.parents.forEach(p => out.push(["pc", p, k]));
    });
    return out;
  }

  // ── own tree ──
  const ownTm = getTreeMap(character);
  // Timeline preview only: `_tlTree` is set on a throw-away copy of the character (never saved).
  // It replaces the focal person's own parents / partners / children for that moment in time.
  const tlTree = character._tlTree || null;
  if (tlTree) {
    const roles3 = ["parents", "partners", "children"];
    const mk = () => ({ parents: [], partners: [], children: [] });
    // work on copies: getTreeMap hands back the stored arrays themselves
    Object.keys(ownTm).forEach(k => { const v = ownTm[k]; ownTm[k] = { parents: [...v.parents], partners: [...v.partners], children: [...v.children] }; });
    Object.entries(ownTm).forEach(([k, v]) => { if (k !== focalId) roles3.forEach(r => { v[r] = v[r].filter(x => x !== focalId); }); });
    const me = ownTm[focalId] = mk();
    roles3.forEach(r => { me[r] = [...new Set((tlTree[r] || []).filter(x => x && x !== focalId))]; });
    me.parents.forEach(p  => { const n = ownTm[p] || (ownTm[p] = mk()); if (!n.children.includes(focalId)) n.children.push(focalId); });
    me.partners.forEach(p => { const n = ownTm[p] || (ownTm[p] = mk()); if (!n.partners.includes(focalId)) n.partners.push(focalId); });
    me.children.forEach(c => { const n = ownTm[c] || (ownTm[c] = mk()); if (!n.parents.includes(focalId)) n.parents.push(focalId); });
  }
  Object.keys(ownTm).forEach(k => { if (alive(k)) ensure(k); });
  edgesFrom(ownTm).forEach(([t, a, b]) => addEdge(t, a, b));
  const ownNodes = new Set(Object.keys(map));

  // ── other characters' trees that mention this character ──
  const inherited = [];
  (allChars || []).forEach(c => {
    if (c.id === character.id) return;
    const theirs = getTreeMap(c);
    const mentions = Object.entries(theirs).some(([k, v]) =>
      k === focalId || ["parents", "partners", "children"].some(r => v[r].includes(focalId)));
    if (!mentions) return;
    const from = { id: c.id, name: c.name || "Unnamed" };
    Object.keys(theirs).forEach(k => { if (alive(k)) ensure(k); });
    edgesFrom(theirs).forEach(([t, a, b]) => {
      // in a timeline preview the point's own list decides who is directly linked to the focal person
      if (tlTree && (a === focalId || b === focalId)) return;
      if (addEdge(t, a, b)) inherited.push({ type: t, a, b, from });
    });
  });

  // timeline preview: drop everybody who is no longer connected to the focal person
  if (tlTree) {
    ensure(focalId);
    const reach = treeReach(map, focalId, new Set());
    Object.keys(map).forEach(k => { if (!reach.has(k)) delete map[k]; });
    Object.values(map).forEach(nd => ["parents", "partners", "children"].forEach(r => { nd[r] = nd[r].filter(x => reach.has(x)); }));
    for (let i = inherited.length - 1; i >= 0; i--) if (!reach.has(inherited[i].a) || !reach.has(inherited[i].b)) inherited.splice(i, 1);
  }

  const inheritedByNode = {};
  const inh = n => inheritedByNode[n] || (inheritedByNode[n] = { parents: [], partners: [], children: [] });
  inherited.forEach(e => {
    if (e.type === "pc") {
      inh(e.a).children.push({ id: e.b, from: e.from });
      inh(e.b).parents.push({ id: e.a, from: e.from });
    } else {
      inh(e.a).partners.push({ id: e.b, from: e.from });
      inh(e.b).partners.push({ id: e.a, from: e.from });
    }
  });

  const via = {};
  inherited.forEach(e => [e.a, e.b].forEach(n => {
    if (!ownNodes.has(n) && n !== focalId && !via[n]) via[n] = e.from;
  }));

  return { map, inheritedByNode, via };
}

// ── Collapsible branches ──────────────────────────────────────────────
// Each profile can fold away parts of the family that hang off one person, e.g. an adopted
// child's biological parents on the adoptive parent's tree. Stored per profile in
// `treeCollapsed` as "id|up" (that person's parents' side) or "id|down" (their children's side).
// It only changes what THIS profile's tree shows; nothing is removed from anyone's family.
//
// The branch of X in a direction = people reached through X's parents (up) or children (down)
// that can't be reached from the focal character any other way. So it never hides the path
// that connects X to the focal character, and people with no such branch get no toggle.
function getTreeCollapsed(character) {
  return Array.isArray(character.treeCollapsed)
    ? character.treeCollapsed.filter(s => typeof s === "string" && /\|(up|down)$/.test(s))
    : [];
}

function treeReach(map, start, blocked) {
  const seen = new Set();
  if (!map[start] || blocked.has(start)) return seen;
  const stack = [start];
  seen.add(start);
  while (stack.length) {
    const n = stack.pop(), d = map[n];
    if (!d) continue;
    [...d.parents, ...d.partners, ...d.children].forEach(m => {
      if (map[m] && !seen.has(m) && !blocked.has(m)) { seen.add(m); stack.push(m); }
    });
  }
  return seen;
}

function treeBranchOf(map, focalKey, x, dir, _sideCache) {
  if (x === focalKey || !map[x]) return null;
  const side = _sideCache?.get(x) || treeReach(map, focalKey, new Set([x]));
  _sideCache?.set(x, side);
  const seeds = (dir === "up" ? map[x].parents : map[x].children).filter(n => map[n] && !side.has(n));
  if (!seeds.length) return null;
  const blocked = new Set([x, ...side]);
  const out = new Set();
  seeds.forEach(s => treeReach(map, s, blocked).forEach(n => out.add(n)));
  out.delete(focalKey);
  return out.size ? out : null;
}

// Effective tree with this profile's collapsed branches taken out.
// Returns { eff, map (what gets drawn/listed), hidden: Set, collapsed: [{ id, dir, count }] }
function buildVisibleTree(character, allChars) {
  const eff = buildEffectiveTree(character, allChars);
  const full = eff.map, focalKey = character.id;
  const hidden = new Set(), collapsed = [];
  const sideCache = new Map();
  getTreeCollapsed(character).forEach(entry => {
    const cut = entry.lastIndexOf("|");
    const id = entry.slice(0, cut), dir = entry.slice(cut + 1);
    const br = treeBranchOf(full, focalKey, id, dir, sideCache);
    if (!br) return;                           // stale entry: nothing hangs there any more
    collapsed.push({ id, dir, count: br.size });
    br.forEach(n => hidden.add(n));
  });
  // a collapsed person that is itself inside another collapsed branch stays hidden
  const map = {};
  Object.entries(full).forEach(([k, v]) => {
    if (hidden.has(k)) return;
    const keep = a => a.filter(n => !hidden.has(n));
    map[k] = { parents: keep(v.parents), partners: keep(v.partners), children: keep(v.children) };
  });
  return { eff, map, hidden, collapsed: collapsed.filter(c => !hidden.has(c.id)), sideCache, focalKey };
}

// Read-only list of characters for DISPLAY. While the timeline previews another moment,
// this person is swapped for a throw-away copy. Never pass the result to saveCharacters().
function getViewCharacters() {
  const chars = getCharacters();
  try { return (window.TL && window.TL.viewChars && window.TL.viewChars(chars)) || chars; }
  catch (err) { console.error("timeline:", err); return chars; }
}

async function toggleTreeBranch(charId, nodeId, dir) {
  const chars = getCharacters();
  const c = chars.find(x => x.id === charId);
  if (!c) return;
  const key = `${nodeId}|${dir}`;
  const list = getTreeCollapsed(c);
  c.treeCollapsed = list.includes(key) ? list.filter(s => s !== key) : [...list, key];
  c.updatedAt = new Date().toISOString();
  await saveCharacters(chars);
  if (!_treeEditMode) showTreeDefaultSidebar(charId);
  redrawTree(charId);
}

async function setCharDeceased(id, value) {
  const chars = getCharacters();
  const c = chars.find(x => x.id === id);
  if (!c) return;
  if (value) c.deceased = true; else delete c.deceased;
  c.updatedAt = new Date().toISOString();
  await saveCharacters(chars);
}

async function saveTreeMap(charId, map) {
  const chars = getCharacters();
  const idx   = chars.findIndex(c => c.id === charId);
  if (idx === -1) return;
  chars[idx].treeData = map;
  await saveCharacters(chars);
}

let _treeCharId   = null;
let _treeEditMode = false;

function renderTree(charId) {
  _treeCharId = charId;
  _treeView = null;
  _treeBounds = null;
  _treeTouched = false;
  const panel = document.getElementById("panel-tree");
  if (!panel) return;

  panel.innerHTML = `
    <div class="tree-root" id="tree-root">
      <div class="tree-topbar">
        <label class="tree-edit-label-wrap">
          <span class="tree-edit-label">Edit mode</span>
          <label class="tree-toggle-track">
            <input type="checkbox" id="tree-edit-toggle">
            <span class="tree-toggle-thumb"></span>
          </label>
        </label>
        <span class="tree-edit-hint" id="tree-edit-hint">Click any node to edit its connections</span>
        <span class="tree-pan-hint">Drag to pan · Ctrl + scroll or pinch to zoom</span>
      </div>
      <div class="tree-body" id="tree-body">
        <div class="tree-sidebar-wrap" id="tree-sidebar-wrap">
          <!-- sidebar content injected here -->
        </div>
        <div class="tree-canvas-wrap" id="tree-canvas-wrap">
          <svg id="tree-svg" class="tree-svg" xmlns="http://www.w3.org/2000/svg"></svg>
          <div class="tree-zoom">
            <button type="button" data-z="in"  title="Zoom in"  aria-label="Zoom in">+</button>
            <button type="button" data-z="out" title="Zoom out" aria-label="Zoom out">−</button>
            <button type="button" data-z="fit" title="Fit tree to view" aria-label="Fit tree to view">⤢</button>
          </div>
        </div>
      </div>
    </div>
  `;

  _treeEditMode = false;
  showTreeDefaultSidebar(charId);
  redrawTree(charId);
  wireTreePanZoom(document.getElementById("tree-svg"));

  panel.querySelectorAll(".tree-zoom button").forEach(btn => {
    btn.addEventListener("click", () => {
      const z = btn.dataset.z;
      if (z === "in")  zoomTree(1 / 1.3);
      if (z === "out") zoomTree(1.3);
      if (z === "fit") fitTreeView();
    });
  });

  document.getElementById("tree-edit-toggle").addEventListener("change", function() {
    if (this.checked && window.TL && window.TL.blockEdit && window.TL.blockEdit()) { this.checked = false; return; }
    _treeEditMode = this.checked;
    const hint = document.getElementById("tree-edit-hint");
    if (hint) hint.style.opacity = _treeEditMode ? "1" : "0";
    if (!_treeEditMode) showTreeDefaultSidebar(charId);
    redrawTree(charId);
  });
  try { window.TL && window.TL.afterTreeRender && window.TL.afterTreeRender(); } catch (_) {}
}

// FIX 4: helper — remove a node entirely from the map if it becomes empty
// and scrub all references to it from other nodes
function pruneTreeMap(map, focalKey) {
  // Remove entries that are completely empty (no parents, partners, children)
  // but are NOT the focal character
  let changed = true;
  while (changed) {
    changed = false;
    for (const [k, nd] of Object.entries(map)) {
      if (k === focalKey) continue;
      if (!nd.parents.length && !nd.partners.length && !nd.children.length) {
        delete map[k];
        changed = true;
        // Also scrub references from remaining nodes
        for (const nd2 of Object.values(map)) {
          nd2.parents  = nd2.parents.filter(n => n !== k);
          nd2.partners = nd2.partners.filter(n => n !== k);
          nd2.children = nd2.children.filter(n => n !== k);
        }
      }
    }
  }
}

function showTreeDefaultSidebar(charId) {
  const wrap = document.getElementById("tree-sidebar-wrap");
  if (!wrap) return;
  const chars     = getViewCharacters();
  const character = chars.find(c => c.id === charId);
  if (!character) return;
  const vis      = buildVisibleTree(character, chars);
  const eff      = vis.eff;
  const map      = vis.map;
  const focalKey = character.id;
  const byId     = id => chars.find(c => c.id === id);

  const relMap = {};
  (character.relationships || []).forEach(r => {
    if (r.charId) relMap[r.charId] = r.type || "";
  });

  const focalData = map[focalKey] || { parents: [], partners: [], children: [] };

  const treeRoles = {};

  function assignRole(ids, role) {
    (ids || []).forEach(n => {
      // FIX 4: only list people that actually exist as keys in the map
      if (n !== focalKey && !treeRoles[n] && map[n]) treeRoles[n] = role;
    });
  }

  assignRole(focalData.parents,  "Parent");
  assignRole(focalData.partners, "Partner");
  assignRole(focalData.children, "Child");

  Object.entries(map).forEach(([nodeId, nd]) => {
    if (nodeId === focalKey) return;
    if (!map[nodeId]) return; // FIX 4: skip pruned nodes

    if ((nd.parents || []).some(p => (focalData.parents || []).includes(p))) {
      if (!treeRoles[nodeId]) treeRoles[nodeId] = "Sibling";
    }

    (focalData.parents || []).forEach(parent => {
      const parentData = map[parent];
      if (!parentData) return;
      if ((parentData.parents || []).includes(nodeId) && !treeRoles[nodeId]) {
        treeRoles[nodeId] = "Grandparent";
      }
    });

    (focalData.children || []).forEach(child => {
      const childData = map[child];
      if (!childData) return;
      if ((childData.children || []).includes(nodeId) && !treeRoles[nodeId]) {
        treeRoles[nodeId] = "Grandchild";
      }
    });

    if (!treeRoles[nodeId] && map[nodeId]) treeRoles[nodeId] = "Family";
  });

  const entries = Object.entries(treeRoles).filter(([id]) => byId(id));

  if (!entries.length) {
    wrap.innerHTML = `
      <div class="tree-sidebar">
        <p class="tree-sb-title">Family Tree</p>
        <p class="tree-sb-empty">No one on the tree yet.<br>Turn on Edit mode and click the focal node to start.</p>
        ${treeCollapsedListHtml(vis, chars)}
      </div>`;
    wireTreeCollapsedList(wrap, charId);
    return;
  }

  const roleOrder = ["Parent", "Grandparent", "Partner", "Sibling", "Child", "Grandchild", "Family"];
  entries.sort((a, b) => {
    const ai = roleOrder.indexOf(a[1]);
    const bi = roleOrder.indexOf(b[1]);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) ||
      (byId(a[0]).name || "").localeCompare(byId(b[0]).name || "");
  });

  const rows = entries.map(([id, treeRole]) => {
    const person = byId(id);
    const name   = person.name || "Unnamed";
    const relType = relMap[id];
    const img  = person.titleImage || person.refImage || "";
    const href = !person.mini ? `character.html?id=${escHtml(person.id)}` : "";

    const avatarHtml = img
      ? `<img src="${escHtml(img)}" class="tree-sb-avatar" alt="" />`
      : `<div class="tree-sb-avatar tree-sb-avatar-placeholder">${escHtml((name[0] || "?").toUpperCase())}</div>`;

    const nameHtml = href
      ? `<a href="${href}" class="tree-sb-name tree-sb-name-link">${escHtml(name)}</a>`
      : `<a href="#" class="tree-sb-name tree-sb-name-link" data-person-id="${escHtml(id)}">${escHtml(name)}</a>`;
    const avatarLink = href
      ? `<a href="${href}" class="rel-avatar-link">${avatarHtml}</a>`
      : `<a href="#" class="rel-avatar-link" data-person-id="${escHtml(id)}">${avatarHtml}</a>`;

    const roleClass = {
      Parent:      "tree-sb-role--parent",
      Grandparent: "tree-sb-role--parent",
      Partner:     "tree-sb-role--partner",
      Child:       "tree-sb-role--child",
      Grandchild:  "tree-sb-role--child",
      Sibling:     "tree-sb-role--sibling",
      Family:      "tree-sb-role--sibling",
    }[treeRole] || "tree-sb-role--sibling";

    return `
      <div class="tree-sb-member">
        ${avatarLink}
        <div class="tree-sb-member-info">
          <div class="tree-sb-name-row">${nameHtml}${person.deceased ? `<span class="tree-sb-dagger" title="Deceased">†</span>` : ""}</div>
          <div class="tree-sb-meta-row">
            <span class="tree-sb-role ${roleClass}">${escHtml(treeRole)}</span>
            ${eff.via[id] ? `<span class="tree-sb-via" title="On this tree because of ${escHtml(eff.via[id].name)}'s profile">via ${escHtml(eff.via[id].name)}</span>` : ""}
            ${relType
              ? `<span class="tree-sb-reltype">${escHtml(relType)}</span>`
              : `<button class="tree-sb-add-rel" data-id="${escHtml(id)}" data-name="${escHtml(name)}" title="Add relationship type">+ add rel. type</button>`
            }
          </div>
        </div>
      </div>`;
  }).join("");

  wrap.innerHTML = `
    <div class="tree-sidebar">
      <p class="tree-sb-title">Family Tree</p>
      <div class="tree-sb-members">${rows}</div>
      ${treeCollapsedListHtml(vis, chars)}
      ${treeLegendHtml(vis, chars)}
    </div>`;

  wirePersonLinks(wrap, charId);
  wireTreeCollapsedList(wrap, charId);

  wrap.querySelectorAll(".tree-sb-add-rel").forEach(btn => {
    btn.addEventListener("click", () => {
      openRelationshipEditor(charId);
      setTimeout(() => {
        const id = btn.dataset.id;
        const rows = document.querySelectorAll("#rel-editor-rows .rel-editor-row");
        let found = false;
        rows.forEach(tr => { if (tr.dataset.charId === id) found = true; });
        if (!found) {
          addRelRow({ charId: id, name: btn.dataset.name });
          const tbody = document.getElementById("rel-editor-rows");
          if (tbody) tbody.lastElementChild?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }, 80);
    });
  });
}

function treeCollapsedListHtml(vis, chars) {
  if (!vis.collapsed.length) return "";
  const nameOf = id => (chars.find(c => c.id === id) || {}).name || "Unnamed";
  const items = vis.collapsed.map(c => `
    <div class="tree-sb-collapsed-item">
      <span>${escHtml(nameOf(c.id))}'s ${c.dir === "up" ? "parents' side" : "children's side"}
        <span class="tree-sb-collapsed-count">(${c.count} hidden)</span></span>
      <button type="button" class="tree-sb-expand" data-id="${escHtml(c.id)}" data-dir="${c.dir}">Show</button>
    </div>`).join("");
  return `
    <div class="tree-sb-collapsed">
      <p class="tree-sb-title">Collapsed on this tree</p>
      ${items}
    </div>`;
}

function wireTreeCollapsedList(wrap, charId) {
  wrap.querySelectorAll(".tree-sb-expand").forEach(btn => {
    btn.addEventListener("click", () => toggleTreeBranch(charId, btn.dataset.id, btn.dataset.dir));
  });
}

function treeLegendHtml(vis, chars) {
  const ids = Object.keys(vis.map);
  const anyDead = ids.some(id => chars.find(c => c.id === id)?.deceased);
  const anyVia  = ids.some(id => vis.eff.via[id]);
  const anyFold = vis.collapsed.length || ids.some(id =>
    treeBranchOf(vis.eff.map, vis.focalKey, id, "up", vis.sideCache) ||
    treeBranchOf(vis.eff.map, vis.focalKey, id, "down", vis.sideCache));
  const rows = [];
  if (anyDead) rows.push(`<span><span class="tree-legend-dead">†</span> greyed out = deceased</span>`);
  if (anyVia)  rows.push(`<span><span class="tree-legend-via"></span> from another profile's tree</span>`);
  if (anyFold) rows.push(`<span><span class="tree-legend-chip">▴</span><span class="tree-legend-chip">▾</span> fold away a parents' / children's side (this tree only)</span>`);
  return rows.length ? `<div class="tree-legend">${rows.join("")}</div>` : "";
}

function showNodeEditSidebar(charId, nodeId) {
  const wrap = document.getElementById("tree-sidebar-wrap");
  if (!wrap) return;
  const chars     = getCharacters();
  const character = chars.find(c => c.id === charId);
  if (!character) return;
  const map      = getTreeMap(character);          // this profile's own tree (what gets edited)
  const eff      = buildEffectiveTree(character, chars);
  const inh      = eff.inheritedByNode[nodeId] || { parents: [], partners: [], children: [] };
  const nodeData = map[nodeId] || { parents: [], partners: [], children: [] };
  const nodeChar = chars.find(c => c.id === nodeId);
  const idx      = buildPeopleIndex(chars);
  const labelOf  = id => idx.labelOf.get(id) || "(deleted character)";

  // Suggestions: only people already in this character's Relationships tab.
  // (Typing any other existing character's name still works; it just isn't suggested.)
  const relIds = new Set((character.relationships || []).map(r => r.charId).filter(Boolean));
  const optionsHtml = chars
    .filter(c => relIds.has(c.id) && c.id !== nodeId && c.name)
    .map(c => `<option value="${escHtml(idx.labelOf.get(c.id))}">`).join("");

  function roleSection(roleKey, label, colorClass) {
    const own = nodeData[roleKey] || [];
    // The order shown here is the order the tree is drawn in (own + other profiles' links).
    const members = (eff.map[nodeId]?.[roleKey] || []).filter(id => chars.some(c => c.id === id));
    // order matters for children (birth order, left to right) and partners
    const canMove = roleKey !== "parents" && members.length > 1;
    const mv = (id, dir, txt, title) =>
      `<button type="button" class="tree-pill-mv" data-role="${roleKey}" data-id="${escHtml(id)}" data-dir="${dir}" title="${title}">${txt}</button>`;
    const pills = members.map((id, i) => {
      const isOwn = own.includes(id);
      const src = isOwn ? null : (inh[roleKey] || []).find(x => x.id === id);
      return `
      <span class="tree-pill${src ? " tree-pill--inherited" : ""}"${src ? ` title="Comes from ${escHtml(src.from.name)}'s tree — remove it there"` : ""}>
        ${canMove && i > 0 ? mv(id, -1, "‹", "Move earlier") : ""}
        ${escHtml(labelOf(id))}
        ${canMove && i < members.length - 1 ? mv(id, 1, "›", "Move later") : ""}
        ${isOwn ? `<button class="tree-pill-rm" data-role="${roleKey}" data-id="${escHtml(id)}" title="Remove">✕</button>` : ""}
        ${src ? `<a class="tree-pill-src" href="character.html?id=${escHtml(src.from.id)}" title="Open ${escHtml(src.from.name)}">↗</a>` : ""}
      </span>`;
    }).join("");
    const inheritedPills = "";

    return `
      <div class="tree-sb-section">
        <p class="tree-sb-role ${colorClass}">${label}</p>
        <div class="tree-pills" id="pills-${roleKey}">${(pills + inheritedPills) || '<span class="tree-pill-empty">None</span>'}</div>
        <div class="tree-add-row">
          <input type="text" class="tree-add-input" id="add-input-${roleKey}"
            placeholder="Add name…" list="tree-suggestions-${roleKey}" autocomplete="off"/>
          <datalist id="tree-suggestions-${roleKey}">${optionsHtml}</datalist>
          <button class="tree-add-btn" data-role="${roleKey}">+</button>
        </div>
      </div>`;
  }

  const isNodeOnTree = !!eff.map[nodeId];
  const isFocal = nodeId === character.id;

  wrap.innerHTML = `
    <div class="tree-sidebar tree-sidebar--edit">
      <div class="tree-sb-header">
        <span class="tree-sb-node-name">${escHtml(nodeChar ? (nodeChar.name || "Unnamed") : "(deleted character)")}</span>
        <button class="tree-sb-back" id="tree-sb-back" title="Back">←</button>
      </div>
      ${nodeChar ? `
      <label class="tree-sb-check" title="Shown on every family tree this person is on">
        <input type="checkbox" id="tree-sb-deceased" ${nodeChar.deceased ? "checked" : ""}/>
        <span>Deceased</span>
      </label>` : ""}
      ${roleSection("parents",  "Parents",  "tree-sb-role--parent")}
      ${roleSection("partners", "Partners", "tree-sb-role--partner")}
      ${roleSection("children", "Children", "tree-sb-role--child")}
      ${!isFocal && !isNodeOnTree ? `<p class="tree-sb-hint" style="margin-top:.5rem">This node isn't on the tree yet. Add connections above to place it.</p>` : ""}
    </div>
  `;

  document.getElementById("tree-sb-back").addEventListener("click", () => {
    showTreeDefaultSidebar(charId);
  });

  document.getElementById("tree-sb-deceased")?.addEventListener("change", async e => {
    await setCharDeceased(nodeId, e.target.checked);
    redrawTree(charId);
  });

  wrap.querySelectorAll(".tree-pill-rm").forEach(btn => {
    btn.addEventListener("click", async () => {
      const role = btn.dataset.role;
      const otherId = btn.dataset.id;
      const chars2   = getCharacters();
      const char2    = chars2.find(c => c.id === charId);
      const map2     = getTreeMap(char2);
      if (!map2[nodeId]) return;
      map2[nodeId][role] = map2[nodeId][role].filter(n => n !== otherId);

      // FIX 4: also remove the reverse reference
      if (map2[otherId]) {
        if (role === "parents")  map2[otherId].children = map2[otherId].children.filter(n => n !== nodeId);
        if (role === "children") map2[otherId].parents  = map2[otherId].parents.filter(n => n !== nodeId);
        if (role === "partners") map2[otherId].partners = map2[otherId].partners.filter(n => n !== nodeId);
      }

      // FIX 4: prune empty non-focal nodes
      pruneTreeMap(map2, char2.id);

      await saveTreeMap(charId, map2);
      showNodeEditSidebar(charId, nodeId);
      redrawTree(charId);
    });
  });

  wrap.querySelectorAll(".tree-pill-mv").forEach(btn => {
    btn.addEventListener("click", async () => {
      const role = btn.dataset.role;
      const moveId = btn.dataset.id;
      const dir  = parseInt(btn.dataset.dir, 10);
      const chars2 = getCharacters();
      const char2  = chars2.find(c => c.id === charId);
      if (!char2) return;
      // Work from the order that is actually drawn, not just this profile's own list.
      const shown = buildEffectiveTree(char2, chars2).map[nodeId]?.[role] || [];
      const i = shown.indexOf(moveId), j = i + dir;
      if (i < 0 || j < 0 || j >= shown.length) return;
      const other = shown[j];
      const now = new Date().toISOString();

      // Swap the pair in EVERY profile's tree that lists both, so the order is the same
      // on every family tree these people appear in. Siblings share their order across
      // all of their parents' lists.
      const swapIn = arr => {
        if (!Array.isArray(arr)) return false;
        const a = arr.indexOf(moveId), b = arr.indexOf(other);
        if (a < 0 || b < 0) return false;
        arr[a] = other; arr[b] = moveId;
        return true;
      };
      chars2.forEach(c => {
        const tm = c.treeData;
        if (!tm || typeof tm !== "object" || Array.isArray(tm)) return;
        const lists = role === "children"
          ? Object.values(tm).map(nd => nd && nd.children)
          : [tm[nodeId] && tm[nodeId][role]];
        let hit = false;
        lists.forEach(l => { if (swapIn(l)) hit = true; });
        if (hit) c.updatedAt = now;
      });

      // If the two never share a list anywhere (e.g. one is only on this profile's tree and
      // the other only on another's), or the drawn order didn't change, record the order
      // explicitly on this profile's own tree.
      const after = buildEffectiveTree(char2, chars2).map[nodeId]?.[role] || [];
      if (after.indexOf(moveId) !== j) {
        const map2 = getTreeMap(char2);
        const blank = () => ({ parents: [], partners: [], children: [] });
        if (!map2[nodeId]) map2[nodeId] = blank();
        const first  = dir < 0 ? moveId : other;
        const second = dir < 0 ? other  : moveId;
        const lst = map2[nodeId][role].filter(x => x !== first && x !== second);
        lst.push(first, second);
        map2[nodeId][role] = lst;
        [first, second].forEach(x => {
          if (!map2[x]) map2[x] = blank();
          const back = role === "children" ? "parents" : role === "parents" ? "children" : "partners";
          if (!map2[x][back].includes(nodeId)) map2[x][back].push(nodeId);
        });
        char2.treeData = map2;
        char2.updatedAt = now;
      }

      await saveCharacters(chars2);
      showNodeEditSidebar(charId, nodeId);
      redrawTree(charId);
    });
  });

  wrap.querySelectorAll(".tree-add-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const role  = btn.dataset.role;
      const input = document.getElementById(`add-input-${role}`);
      const text  = (input?.value || "").trim();
      if (!text) return;
      const chars2 = getCharacters();
      const char2  = chars2.find(c => c.id === charId);
      const map2   = getTreeMap(char2);

      // Resolve what was typed to an existing character (by id), or offer to create a mini profile.
      const found = findPeople(chars2, text);
      let targetId;
      if (found.length > 1) {
        alert(`More than one character is called "${text}". Pick one from the suggestions (the entries with the fandom in brackets).`);
        return;
      }
      if (found.length === 1) {
        targetId = found[0].id;
      } else {
        const mini = makeMini(text, char2);
        chars2.push(mini);
        targetId = mini.id;
      }
      if (targetId === nodeId) {
        alert("A person can't be their own parent, partner or child.");
        return;
      }

      if (!map2[nodeId]) map2[nodeId] = { parents: [], partners: [], children: [] };
      if (!map2[nodeId][role].includes(targetId)) {
        map2[nodeId][role].push(targetId);
      }
      // Add reverse reference so the other node also appears in the map
      if (!map2[targetId]) map2[targetId] = { parents: [], partners: [], children: [] };
      if (role === "parents"  && !map2[targetId].children.includes(nodeId)) map2[targetId].children.push(nodeId);
      if (role === "children" && !map2[targetId].parents.includes(nodeId))  map2[targetId].parents.push(nodeId);
      if (role === "partners" && !map2[targetId].partners.includes(nodeId)) map2[targetId].partners.push(nodeId);

      char2.treeData = map2;
      await saveCharacters(chars2);
      if (input) input.value = "";
      showNodeEditSidebar(charId, nodeId);
      redrawTree(charId);
    });
  });

  ["parents","partners","children"].forEach(role => {
    document.getElementById(`add-input-${role}`)?.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        wrap.querySelector(`.tree-add-btn[data-role="${role}"]`)?.click();
      }
    });
  });
}

// ══════════════════════════════════════════════════════════════════════
// TREE LAYOUT + SVG DRAWING
// ══════════════════════════════════════════════════════════════════════

// Wrap a name into ≤3 SVG <tspan> lines, breaking at spaces where possible
function wrapTreeLabel(name, maxChars) {
  if (name.length <= maxChars) return [name];

  // Helper: find best space-break index near the midpoint of a string
  function bestBreak(str) {
    const mid = Math.floor(str.length / 2);
    let best = -1, bestDist = Infinity;
    for (let i = 0; i < str.length; i++) {
      if (str[i] === " ") {
        const d = Math.abs(i - mid);
        if (d < bestDist) { bestDist = d; best = i; }
      }
    }
    return best;
  }

  const b1 = bestBreak(name);
  if (b1 === -1) {
    // No spaces at all — hard-break into two chunks
    return [name.slice(0, maxChars - 1) + "–", name.slice(maxChars - 1)];
  }

  const line1 = name.slice(0, b1);
  const rest  = name.slice(b1 + 1);

  if (rest.length <= maxChars) return [line1, rest];

  // Rest is still long — split it once more
  const b2 = bestBreak(rest);
  if (b2 === -1) {
    return [line1, rest.slice(0, maxChars - 1) + "–", rest.slice(maxChars - 1)];
  }
  return [line1, rest.slice(0, b2), rest.slice(b2 + 1)];
}

// ── Layout ────────────────────────────────────────────────────────────
// 1. Everybody gets a generation (row): parents above, children below, partners beside.
// 2. Partners in the same row are chained into a "unit" that moves as one block, so a
//    person with several partners keeps them all next to them.
// 3. Units are ordered and positioned with a few down/up passes (children sit under their
//    parents, parents over their children). Siblings keep the order of the parent's
//    "children" list. Spacing is solved without overlaps (isotonic regression).
function layoutFamilyTree(map, focalKey) {
  const STEP  = T.NODE_R * 2 + T.GAP_H;
  const EMPTY = { parents: [], partners: [], children: [] };
  const get   = n => map[n] || EMPTY;
  const mean  = a => a.reduce((s, v) => s + v, 0) / a.length;

  // 1. generations — BFS over the whole connected family
  const gen   = new Map([[focalKey, 0]]);
  const order = [focalKey];
  for (let qi = 0; qi < order.length; qi++) {
    const n = order[qi], g = gen.get(n), nd = get(n);
    const visit = (m, mg) => { if (map[m] && !gen.has(m)) { gen.set(m, mg); order.push(m); } };
    nd.parents.forEach(p  => visit(p, g - 1));
    nd.partners.forEach(p => visit(p, g));
    nd.children.forEach(c => visit(c, g + 1));
  }
  const disc = new Map(order.map((n, i) => [n, i]));
  const byDisc = (a, b) => disc.get(a) - disc.get(b);

  const rows = new Map();
  order.forEach(n => {
    const g = gen.get(n);
    if (!rows.has(g)) rows.set(g, []);
    rows.get(g).push(n);
  });
  const rowKeys = [...rows.keys()].sort((a, b) => a - b);

  // 2. partner units
  function chainOrder(comp) {
    if (comp.length < 2) return comp.slice();
    if (comp.length === 2) return comp.slice().sort(byDisc);
    const inComp = new Set(comp);
    const nbrs = n => get(n).partners.filter(p => inComp.has(p) && p !== n);   // list order = user's order
    // One person with several partners: partners left to right in the order of their list.
    const hubs = comp.filter(n => nbrs(n).length === comp.length - 1);
    if (hubs.length === 1 && comp.every(n => n === hubs[0] || nbrs(n).length === 1)) {
      const ps = nbrs(hubs[0]);
      return [ps[0], hubs[0], ...ps.slice(1)];
    }
    const start = comp.slice().sort((a, b) => nbrs(a).length - nbrs(b).length || byDisc(a, b))[0];
    const out = [], seen = new Set();
    (function walk(n) {
      seen.add(n); out.push(n);
      nbrs(n).forEach(p => { if (!seen.has(p)) walk(p); });
    })(start);
    comp.forEach(n => { if (!seen.has(n)) out.push(n); });
    return out;
  }
  const sibOf = u => {
    let best = Infinity;
    u.members.forEach(m => get(m).parents.forEach(p => {
      const i = get(p).children.indexOf(m);
      if (i >= 0 && i < best) best = i;
    }));
    return best;
  };

  const unitsByRow = new Map();
  rowKeys.forEach(g => {
    const names = rows.get(g), inRow = new Set(names), seen = new Set(), units = [];
    names.forEach(n => {
      if (seen.has(n)) return;
      const comp = [], stack = [n];
      seen.add(n);
      while (stack.length) {
        const x = stack.pop();
        comp.push(x);
        get(x).partners.forEach(p => { if (inRow.has(p) && !seen.has(p)) { seen.add(p); stack.push(p); } });
      }
      const u = { row: g, members: chainOrder(comp), cx: 0, sib: Infinity };
      u.sib = sibOf(u);
      units.push(u);
    });
    unitsByRow.set(g, units);
  });

  // 3. positions
  const xOf = new Map();
  const uw  = u => (u.members.length - 1) * STEP;

  // Put the units of one row (already in order) as close as possible to their desired
  // centres without overlapping: isotonic regression (pool adjacent violators) on the
  // offsets from a tightly packed row.
  function solveRow(units, desired) {
    const n = units.length;
    const offs = [];
    let o = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) o += (uw(units[i - 1]) + uw(units[i])) / 2 + STEP;
      offs.push(o);
    }
    const d = desired || offs.map(v => v - offs[n - 1] / 2);
    const blocks = [];
    for (let i = 0; i < n; i++) {
      const w = units[i].members.length;
      blocks.push({ sum: (d[i] - offs[i]) * w, w, cnt: 1 });
      while (blocks.length > 1) {
        const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
        if (a.sum / a.w > b.sum / b.w) { a.sum += b.sum; a.w += b.w; a.cnt += b.cnt; blocks.pop(); }
        else break;
      }
    }
    let i = 0;
    blocks.forEach(b => {
      const y = b.sum / b.w;
      for (let k = 0; k < b.cnt; k++, i++) {
        const u = units[i];
        u.cx = y + offs[i];
        u.members.forEach((m, j) => xOf.set(m, u.cx - uw(u) / 2 + j * STEP));
      }
    });
  }

  rowKeys.forEach(g => solveRow(unitsByRow.get(g), null));

  const centerOf = (u, role, delta) => {
    const xs = [];
    u.members.forEach(m => get(m)[role].forEach(p => {
      if (xOf.has(p) && gen.get(p) === gen.get(m) + delta) xs.push(xOf.get(p));
    }));
    return xs.length ? mean(xs) : null;
  };
  const q = v => Math.round(v * 2) / 2;
  const pass = (g, down) => {
    const items = unitsByRow.get(g).map(u => ({
      u, d: (down ? centerOf(u, "parents", -1) : centerOf(u, "children", 1)) ?? u.cx,
    }));
    const cmp = (a, b) => (q(a.d) - q(b.d)) || (a.u.sib - b.u.sib) || (a.u.cx - b.u.cx);

    // Siblings must stay in the order of their parent's "children" list, whatever else pulls
    // on them. Build "A before B" constraints and sort with them (smallest desired x first
    // among the units that are free to go next).
    const itemOf = new Map();
    items.forEach(it => it.u.members.forEach(m => itemOf.set(m, it)));
    const succ  = new Map(items.map(it => [it, new Set()]));
    const indeg = new Map(items.map(it => [it, 0]));
    const doneParents = new Set();
    items.forEach(it => it.u.members.forEach(m => get(m).parents.forEach(p => {
      if (doneParents.has(p)) return;
      doneParents.add(p);
      let prev = null;
      get(p).children.forEach(c => {
        const cur = itemOf.get(c);
        if (!cur) return;
        if (prev && prev !== cur && !succ.get(prev).has(cur)) {
          succ.get(prev).add(cur);
          indeg.set(cur, indeg.get(cur) + 1);
        }
        prev = cur;
      });
    })));
    const ordered = [], left = new Set(items);
    while (left.size) {
      let cand = [...left].filter(it => indeg.get(it) === 0);
      if (!cand.length) cand = [...left];          // contradictory lists: ignore the constraints
      cand.sort(cmp);
      const pick = cand[0];
      left.delete(pick);
      ordered.push(pick);
      succ.get(pick).forEach(n => indeg.set(n, indeg.get(n) - 1));
    }
    unitsByRow.set(g, ordered.map(i => i.u));
    solveRow(unitsByRow.get(g), ordered.map(i => i.d));
  };
  for (let it = 0; it < 6; it++) {
    rowKeys.slice(1).forEach(g => pass(g, true));
    rowKeys.slice(0, -1).reverse().forEach(g => pass(g, false));
  }
  rowKeys.slice(1).forEach(g => pass(g, true));

  // final coordinates
  let minX = Infinity;
  xOf.forEach(x => { minX = Math.min(minX, x); });
  const Y_TOP = T.NODE_R + 30;
  const pos = new Map();
  xOf.forEach((x, n) => pos.set(n, { x: x - minX, y: Y_TOP + (gen.get(n) - rowKeys[0]) * T.ROW_H }));
  const unitOf = new Map();
  unitsByRow.forEach(units => units.forEach(u => u.members.forEach((m, i) => unitOf.set(m, { u, i }))));
  return { pos, gen, unitOf };
}

// ── Pan / zoom ────────────────────────────────────────────────────────
let _treeView    = null;   // current viewBox { x, y, w, h }
let _treeBounds  = null;   // bounds of the drawn tree
let _treeTouched = false;  // user panned/zoomed -> don't auto-fit on redraw
let _treeFitW    = 1000;
let _treeResizeWired = false;

function treeRect() {
  const svg = document.getElementById("tree-svg");
  const r = svg ? svg.getBoundingClientRect() : null;
  return { w: r && r.width > 0 ? r.width : 800, h: r && r.height > 0 ? r.height : 520 };
}

function applyTreeView() {
  const svg = document.getElementById("tree-svg");
  if (!svg || !_treeView) return;
  const v = _treeView;
  svg.setAttribute("viewBox", `${v.x} ${v.y} ${v.w} ${v.h}`);
}

function fitTreeView() {
  const b = _treeBounds;
  if (!b) return;
  const r = treeRect();
  const s = Math.max(Math.max(b.w, T.MIN_VIEW_W) / r.w, b.h / r.h);
  const w = s * r.w, h = s * r.h;
  _treeView = { x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h };
  _treeFitW = w;
  _treeTouched = false;
  applyTreeView();
}

// factor < 1 zooms in, > 1 zooms out; px/py = zoom centre in screen px inside the svg
function zoomTree(factor, px, py) {
  if (!_treeView) return;
  const r = treeRect(), v = _treeView;
  const nw = Math.min(_treeFitW * 4, Math.max(_treeFitW * 0.12, v.w * factor));
  const f = nw / v.w, nh = v.h * f;
  const fx = (px ?? r.w / 2) / r.w, fy = (py ?? r.h / 2) / r.h;
  v.x += (v.w - nw) * fx;
  v.y += (v.h - nh) * fy;
  v.w = nw; v.h = nh;
  _treeTouched = true;
  applyTreeView();
}

function wireTreePanZoom(svg) {
  if (!svg) return;
  const pts = new Map();

  svg.addEventListener("pointerdown", e => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false });
  });

  svg.addEventListener("pointermove", e => {
    const p = pts.get(e.pointerId);
    if (!p || !_treeView) return;
    const r = svg.getBoundingClientRect();
    if (pts.size === 1) {
      if (!p.moved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 5) return;
      if (!p.moved) {
        p.moved = true;
        // capturing only once a real drag starts keeps plain clicks on nodes working
        try { svg.setPointerCapture(e.pointerId); } catch (_) {}
        svg.classList.add("panning");
      }
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      _treeView.x -= dx * _treeView.w / r.width;
      _treeView.y -= dy * _treeView.h / r.height;
      _treeTouched = true;
      applyTreeView();
    } else if (pts.size === 2) {
      const other = [...pts.entries()].find(([id]) => id !== e.pointerId)[1];
      const oldD = Math.hypot(p.x - other.x, p.y - other.y);
      p.x = e.clientX; p.y = e.clientY;
      const newD = Math.hypot(p.x - other.x, p.y - other.y);
      p.moved = true;
      if (oldD > 0 && newD > 0) {
        zoomTree(oldD / newD, (p.x + other.x) / 2 - r.left, (p.y + other.y) / 2 - r.top);
      }
    }
  });

  const end = e => {
    pts.delete(e.pointerId);
    if (!pts.size) svg.classList.remove("panning");
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);

  svg.addEventListener("wheel", e => {
    if (!(e.ctrlKey || e.metaKey)) return;       // plain scrolling still scrolls the page
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    zoomTree(Math.exp(e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  if (!_treeResizeWired) {
    _treeResizeWired = true;
    window.addEventListener("resize", () => {
      if (!document.getElementById("tree-svg") || !_treeView) return;
      if (!_treeTouched) fitTreeView();
      else { const r = treeRect(); _treeView.h = _treeView.w * r.h / r.w; applyTreeView(); }
    });
  }
}

// ── Drawing ───────────────────────────────────────────────────────────
function redrawTree(charId) {
  const svg = document.getElementById("tree-svg");
  if (!svg) return;
  const chars     = getViewCharacters();
  const character = chars.find(c => c.id === charId);
  if (!character) return;

  const vis      = buildVisibleTree(character, chars);
  const eff      = vis.eff;
  const map      = vis.map;
  const focalKey = character.id;
  const R        = T.NODE_R;
  const collapsedKey = new Map(vis.collapsed.map(c => [`${c.id}|${c.dir}`, c.count]));
  const get      = n => map[n] || { parents: [], partners: [], children: [] };
  const { pos, gen, unitOf } = layoutFamilyTree(map, focalKey);

  const LABEL_LINE_H = 15;
  let clipIdN = 0;
  const mkCid = () => `tc${++clipIdN}_${Date.now()}`;

  let defs   = `<defs><filter id="tree-desat"><feColorMatrix type="saturate" values="0"/></filter>`;
  let conns  = ``;
  let nodes_ = ``;
  let chips  = ``;
  let hasArc = false;

  const nameOf = id => (chars.find(c => c.id === id) || {}).name || "Unnamed";
  function getImg(id) {
    const m = chars.find(c => c.id === id);
    return m ? (m.titleImage || m.refImage || "") : "";
  }
  function getHref(id) {
    const m = chars.find(c => c.id === id && c.id !== charId);
    return m && !m.mini ? `character.html?id=${m.id}` : "";
  }

  function drawNode(nodeId, x, y, isFocal) {
    const name   = nameOf(nodeId);
    const r      = isFocal ? R + 4 : R;
    const cid    = mkCid();
    const img    = getImg(nodeId);
    const href   = getHref(nodeId);
    const init   = (name[0] || "?").toUpperCase();
    const via    = eff.via[nodeId];
    const dead   = !!(chars.find(c => c.id === nodeId) || {}).deceased;
    const lines  = wrapTreeLabel(dead ? `† ${name}` : name, T.LABEL_MAX);

    defs += `<clipPath id="${cid}"><circle cx="${x}" cy="${y}" r="${r}"/></clipPath>`;

    const imgEl = img
      ? `<image href="${escHtml(img)}" x="${x-r}" y="${y-r}" width="${r*2}" height="${r*2}" clip-path="url(#${cid})" preserveAspectRatio="xMidYMid slice"${dead ? ` filter="url(#tree-desat)" opacity="0.6"` : ""}/>`
      : `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central"
           font-family="Cormorant Garamond,serif" font-size="${Math.round(r*0.85)}"
           fill="var(--ink-light)"${dead ? ` opacity="0.6"` : ""}>${escHtml(init)}</text>`;

    // dashed ring = this person is on the tree only because of another profile
    const ring = isFocal ? `stroke="var(--ink)" stroke-width="2.5"`
               : via     ? `stroke="var(--ink-light)" stroke-width="1.5" stroke-dasharray="5 4"`
                         : `stroke="var(--border)" stroke-width="1.5"`;
    const clickable  = _treeEditMode || href || !isFocal;
    const cursor     = clickable ? `style="cursor:pointer"` : "";
    const dataEdit   = _treeEditMode ? `data-editnode="${escHtml(nodeId)}"` : "";
    const dataHref   = (!_treeEditMode && href) ? `data-href="${escHtml(href)}"` : "";
    const dataPerson = (!_treeEditMode && !href && !isFocal) ? `data-person-id="${escHtml(nodeId)}"` : "";
    const tipText    = [name + (dead ? " (deceased)" : ""), via ? `from ${via.name}'s tree` : ""].filter(Boolean).join(" — ");
    const tip        = (via || dead) ? `<title>${escHtml(tipText)}</title>` : "";

    const badge = _treeEditMode ? `
      <circle cx="${x+r-4}" cy="${y-r+4}" r="10" fill="var(--card)" stroke="var(--border)" stroke-width="1"/>
      <text x="${x+r-4}" y="${y-r+4}" text-anchor="middle" dominant-baseline="central"
        font-family="DM Sans,sans-serif" font-size="11" fill="var(--ink-mid)">✎</text>` : "";

    const labelY  = y + r + 16;
    const tspans  = lines.map((line, i) =>
      `<tspan x="${x}" dy="${i === 0 ? 0 : LABEL_LINE_H}">${escHtml(line)}</tspan>`
    ).join("");
    const labelEl = `<text x="${x}" y="${labelY}" text-anchor="middle"
        font-family="DM Sans,sans-serif" font-size="12" font-weight="${isFocal ? '600' : '400'}"
        fill="${isFocal ? 'var(--ink)' : dead ? 'var(--ink-light)' : 'var(--ink-mid)'}"
        stroke="var(--surface)" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${tspans}</text>`;

    // fold toggles: ▴ top-left = parents' side, ▾ bottom-left = children's side
    ["up", "down"].forEach(dir => {
      const k = `${nodeId}|${dir}`;
      const hiddenN = collapsedKey.get(k);
      const br = hiddenN ? null : treeBranchOf(eff.map, focalKey, nodeId, dir, vis.sideCache);
      if (!hiddenN && !br) return;
      const cxp = x - r * 0.72, cyp = dir === "up" ? y - r * 0.72 : y + r * 0.72;
      const side = dir === "up" ? "parents' side" : "children's side";
      const title = hiddenN
        ? `Show ${name}'s ${side} (${hiddenN} hidden on this tree)`
        : `Hide ${name}'s ${side} on this tree (${br.size} ${br.size === 1 ? "person" : "people"})`;
      const label = hiddenN ? `+${hiddenN}` : (dir === "up" ? "▴" : "▾");
      chips += `
        <g class="tree-fold${hiddenN ? " tree-fold--on" : ""}" data-fold-id="${escHtml(nodeId)}" data-fold-dir="${dir}" style="cursor:pointer">
          <title>${escHtml(title)}</title>
          <circle cx="${cxp}" cy="${cyp}" r="10"/>
          <text x="${cxp}" y="${cyp}" text-anchor="middle" dominant-baseline="central"
            font-family="DM Sans,sans-serif" font-size="${hiddenN ? 9 : 10}" font-weight="600">${escHtml(label)}</text>
        </g>`;
    });

    return `
      <g class="tree-node${dead ? " tree-node--dead" : ""}" ${cursor} ${dataEdit} ${dataHref} ${dataPerson}>
        ${tip}
        <circle cx="${x}" cy="${y}" r="${r}" fill="${dead ? 'var(--surface)' : 'var(--card)'}" ${ring}/>
        ${imgEl}
        ${badge}
        ${labelEl}
      </g>`;
  }

  const heart = (x, y) =>
    `<text x="${x}" y="${y}" text-anchor="middle" font-size="13" font-family="serif" fill="var(--ink-light)">♥</text>`;

  // ── partner lines ──
  const drawnPairs = new Set();
  pos.forEach((p, name) => {
    get(name).partners.forEach(other => {
      const o = pos.get(other);
      if (!o || p.y !== o.y) return;
      const k = [name, other].sort().join("|||");
      if (drawnPairs.has(k)) return;
      drawnPairs.add(k);
      const [l, r] = p.x <= o.x ? [p, o] : [o, p];
      const ua = unitOf.get(name), ub = unitOf.get(other);
      const adjacent = ua && ub && ua.u === ub.u && Math.abs(ua.i - ub.i) === 1;
      if (adjacent) {
        conns += `<line x1="${l.x + R}" y1="${l.y}" x2="${r.x - R}" y2="${r.y}" class="tree-conn tree-conn-partner"/>`
               + heart((l.x + r.x) / 2, l.y - 7);
      } else {
        // not next to each other (a person with 3+ partners): arc over the people in between
        hasArc = true;
        const top = l.y - R;
        conns += `<path d="M${l.x} ${top} C${l.x} ${top - 44},${r.x} ${top - 44},${r.x} ${top}" class="tree-conn tree-conn-partner"/>`
               + heart((l.x + r.x) / 2, top - 30);
      }
    });
  });

  // ── parent → children: children are grouped by their exact set of parents ──
  const groups = new Map();
  pos.forEach((_, child) => {
    const ps = get(child).parents.filter(p => pos.has(p) && gen.get(p) === gen.get(child) - 1);
    if (!ps.length) return;
    ps.sort((a, b) => pos.get(a).x - pos.get(b).x);
    const key = ps.join("|||");
    if (!groups.has(key)) groups.set(key, { parents: ps, children: [] });
    groups.get(key).children.push(child);
  });

  const staggerByRow = new Map();
  groups.forEach(gr => {
    const pPos = gr.parents.map(p => pos.get(p));
    const py   = pPos[0].y;
    const cy   = pos.get(gr.children[0]).y;
    const idx  = staggerByRow.get(py) || 0;
    staggerByRow.set(py, idx + 1);
    const busY = cy - R - 22 - (idx % 3) * 8;

    const ua = gr.parents.length === 2 ? unitOf.get(gr.parents[0]) : null;
    const ub = gr.parents.length === 2 ? unitOf.get(gr.parents[1]) : null;
    const isCouple = ua && ub && ua.u === ub.u && Math.abs(ua.i - ub.i) === 1 &&
                     get(gr.parents[0]).partners.includes(gr.parents[1]);

    const xs = gr.children.map(c => pos.get(c).x);
    if (isCouple) {
      const mx = (pPos[0].x + pPos[1].x) / 2;      // drop from the middle of the partner line
      conns += `<line x1="${mx}" y1="${py}" x2="${mx}" y2="${busY}" class="tree-conn"/>`;
      xs.push(mx);
    } else {
      pPos.forEach(pp => {
        conns += `<line x1="${pp.x}" y1="${py + R}" x2="${pp.x}" y2="${busY}" class="tree-conn"/>`;
        xs.push(pp.x);
      });
    }
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    if (maxX > minX) conns += `<line x1="${minX}" y1="${busY}" x2="${maxX}" y2="${busY}" class="tree-conn"/>`;
    gr.children.forEach(c => {
      const cp = pos.get(c);
      conns += `<line x1="${cp.x}" y1="${busY}" x2="${cp.x}" y2="${cp.y - R}" class="tree-conn"/>`;
    });
  });

  // ── nodes (focal last so it sits on top) ──
  pos.forEach((p, name) => { if (name !== focalKey) nodes_ += drawNode(name, p.x, p.y, false); });
  const fpos = pos.get(focalKey);
  if (fpos) nodes_ += drawNode(focalKey, fpos.x, fpos.y, true);

  defs += `</defs>`;

  const emptyHint = pos.size <= 1 && fpos ? `
    <text x="${fpos.x}" y="${fpos.y + R + 54}" text-anchor="middle"
      font-family="DM Sans,sans-serif" font-size="13" fill="var(--ink-light)">
      Turn on Edit mode and click this node to add family members
    </text>` : "";

  // bounds of everything drawn, for fit-to-view
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  pos.forEach(p => {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  });
  const topPad = hasArc ? 90 : 36, botPad = 16 + LABEL_LINE_H * 2 + 28;
  _treeBounds = {
    x: minX - (R + 4) - 50,
    y: minY - (R + 4) - topPad,
    w: (maxX - minX) + 2 * (R + 4) + 100,
    h: (maxY - minY) + 2 * (R + 4) + topPad + botPad,
  };

  svg.innerHTML = defs + conns + nodes_ + chips + emptyHint;
  if (!_treeTouched || !_treeView) fitTreeView(); else applyTreeView();

  svg.querySelectorAll("[data-href]").forEach(el => {
    el.addEventListener("click", () => window.location.href = el.getAttribute("data-href"));
  });
  wirePersonLinks(svg, charId);

  svg.querySelectorAll("[data-fold-id]").forEach(el => {
    el.addEventListener("click", e => {
      e.stopPropagation();
      toggleTreeBranch(charId, el.getAttribute("data-fold-id"), el.getAttribute("data-fold-dir"));
    });
  });

  if (_treeEditMode) {
    svg.querySelectorAll("[data-editnode]").forEach(el => {
      el.addEventListener("click", () => {
        showNodeEditSidebar(_treeCharId, el.getAttribute("data-editnode"));
      });
    });
  }
}


// ══════════════════════════════════════════════════════════════════════
// SHARED: sentence boundary + expand/collapse
// ══════════════════════════════════════════════════════════════════════

function findSentenceBoundary(text, limit) {
  const sentenceEnd = /[.!?]/;
  for (let i = Math.min(limit, text.length - 1); i >= limit * 0.5; i--) {
    if (sentenceEnd.test(text[i])) {
      const rest = text.slice(i + 1).trimStart();
      if (!rest || /^[A-Z"'«\u2018\u201C]/.test(rest) || rest[0] === "\n") {
        return i + 1;
      }
    }
  }
  let cut = limit;
  while (cut < text.length && text[cut] !== " " && text[cut] !== "\n") cut++;
  return cut;
}

function wireExpandable(block) {
  const ellipsis = block.querySelector(".ex-ellipsis");
  const readmore = block.querySelector(".ex-readmore");
  const hidden   = block.querySelector(".ex-hidden");
  const collapse = block.querySelector(".ex-collapse");
  hidden.style.display   = "none";
  collapse.style.display = "none";
  block.querySelectorAll(".expandable-link").forEach(link => {
    link.addEventListener("click", () => {
      const isExpanded = hidden.style.display !== "none";
      if (!isExpanded) {
        hidden.style.display   = "inline";
        collapse.style.display = "inline";
        ellipsis.style.display = "none";
        readmore.style.display = "none";
      } else {
        hidden.style.display   = "none";
        collapse.style.display = "none";
        ellipsis.style.display = "inline";
        readmore.style.display = "inline";
        block.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  });
}

// ══════════════════════════════════════════════════════════════════════
// RELATIONSHIPS
// ══════════════════════════════════════════════════════════════════════

const REL_TRUNCATE = 1000;

function renderRelationships(relationships, currentId) {
  const panel = document.getElementById("panel-relationships");
  if (!panel) return;

  if (!relationships || !relationships.length) {
    panel.innerHTML = `
      <p class="rel-empty">No relationships added yet.
        <button class="rel-empty-add-btn" onclick="document.getElementById('edit-relationships-btn').click()">Add some</button>
      </p>`;
    return;
  }

  const allChars = getCharacters();
  const cards = relationships.map(rel => {
    // Links are by id; the name shown is the character's current name.
    const match = rel.charId && rel.charId !== currentId ? allChars.find(c => c.id === rel.charId) : null;
    // A full profile links to its page; a mini profile opens a popup; an unlinked row is plain text.
    const full = match && !match.mini ? match : null;
    const shown = match ? (match.name || "Unnamed") : (rel.name || "Unknown");
    const pName = escHtml(shown);
    const nameHtml = (full
      ? `<a href="character.html?id=${escHtml(full.id)}" class="rel-name rel-name-link">${pName}</a>`
      : match
        ? `<a href="#" class="rel-name rel-name-link" data-person-id="${escHtml(match.id)}">${pName}</a>`
        : `<span class="rel-name">${pName}</span>`)
      + (!full && rel.link ? `<a href="${escHtml(rel.link)}" class="rel-ext-link" target="_blank" rel="noopener" title="Open link">↗</a>` : "");
    const canonLabel = rel.canon === "canon"
      ? `<span class="rel-canon rel-canon--yes">canon</span>`
      : rel.canon === "noncanon"
        ? `<span class="rel-canon rel-canon--no">OC</span>`
        : "";
    const desc = rel.description || "";
    let descHtml = "";
    if (!desc) {
      descHtml = "";
    } else if (desc.length <= REL_TRUNCATE) {
      descHtml = `<p class="rel-desc char-formatted">${escHtml(desc)}</p>`;
    } else {
      const cutoff  = findSentenceBoundary(desc, REL_TRUNCATE);
      const visible = desc.slice(0, cutoff).trimEnd();
      const rest    = desc.slice(cutoff).trimStart();
      descHtml = `
        <div class="ex-block rel-desc char-formatted">
          <span class="ex-visible">${escHtml(visible)}</span><!--
          --><span class="ex-ellipsis"> …</span><!--
          --> <span class="ex-readmore"><span class="expandable-link" data-action="expand">read more</span></span>
          <span class="ex-hidden">${escHtml(rest)}</span><!--
          --> <span class="ex-collapse"><span class="expandable-link" data-action="collapse">collapse</span></span>
        </div>`;
    }
    const avatarImg = match && (match.titleImage || match.refImage)
      ? `<img src="${escHtml(match.titleImage || match.refImage)}" class="rel-avatar" alt="" />`
      : `<div class="rel-avatar rel-avatar-placeholder">${escHtml((shown[0] || "?").toUpperCase())}</div>`;
    const avatarHtml = full
      ? `<a href="character.html?id=${escHtml(full.id)}" class="rel-avatar-link">${avatarImg}</a>`
      : match
        ? `<a href="#" class="rel-avatar-link" data-person-id="${escHtml(match.id)}">${avatarImg}</a>`
        : `<span class="rel-avatar-link">${avatarImg}</span>`;
    return `
      <div class="rel-card">
        <div class="rel-card-header">
          ${avatarHtml}
          <div class="rel-card-meta">
            <div class="rel-name-row">${nameHtml}${canonLabel}</div>
            ${rel.type ? `<span class="rel-type">${escHtml(rel.type)}</span>` : ""}
          </div>
        </div>
        ${descHtml}
      </div>`;
  }).join("");

  panel.innerHTML = `<div class="rel-grid">${cards}</div>`;
  panel.querySelectorAll(".ex-block").forEach(block => wireExpandable(block));
  wirePersonLinks(panel, currentId);
}

// ══════════════════════════════════════════════════════════════════════
// RELATIONSHIP EDITOR MODAL
// ══════════════════════════════════════════════════════════════════════

let relEditingCharId = null;

function openRelationshipEditor(charId) {
  const overlay = document.getElementById("rel-editor-overlay");
  if (!overlay) return;
  if (window.TL && window.TL.blockEdit && window.TL.blockEdit()) return;
  relEditingCharId = charId;
  const characters = getCharacters();
  const character  = characters.find(c => c.id === charId);
  ensureDatalist("rel-name-list", peopleOptionsHtml(characters, charId));
  const idx = buildPeopleIndex(characters);
  const tbody = document.getElementById("rel-editor-rows");
  if (tbody) {
    tbody.innerHTML = "";
    (character?.relationships || []).forEach(rel => addRelRow(rel, characters, idx));
  }
  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeRelationshipEditor() {
  document.getElementById("rel-editor-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
  relEditingCharId = null;
}

function addRelRow(rel, chars, idx) {
  rel = rel || {};
  chars = chars || getCharacters();
  idx   = idx   || buildPeopleIndex(chars);
  const tbody = document.getElementById("rel-editor-rows");
  if (!tbody) return;
  const person = rel.charId ? chars.find(c => c.id === rel.charId) : null;
  const label  = person ? idx.labelOf.get(person.id) : (rel.name || "");
  const tr = document.createElement("tr");
  tr.classList.add("rel-editor-row");
  tr.dataset.charId    = person ? person.id : "";
  tr.dataset.origLabel = label;
  tr.innerHTML = `
    <td class="rel-editor-cell rel-editor-cell--name">
      <input type="text" class="rel-r-name" placeholder="Name" list="rel-name-list" autocomplete="off" value="${escHtml(label)}" />
    </td>
    <td class="rel-editor-cell rel-editor-cell--type">
      <input type="text" class="rel-r-type" placeholder="e.g. best friend, rival" value="${escHtml(rel.type || "")}" />
    </td>
    <td class="rel-editor-cell rel-editor-cell--canon">
      <select class="rel-r-canon">
        <option value=""         ${!rel.canon                   ? "selected" : ""}>—</option>
        <option value="canon"    ${rel.canon === "canon"        ? "selected" : ""}>Canon character</option>
        <option value="noncanon" ${rel.canon === "noncanon"     ? "selected" : ""}>OC</option>
      </select>
    </td>
    <td class="rel-editor-cell rel-editor-cell--link">
      <input type="url" class="rel-r-link" placeholder="https://… (optional)" value="${escHtml(rel.link || "")}" />
    </td>
    <td class="rel-editor-cell rel-editor-cell--desc">
      <textarea class="rel-r-desc" rows="2" placeholder="Short description…">${escHtml(rel.description || "")}</textarea>
    </td>
    <td class="rel-editor-cell rel-editor-cell--rm">
      <button type="button" class="rm-rel-row" title="Remove">✕</button>
    </td>
  `;
  tr.querySelector(".rm-rel-row").addEventListener("click", () => tr.remove());
  tbody.appendChild(tr);
}

async function handleRelFormSubmit(e) {
  e.preventDefault();
  const charId = relEditingCharId;
  if (!charId) return;
  const rows = Array.from(document.querySelectorAll("#rel-editor-rows .rel-editor-row"));
  const all = rows.map(tr => ({
    tr,
    name:        (tr.querySelector(".rel-r-name")?.value  || "").trim(),
    type:        (tr.querySelector(".rel-r-type")?.value  || "").trim(),
    canon:       (tr.querySelector(".rel-r-canon")?.value || ""),
    link:        (tr.querySelector(".rel-r-link")?.value  || "").trim(),
    description: (tr.querySelector(".rel-r-desc")?.value  || "").trim(),
  }));
  // Don't silently throw away rows that have content but no name
  if (all.some(r => !r.name && (r.type || r.link || r.description))) {
    alert("Every relationship needs a name — fill in the Name column (or remove the row) before saving.");
    return;
  }
  const entries = all.filter(r => r.name);
  const characters = getCharacters();
  const idx = characters.findIndex(c => c.id === charId);
  if (idx === -1) {
    alert("Couldn't find this character in storage. Try reloading the page.");
    return;
  }
  const self = characters[idx];
  const people = buildPeopleIndex(characters);

  // Resolve each typed name to a character id.
  const unknown = [], ambiguous = [];
  entries.forEach(r => {
    const prev = r.tr.dataset.charId ? characters.find(c => c.id === r.tr.dataset.charId) : null;
    if (prev && r.name === r.tr.dataset.origLabel) { r.person = prev; return; }   // untouched row
    const found = findPeople(characters, r.name, people);
    if (found.length === 1) r.person = found[0];
    else if (found.length > 1) ambiguous.push(r.name);
    else unknown.push(r.name);
  });
  if (ambiguous.length) {
    alert(`More than one character is called: ${[...new Set(ambiguous)].join(", ")}.\nPick one from the suggestions (the entries with the fandom in brackets).`);
    return;
  }
  if (entries.some(r => r.person && r.person.id === charId)) {
    alert("A character can't have a relationship with themselves.");
    return;
  }
  if (unknown.length) {
    const created = new Map();
    entries.forEach(r => {
      if (r.person) return;
      const k = normName(r.name);
      if (!created.has(k)) {
        const mini = makeMini(r.name, self);
        characters.push(mini);
        created.set(k, mini);
      }
      r.person = created.get(k);
    });
  }

  const relationships = entries.map(r => ({
    charId:      r.person.id,
    name:        r.person.name,      // cached for display if the character is ever deleted
    type:        r.type,
    canon:       r.canon,
    link:        r.link,
    description: r.description,
  }));
  self.relationships = relationships;
  self.updatedAt = new Date().toISOString();
  // Persist first (saveCharacters writes localStorage synchronously), then touch the UI,
  // so a rendering problem can never stop the data being saved.
  const saving = saveCharacters(characters);
  closeRelationshipEditor();
  try { renderRelationships(relationships, charId); } catch (err) { console.error(err); }
  try { if (document.getElementById("tree-svg")) { if (!_treeEditMode) showTreeDefaultSidebar(charId); redrawTree(charId); } } catch (err) { console.error(err); }
  const ok = await saving;
  if (!ok) alert("The relationships couldn't be saved. Check the sync icon / your connection and try again.");
}

// ══════════════════════════════════════════════════════════════════════
// BACKGROUND / HISTORY
// ══════════════════════════════════════════════════════════════════════

const TRUNCATE_CHARS = 2000;

function renderBackgroundHistory(background, history) {
  const container = document.getElementById("char-bg-history-container");
  if (!container) return;
  let fullText = background || "";
  if (history && !fullText.includes(history)) {
    fullText = [fullText, history].filter(Boolean).join("\n\n");
  }
  if (!fullText) { container.innerHTML = ""; return; }
  if (fullText.length <= TRUNCATE_CHARS) {
    container.innerHTML = `<p class="char-body char-formatted">${escHtml(fullText)}</p>`;
    return;
  }
  const cutoff  = findSentenceBoundary(fullText, TRUNCATE_CHARS);
  const visible = fullText.slice(0, cutoff).trimEnd();
  const rest    = fullText.slice(cutoff).trimStart();
  container.innerHTML = `
    <div class="ex-block char-body char-formatted">
      <span class="ex-visible">${escHtml(visible)}</span><!--
      --><span class="ex-ellipsis"> …</span><!--
      --> <span class="ex-readmore"><span class="expandable-link" data-action="expand">click here to read more</span></span>
      <span class="ex-hidden">${escHtml(rest)}</span><!--
      --> <span class="ex-collapse"><span class="expandable-link" data-action="collapse">collapse</span></span>
    </div>
  `;
  container.querySelectorAll(".ex-block").forEach(block => wireExpandable(block));
}

// ══════════════════════════════════════════════════════════════════════
// OVERVIEW EDITOR MODAL
// ══════════════════════════════════════════════════════════════════════

let _overviewEditingCharId = null;

function openOverviewEditor(charId) {
  const overlay = document.getElementById("overview-editor-overlay");
  if (!overlay) return;
  _overviewEditingCharId = charId;
  const character = getCharacters().find(c => c.id === charId);
  const ovEl = document.getElementById("oef-overview");
  const bgEl = document.getElementById("oef-background");
  if (ovEl) ovEl.value = character?.overview  || "";
  if (bgEl) bgEl.value = character?.background || "";
  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeOverviewEditor() {
  document.getElementById("overview-editor-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
  _overviewEditingCharId = null;
}

async function handleOverviewFormSubmit(e) {
  e.preventDefault();
  if (!_overviewEditingCharId) return;
  const overview   = (document.getElementById("oef-overview")?.value  || "").trim();
  const background = (document.getElementById("oef-background")?.value || "").trim();
  const characters = getCharacters();
  const idx = characters.findIndex(c => c.id === _overviewEditingCharId);
  if (idx !== -1) {
    characters[idx].overview   = overview;
    characters[idx].background = background;
    characters[idx].history    = "";
    characters[idx].updatedAt  = new Date().toISOString();
  }
  closeOverviewEditor();
  setFormattedText("char-overview", overview);
  renderBackgroundHistory(background, "");
  await saveCharacters(characters);
}

// ══════════════════════════════════════════════════════════════════════
// GALLERY EDITOR MODAL
// ══════════════════════════════════════════════════════════════════════

let _galleryEditingCharId = null;

function addGalleryEditorRow(item) {
  item = item || {};
  const tbody = document.getElementById("gallery-editor-rows");
  if (!tbody) return;
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="text" class="g-src"        placeholder="Image URL"          value="${escHtml(item.src        || "")}" /></td>
    <td><input type="text" class="g-caption"    placeholder="Caption"            value="${escHtml(item.caption    || "")}" /></td>
    <td><input type="text" class="g-characters" placeholder="Names, comma-sep." list="tag-names-list" autocomplete="off" value="${escHtml(tagsToText(item))}" /></td>
    <td><input type="text" class="g-year"       placeholder="Year" style="width:70px" value="${escHtml(item.year || "")}" /></td>
    <td><button type="button" class="rm-gallery-row">✕</button></td>
  `;
  tr.querySelector(".rm-gallery-row").addEventListener("click", () => tr.remove());
  tbody.appendChild(tr);
}

function openGalleryEditor(charId, addRow) {
  const overlay = document.getElementById("gallery-editor-overlay");
  if (!overlay) return;
  _galleryEditingCharId = charId;
  ensureDatalist("tag-names-list", peopleOptionsHtml(getCharacters(), charId));
  const character = getCharacters().find(c => c.id === charId);
  const tbody = document.getElementById("gallery-editor-rows");
  if (tbody) {
    tbody.innerHTML = "";
    (character?.gallery || []).forEach(item => addGalleryEditorRow(item));
    if (addRow) addGalleryEditorRow();
  }
  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeGalleryEditor() {
  document.getElementById("gallery-editor-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
  _galleryEditingCharId = null;
}

async function handleGalleryFormSubmit(e) {
  e.preventDefault();
  if (!_galleryEditingCharId) return;
  const characters = getCharacters();
  const rows = Array.from(document.querySelectorAll("#gallery-editor-rows tr")).map(tr => ({
    src:     (tr.querySelector(".g-src")?.value        || "").trim(),
    caption: (tr.querySelector(".g-caption")?.value    || "").trim(),
    tags:    (tr.querySelector(".g-characters")?.value || "").trim(),
    year:    (tr.querySelector(".g-year")?.value       || "").trim(),
  })).filter(g => g.src);

  // Tags must match characters that exist; they are stored as ids.
  const problems = [];
  const gallery = rows.map(g => {
    const r = resolveTagText(g.tags, characters, _galleryEditingCharId);
    const p = tagProblems(r);
    if (p) problems.push(`"${g.caption || g.src}": ${p}`);
    return { src: g.src, caption: g.caption, characterIds: r.ids, year: g.year };
  });
  if (problems.length) {
    alert("Some tags don't match a character on this site:\n\n" + problems.join("\n\n"));
    return;
  }

  const idx = characters.findIndex(c => c.id === _galleryEditingCharId);
  if (idx !== -1) {
    characters[idx].gallery   = gallery;
    characters[idx].updatedAt = new Date().toISOString();
  }
  const editedId = _galleryEditingCharId;
  closeGalleryEditor();
  renderGallery(gallery, editedId);
  await saveCharacters(characters);
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value || "";
}

function setFormattedText(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = value || "";
  el.classList.add("char-formatted");
}

// ══════════════════════════════════════════════════════════════════════
// GALLERY
// ══════════════════════════════════════════════════════════════════════

function renderGallery(ownGallery, currentCharId) {
  const grid = document.querySelector("#gallery .gallery-grid");
  if (!grid) return;
  const allChars    = getCharacters();
  const currentChar = allChars.find(c => c.id === currentCharId);
  const taggedImages = [];
  allChars.forEach(c => {
    if (c.id === currentCharId) return;
    (c.gallery || []).forEach(item => {
      if ((item.characterIds || []).includes(currentCharId)) {
        taggedImages.push({ ...item, _fromChar: c.name });
      }
    });
  });
  const combined = [...ownGallery, ...taggedImages];
  combined.sort((a, b) => (parseInt(b.year) || 0) - (parseInt(a.year) || 0));
  renderMasonry(grid, combined, "No gallery images yet.", item => `
      <div class="gallery-meta">
        <span class="gallery-caption">${escHtml(item.caption || "")}</span>
        <div class="gallery-meta-right">
          ${item._fromChar ? `<span class="gallery-shared-tag" title="Uploaded to ${escHtml(item._fromChar)}'s gallery">w/ ${escHtml(item._fromChar)}</span>` : ""}
          ${item.year ? `<span class="gallery-year">${escHtml(item.year)}</span>` : ""}
        </div>
      </div>`);
}

// ══════════════════════════════════════════════════════════════════════
// MASONRY + LIGHTBOX
// ══════════════════════════════════════════════════════════════════════

// Items are spread over flex columns (shortest column first) instead of CSS multi-column,
// which flickered on hover and split item frames/shadows across columns.
function renderMasonry(grid, items, emptyMsg, metaFn) {
  grid._items = items;
  if (!items.length) {
    grid._nodes = null;
    grid.innerHTML = `<p style='padding:1rem;opacity:.5;font-style:italic'>${emptyMsg}</p>`;
    return;
  }
  grid._nodes = items.map((item, i) => {
    const el = document.createElement("div");
    el.className = "gallery-item";
    el.innerHTML = `
      <div class="gallery-img-wrap"><img src="${escHtml(item.src)}" alt="${escHtml(item.caption || "")}" /></div>
      ${metaFn(item)}`;
    el.querySelector(".gallery-img-wrap").addEventListener("click", () => openLightbox(grid._items, i));
    el.querySelector("img").addEventListener("load", () => scheduleMasonry(grid));
    return el;
  });
  layoutMasonry(grid);
}

function layoutMasonry(grid) {
  const nodes = grid._nodes;
  if (!nodes) return;
  const gap = 20;
  const w = grid.clientWidth || 800;
  const n = w < 520 ? 1 : Math.max(1, Math.min(3, Math.floor((w + gap) / (260 + gap))));
  const cols = [];
  const heights = [];
  grid.innerHTML = "";
  for (let i = 0; i < n; i++) {
    const c = document.createElement("div");
    c.className = "gallery-col";
    grid.appendChild(c);
    cols.push(c);
    heights.push(0);
  }
  nodes.forEach(node => {
    let k = 0;
    for (let i = 1; i < n; i++) if (heights[i] < heights[k] - 1) k = i;
    cols[k].appendChild(node);
    heights[k] += node.offsetHeight + gap;
  });
}

function scheduleMasonry(grid) {
  clearTimeout(grid._mTimer);
  grid._mTimer = setTimeout(() => layoutMasonry(grid), 120);
}

let _lbEl = null, _lbItems = [], _lbIdx = 0;

function ensureLightbox() {
  if (_lbEl) return _lbEl;
  const el = document.createElement("div");
  el.className = "lightbox";
  el.innerHTML = `
    <button type="button" class="lightbox-btn lightbox-close" aria-label="Close">✕</button>
    <button type="button" class="lightbox-btn lightbox-prev" aria-label="Previous">‹</button>
    <button type="button" class="lightbox-btn lightbox-next" aria-label="Next">›</button>
    <figure class="lightbox-figure">
      <img class="lightbox-img" alt="" />
      <figcaption class="lightbox-caption"></figcaption>
    </figure>`;
  document.body.appendChild(el);
  el.addEventListener("click", e => {
    const t = e.target;
    if (t === el || t.classList.contains("lightbox-figure") || t.classList.contains("lightbox-img")) closeLightbox();
  });
  el.querySelector(".lightbox-close").addEventListener("click", closeLightbox);
  el.querySelector(".lightbox-prev").addEventListener("click", () => showLightbox(_lbIdx - 1));
  el.querySelector(".lightbox-next").addEventListener("click", () => showLightbox(_lbIdx + 1));
  document.addEventListener("keydown", e => {
    if (!el.classList.contains("open")) return;
    if (e.key === "Escape") closeLightbox();
    else if (e.key === "ArrowLeft")  showLightbox(_lbIdx - 1);
    else if (e.key === "ArrowRight") showLightbox(_lbIdx + 1);
  });
  _lbEl = el;
  return el;
}

function showLightbox(idx) {
  const n = _lbItems.length;
  if (!n) return;
  _lbIdx = ((idx % n) + n) % n;
  const item = _lbItems[_lbIdx];
  const el = ensureLightbox();
  const img = el.querySelector(".lightbox-img");
  img.src = item.src;
  img.alt = item.caption || "";
  const bits = [];
  if (item.caption) bits.push(escHtml(item.caption));
  if (item.artist)  bits.push("Art by " + escHtml(item.artist));
  if (item._fromChar) bits.push("w/ " + escHtml(item._fromChar));
  if (item.year)    bits.push(escHtml(item.year));
  el.querySelector(".lightbox-caption").innerHTML = bits.join(" · ");
  el.classList.toggle("single", n < 2);
}

function openLightbox(items, idx) {
  _lbItems = items || [];
  const el = ensureLightbox();
  showLightbox(idx);
  el.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeLightbox() {
  _lbEl?.classList.remove("open");
  document.body.style.overflow = "";
}

// ══════════════════════════════════════════════════════════════════════
// ART BY OTHERS
// ══════════════════════════════════════════════════════════════════════

function renderOtherArt(items) {
  const grid = document.getElementById("otherart-grid");
  if (!grid) return;
  const sorted = [...(items || [])].sort((a, b) => (parseInt(b.year) || 0) - (parseInt(a.year) || 0));
  renderMasonry(grid, sorted, "No art by others yet.", item => `
      <div class="gallery-meta">
        <div>
          <span class="gallery-caption">${escHtml(item.caption || "")}</span>
          ${item.artist ? `<div class="gallery-artist">Art by ${escHtml(item.artist)}</div>` : ""}
        </div>
        <div class="gallery-meta-right">
          ${item.year ? `<span class="gallery-year">${escHtml(item.year)}</span>` : ""}
        </div>
      </div>`);
}

let _otherArtEditingCharId = null;

function addOtherArtEditorRow(item) {
  item = item || {};
  const tbody = document.getElementById("otherart-editor-rows");
  if (!tbody) return;
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="text" class="oa-src"     placeholder="Image URL" value="${escHtml(item.src     || "")}" /></td>
    <td><input type="text" class="oa-caption" placeholder="Caption"   value="${escHtml(item.caption || "")}" /></td>
    <td><input type="text" class="oa-artist"  placeholder="Artist"    value="${escHtml(item.artist  || "")}" /></td>
    <td><input type="text" class="oa-year"    placeholder="Year" style="width:70px" value="${escHtml(item.year || "")}" /></td>
    <td><button type="button" class="rm-gallery-row">✕</button></td>
  `;
  tr.querySelector(".rm-gallery-row").addEventListener("click", () => tr.remove());
  tbody.appendChild(tr);
}

function openOtherArtEditor(charId, addRow) {
  const overlay = document.getElementById("otherart-editor-overlay");
  if (!overlay) return;
  _otherArtEditingCharId = charId;
  const character = getCharacters().find(c => c.id === charId);
  const tbody = document.getElementById("otherart-editor-rows");
  if (tbody) {
    tbody.innerHTML = "";
    (character?.otherArt || []).forEach(item => addOtherArtEditorRow(item));
    if (addRow) addOtherArtEditorRow();
  }
  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeOtherArtEditor() {
  document.getElementById("otherart-editor-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
  _otherArtEditingCharId = null;
}

async function handleOtherArtFormSubmit(e) {
  e.preventDefault();
  if (!_otherArtEditingCharId) return;
  const charId = _otherArtEditingCharId;
  const otherArt = Array.from(document.querySelectorAll("#otherart-editor-rows tr")).map(tr => ({
    src:     (tr.querySelector(".oa-src")?.value     || "").trim(),
    caption: (tr.querySelector(".oa-caption")?.value || "").trim(),
    artist:  (tr.querySelector(".oa-artist")?.value  || "").trim(),
    year:    (tr.querySelector(".oa-year")?.value    || "").trim(),
  })).filter(g => g.src);
  const characters = getCharacters();
  const idx = characters.findIndex(c => c.id === charId);
  if (idx !== -1) {
    characters[idx].otherArt  = otherArt;
    characters[idx].updatedAt = new Date().toISOString();
  }
  closeOtherArtEditor();
  renderOtherArt(otherArt);
  await saveCharacters(characters);
}

function openCharPageEditor(id) {
  if (window.TL && window.TL.blockEdit && window.TL.blockEdit()) return;
  openEditor(id);
}

// ══════════════════════════════════════════════════════════════════════
// INDEX PAGE
// ══════════════════════════════════════════════════════════════════════

async function loadIndexPage() {
  const container = document.getElementById("char-sections-container");
  if (!container) return;

  updateSettingsBtnStyle();
  const editParam = new URLSearchParams(window.location.search).get("edit");

  if (isConnected()) {
    setStatus("syncing");
    renderIndexSections(container);
    await loadFromGist();
    renderIndexSections(container);
  } else {
    setStatus("off");
    renderIndexSections(container);
    if (!localStorage.getItem("oc_banner_dismissed")) {
      setTimeout(() => {
        const banner = document.getElementById("sync-banner");
        if (banner) banner.style.display = "flex";
      }, 600);
    }
  }

  document.getElementById("add-char-btn")?.addEventListener("click",    () => openEditor(null));
  document.getElementById("nav-add-btn")?.addEventListener("click",     () => openEditor(null));
  document.getElementById("nav-settings-btn")?.addEventListener("click", openSetup);
  document.getElementById("setup-close")?.addEventListener("click",  closeSetup);
  document.getElementById("setup-save")?.addEventListener("click",   handleSetupSave);
  document.getElementById("setup-clear")?.addEventListener("click",  handleSetupClear);
  document.getElementById("setup-overlay")?.addEventListener("click", e => { if (e.target.id === "setup-overlay") closeSetup(); });
  document.getElementById("sync-banner-btn")?.addEventListener("click", () => {
    document.getElementById("sync-banner").style.display = "none";
    openSetup();
  });
  document.getElementById("sync-banner-dismiss")?.addEventListener("click", () => {
    document.getElementById("sync-banner").style.display = "none";
    localStorage.setItem("oc_banner_dismissed", "1");
  });
  document.getElementById("search-input")?.addEventListener("input", e => {
    renderIndexSections(container, e.target.value.trim().toLowerCase());
  });

  if (editParam) {
    const url = new URL(window.location.href);
    url.searchParams.delete("edit");
    window.history.replaceState({}, "", url.toString());
    openEditor(editParam);
  }
}

// ══════════════════════════════════════════════════════════════════════
// CAROUSEL-STYLE INDEX SECTIONS
// ══════════════════════════════════════════════════════════════════════

// ── Search ────────────────────────────────────────────────────────────
// Lower-cases and strips accents, so "rene" finds "René".
function foldText(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// Everything about a character that search should look at, in priority order.
function searchFields(c) {
  const out = [{ label: "name", text: c.name || "" }];
  if (c.nicknames) out.push({ label: "nickname", text: c.nicknames });
  const fromDetails = (keys, label) => (c.details || []).forEach(d => {
    const k = (d.key || "").toLowerCase(), l = (d.label || "").toLowerCase();
    if (keys.includes(k) || keys.includes(l)) out.push({ label, text: d.value || "" });
  });
  fromDetails(["nickname", "nicknames"], "nickname");
  fromDetails(["alias", "aliases"], "alias");
  fromDetails(["fullname", "full legal name", "full name"], "full name");
  out.push(
    { label: "fandom",     text: c.fandom || "" },
    { label: "occupation", text: c.occupation || "" },
    { label: "heritage",   text: c.heritage || "" },
  );
  return out.filter(f => String(f.text).trim());
}

// null = no match. Otherwise { hint } where hint is null for plain name/fandom matches,
// or { label, text } (e.g. nickname: "Lu") to show on the card.
// Several words can match different fields ("rose tolkien").
function searchMatch(c, query) {
  const tokens = foldText(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return { hint: null };
  const fields = searchFields(c).map(f => ({ ...f, folded: foldText(f.text) }));
  let hint = null;
  for (const t of tokens) {
    const f = fields.find(x => x.folded.includes(t));
    if (!f) return null;
    if (!hint && f.label !== "name" && f.label !== "fandom") {
      const parts = String(f.text).split(/[,;\/]/).map(s => s.trim()).filter(Boolean);
      const part  = parts.find(p => foldText(p).includes(t)) || String(f.text).trim();
      hint = { label: f.label, text: part.length > 40 ? part.slice(0, 38) + "…" : part };
    }
  }
  return { hint };
}

function renderIndexSections(container, filter) {
  filter = filter || "";
  let characters = getCharacters().filter(c => !c.mini);
  const totalBadge = document.getElementById("total-char-count");
  if (totalBadge) {
    const n = characters.length;
    totalBadge.textContent = `${n} character${n !== 1 ? "s" : ""}`;
  }
  // Search looks at names, nicknames, aliases, full names, fandom, occupation and heritage.
  // `matches` remembers *why* a card matched so non-name matches get a small hint.
  let matches = null;
  if (filter) {
    matches = new Map();
    characters = characters.filter(c => {
      const m = searchMatch(c, filter);
      if (m) matches.set(c.id, m.hint);
      return !!m;
    });
  }
  if (!characters.length) {
    container.innerHTML = `<p class="empty-state" style="padding:1rem 0">${filter ? "No characters match your search." : "No characters yet. Add one!"}</p>`;
    return;
  }

  let sections = [];

  if (!filter) {
    const recentlySorted = [...characters]
      .sort((a, b) => (b.updatedAt || b.id || "").localeCompare(a.updatedAt || a.id || ""))
      .slice(0, 10);
    sections.push({ title: "Recently Edited", chars: recentlySorted });
  }

  const fandoms = {};
  characters.forEach(c => {
    const fandom = (c.fandom || "").trim() || "Uncategorized";
    if (!fandoms[fandom]) fandoms[fandom] = [];
    fandoms[fandom].push(c);
  });
  Object.keys(fandoms).sort().forEach(fandom => {
    sections.push({ title: fandom, chars: fandoms[fandom] });
  });

  let html = sections.map((sec, sIdx) => `
    <section class="char-section" data-section="${sIdx}">
      <div class="char-section-header">
        <h2 class="char-section-title">${escHtml(sec.title)}</h2>
        <div class="char-section-right">
          <span class="char-section-count">${sec.chars.length} character${sec.chars.length !== 1 ? "s" : ""}</span>
          ${sec.chars.length > 4 ? `
            <div class="carousel-controls">
              <button class="carousel-btn carousel-prev" data-section="${sIdx}" aria-label="Previous">‹</button>
              <button class="carousel-btn carousel-next" data-section="${sIdx}" aria-label="Next">›</button>
            </div>` : ""}
        </div>
      </div>
      <div class="char-carousel-wrap">
        <div class="char-carousel" data-section="${sIdx}">
          ${sec.chars.map(c => renderCharCard(c)).join("")}
        </div>
      </div>
    </section>`).join("");

  container.innerHTML = html;

  if (matches) {
    container.querySelectorAll(".char-card").forEach(card => {
      const hint = matches.get(card.dataset.id);
      const body = card.querySelector(".char-card-body");
      if (!hint || !body) return;
      const p = document.createElement("p");
      p.className = "char-card-match";
      p.textContent = `${hint.label}: ${hint.text}`;
      body.appendChild(p);
    });
  }

  container.querySelectorAll(".carousel-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const sIdx     = btn.dataset.section;
      const carousel = container.querySelector(`.char-carousel[data-section="${sIdx}"]`);
      if (!carousel) return;
      const card   = carousel.querySelector(".char-card");
      const step   = card ? card.offsetWidth + 16 : 186;
      const dir    = btn.classList.contains("carousel-next") ? 1 : -1;
      carousel.scrollBy({ left: dir * step * 3, behavior: "smooth" });
    });
  });
}

function renderCharCard(c) {
  const cardImg = c.titleImage || c.refImage;
  return `
    <div class="char-card" data-id="${escHtml(c.id)}">
      <a href="character.html?id=${escHtml(c.id)}" class="char-card-img-link">
        <div class="char-card-img-wrap">
          ${cardImg
            ? `<img src="${escHtml(cardImg)}" alt="${escHtml(c.name || '')}" />`
            : `<div class="char-card-placeholder">${escHtml((c.name?.[0] || "?").toUpperCase())}</div>`}
        </div>
      </a>
      <div class="char-card-body">
        <a href="character.html?id=${escHtml(c.id)}" class="char-card-name-link">
          <p class="char-card-name">${escHtml(c.name || "Unnamed")}</p>
        </a>
        <p class="char-card-fandom">${escHtml(c.fandom || "")}</p>
      </div>
    </div>`;
}

// ══════════════════════════════════════════════════════════════════════
// EDITOR MODAL
// ══════════════════════════════════════════════════════════════════════

let editingId = null;

function openEditor(id) {
  const overlay = document.getElementById("editor-overlay");
  if (!overlay) return;
  editingId = id;
  const c = id ? getCharacters().find(x => x.id === id) : null;
  const fields = [
    "name","fandom","pronouns","age","birthday",
    "heritage","occupation","refImage","titleImage","appearance","overview",
    "background",
    "links.unvale","links.characterhub","links.artfight","links.artattack","links.toyhouse","links.spotify"
  ];
  fields.forEach(key => {
    const el = document.getElementById("ef-" + key.replace(".", "_"));
    if (!el) return;
    el.value = key.startsWith("links.")
      ? (c?.links?.[key.split(".")[1]] || "")
      : (c?.[key] || "");
  });
  const deadBox = document.getElementById("ef-deceased");
  if (deadBox) deadBox.checked = !!c?.deceased;
  // Merge legacy "history" into the single background box (must run AFTER the loop above)
  if (c?.history && !c.background?.includes(c.history)) {
    const mergedEl = document.getElementById("ef-background");
    if (mergedEl) mergedEl.value = [c.background, c.history].filter(Boolean).join("\n\n");
  }
  const galleryBody = document.getElementById("gallery-rows");
  if (galleryBody) {
    ensureDatalist("tag-names-list", peopleOptionsHtml(getCharacters(), id));
    galleryBody.innerHTML = "";
    (c?.gallery || []).forEach(item => addGalleryRow(item));
  }
  const refExtraBody = document.getElementById("ref-extra-rows");
  if (refExtraBody) {
    refExtraBody.innerHTML = "";
    (c?.refImages || []).forEach(r => addRefExtraRow(r));
  }
  const customLinkBody = document.getElementById("custom-link-rows");
  if (customLinkBody) {
    customLinkBody.innerHTML = "";
    (c?.customLinks || []).forEach(link => addCustomLinkRow(link));
  }
  document.getElementById("editor-title").textContent = c ? "Edit Character" : "New Character";

  const deleteBtn = document.getElementById("editor-delete-btn");
  if (deleteBtn) {
    deleteBtn.style.display = id ? "" : "none";
  }

  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeEditor() {
  document.getElementById("editor-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
  editingId = null;
}

function addGalleryRow(item) {
  item = item || {};
  const tbody = document.getElementById("gallery-rows");
  if (!tbody) return;
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="text" class="g-src"        placeholder="Image URL"          value="${escHtml(item.src        || "")}" /></td>
    <td><input type="text" class="g-caption"    placeholder="Caption"            value="${escHtml(item.caption    || "")}" /></td>
    <td><input type="text" class="g-characters" placeholder="Names, comma-sep." list="tag-names-list" autocomplete="off" value="${escHtml(tagsToText(item))}" /></td>
    <td><input type="text" class="g-year"       placeholder="Year" style="width:70px" value="${escHtml(item.year || "")}" /></td>
    <td><button type="button" class="rm-gallery-row">✕</button></td>
  `;
  tr.querySelector(".rm-gallery-row").addEventListener("click", () => tr.remove());
  tbody.appendChild(tr);
}

function addRefExtraRow(item) {
  item = item || {};
  const tbody = document.getElementById("ref-extra-rows");
  if (!tbody) return;
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="url"  class="rx-src"   placeholder="https://…" value="${escHtml(item.src   || "")}" /></td>
    <td><input type="text" class="rx-label" placeholder="e.g. Outfit 2, Casual" value="${escHtml(item.label || "")}" /></td>
    <td><button type="button" class="rm-gallery-row">✕</button></td>
  `;
  tr.querySelector(".rm-gallery-row").addEventListener("click", () => tr.remove());
  tbody.appendChild(tr);
}

function addCustomLinkRow(link) {
  link = link || {};
  const tbody = document.getElementById("custom-link-rows");
  if (!tbody) return;
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="text" class="cl-title" placeholder="Link title" value="${escHtml(link.title || "")}" /></td>
    <td><input type="url"  class="cl-url"   placeholder="https://…"  value="${escHtml(link.url   || "")}" /></td>
    <td><button type="button" class="rm-gallery-row">✕</button></td>
  `;
  tr.querySelector(".rm-gallery-row").addEventListener("click", () => tr.remove());
  tbody.appendChild(tr);
}

let _savingCharacter = false;

async function handleFormSubmit(e) {
  e.preventDefault();
  // Guard against double-submits (double click / Enter twice while the GitHub sync is in flight).
  // Each extra submit of a NEW character used to create another copy with a fresh id.
  if (_savingCharacter) return;

  const valField = id => (document.getElementById(id)?.value || "").trim();
  const name   = valField("ef-name");
  const fandom = valField("ef-fandom");
  if (!name || !fandom) { alert("A Name and Fandom are both required before saving a character."); return; }

  _savingCharacter = true;
  const submitBtn = document.querySelector('#char-editor-form button[type="submit"]');
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Saving…"; }

  try {
    const existingChar = editingId ? getCharacters().find(c => c.id === editingId) : null;

    // The character-page editor has no gallery table, so keep the saved gallery when the table isn't there.
    const galleryBody = document.getElementById("gallery-rows");
    let gallery = existingChar?.gallery || [];
    if (galleryBody) {
      const rows = Array.from(galleryBody.querySelectorAll("tr")).map(tr => ({
        src:     (tr.querySelector(".g-src")?.value        || "").trim(),
        caption: (tr.querySelector(".g-caption")?.value    || "").trim(),
        tags:    (tr.querySelector(".g-characters")?.value || "").trim(),
        year:    (tr.querySelector(".g-year")?.value       || "").trim(),
      })).filter(g => g.src);
      // Tags must match characters that exist; they are stored as ids.
      const allChars = getCharacters();
      const problems = [];
      gallery = rows.map(g => {
        const r = resolveTagText(g.tags, allChars, editingId);
        const p = tagProblems(r);
        if (p) problems.push(`"${g.caption || g.src}": ${p}`);
        return { src: g.src, caption: g.caption, characterIds: r.ids, year: g.year };
      });
      if (problems.length) {
        alert("Some tags don't match a character on this site:\n\n" + problems.join("\n\n"));
        _savingCharacter = false;
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Save Character"; }
        return;
      }
    }

    const customLinks = Array.from(document.querySelectorAll("#custom-link-rows tr")).map(tr => ({
      title: (tr.querySelector(".cl-title")?.value || "").trim(),
      url:   (tr.querySelector(".cl-url")?.value   || "").trim(),
    })).filter(l => l.url);

    const refExtraBody = document.getElementById("ref-extra-rows");
    const refImages = refExtraBody
      ? Array.from(refExtraBody.querySelectorAll("tr")).map(tr => ({
          src:   (tr.querySelector(".rx-src")?.value   || "").trim(),
          label: (tr.querySelector(".rx-label")?.value || "").trim(),
        })).filter(r => r.src)
      : (existingChar?.refImages || []);

    const now = new Date().toISOString();
    const character = {
      // Start from the saved character so anything the editor doesn't show
      // (stories, relationships, treeData, details, createdAt, …) is kept.
      ...(existingChar || {}),
      id:            editingId || generateId(),
      idLinks:       existingChar ? existingChar.idLinks : true,
      updatedAt:     now,
      name,
      fandom,
      nicknames:     existingChar?.nicknames || "",   // managed from the Details tab now
      pronouns:      valField("ef-pronouns"),
      age:           valField("ef-age"),
      birthday:      valField("ef-birthday"),
      heritage:      valField("ef-heritage"),
      occupation:    valField("ef-occupation"),
      titleImage:    valField("ef-titleImage"),
      refImage:      valField("ef-refImage"),
      refImages,
      appearance:    valField("ef-appearance"),
      overview:      valField("ef-overview"),
      background:    valField("ef-background"),
      history:       "",
      relationships: existingChar?.relationships || [],
      treeData:      existingChar?.treeData      || {},
      details:       existingChar?.details       || [],
      stories:       existingChar?.stories       || [],
      links: {
        unvale:       valField("ef-links_unvale"),
        characterhub: valField("ef-links_characterhub"),
        artfight:     valField("ef-links_artfight"),
        artattack:    valField("ef-links_artattack"),
        toyhouse:     valField("ef-links_toyhouse"),
        spotify:      valField("ef-links_spotify"),
      },
      customLinks,
      gallery,
    };
    const deadBox = document.getElementById("ef-deceased");
    if (deadBox) { if (deadBox.checked) character.deceased = true; else delete character.deceased; }

    const characters = getCharacters();
    const isNew = !editingId;
    if (editingId) {
      const idx = characters.findIndex(c => c.id === editingId);
      if (idx !== -1) characters[idx] = character;
      else characters.push(character);
    } else {
      characters.push(character);
    }
    await saveCharacters(characters);
    closeEditor();

    if (isNew) {
      // Leave _savingCharacter set: the page is navigating away, so no further submits.
      window.location.href = `character.html?id=${character.id}`;
      return;
    }

    // Editing existing — re-render in place
    const container = document.getElementById("char-sections-container");
    if (container) renderIndexSections(container);
    if (document.getElementById("char-name")) {
      loadCharacterPage();
    }
  } catch (err) {
    console.error("Save error:", err);
    alert("Something went wrong while saving: " + err.message);
  }
  _savingCharacter = false;
  if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = "Save Character"; }
}

async function deleteCharacter(id) {
  if (!confirm("Delete this character? This cannot be undone.")) return;
  const all  = getCharacters();
  const gone = all.find(c => c.id === id);
  const characters = all.filter(c => c.id !== id);
  // Nothing may keep pointing at the deleted id (trees, tags, relationships).
  purgeCharId(characters, id, gone?.name);
  closeEditor();
  // Wait for the GitHub write to finish BEFORE navigating away. Otherwise the page
  // unloads mid-request, the Gist keeps the old list, and the next index load
  // pulls the "deleted" character straight back from the Gist.
  const ok = await saveCharacters(characters);
  if (!ok) {
    alert("The character was removed on this device, but syncing to GitHub failed — it may reappear after a refresh. Check the sync icon and try again.");
  }
  const container = document.getElementById("char-sections-container");
  if (container) renderIndexSections(container);
  if (document.getElementById("char-name")) {
    window.location.href = "index.html";
  }
}

// ══════════════════════════════════════════════════════════════════════
// STORIES
// ══════════════════════════════════════════════════════════════════════

function renderStories(charId) {
  const panel = document.getElementById("panel-stories");
  if (!panel) return;
  const all       = getCharacters();
  const character = all.find(c => c.id === charId);
  const myName    = (character?.name || "").toLowerCase().trim();

  const items = (character?.stories || []).map(story => ({ story, ownerId: charId, ownerName: "" }));

  // Stories on other characters' pages that tag this character
  if (character) {
    all.forEach(c => {
      if (c.id === charId) return;
      (c.stories || []).forEach(story => {
        if ((story.characterIds || []).includes(charId)) {
          items.push({ story, ownerId: c.id, ownerName: c.name || "Unnamed" });
        }
      });
    });
  }

  if (!items.length) {
    panel.innerHTML = `
      <p class="stories-empty-state">No stories yet.
        <button class="rel-empty-add-btn" id="stories-empty-add-btn">Add one</button>
      </p>`;
    panel.querySelector("#stories-empty-add-btn")
      ?.addEventListener("click", () => openStoryEditor(charId, null));
    return;
  }

  const grid = document.createElement("div");
  grid.className = "stories-grid";
  items.forEach(({ story, ownerId, ownerName }) => {
    const card = document.createElement("div");
    card.className = "story-card";
    card.innerHTML = `
      <span class="story-card-title">${escHtml(story.title || "Untitled")}</span>
      ${story.subtitle ? `<span class="story-card-subtitle">${escHtml(story.subtitle)}</span>` : ""}
      ${ownerName ? `<span class="story-card-tag" title="From ${escHtml(ownerName)}'s stories">w/ ${escHtml(ownerName)}</span>` : ""}
    `;
    card.addEventListener("click", () => openStoryReader(ownerId, story.id));
    grid.appendChild(card);
  });
  panel.innerHTML = "";
  panel.appendChild(grid);
}

// ── Story reader ─────────────────────────────────────────────────────

let _storyReaderCharId  = null;
let _storyReaderStoryId = null;

function openStoryReader(charId, storyId) {
  const overlay = document.getElementById("story-reader-overlay");
  if (!overlay) return;
  const character = getCharacters().find(c => c.id === charId);
  const story     = (character?.stories || []).find(s => s.id === storyId);
  if (!story) return;

  _storyReaderCharId  = charId;
  _storyReaderStoryId = storyId;

  document.getElementById("story-reader-title").textContent    = story.title    || "Untitled";
  document.getElementById("story-reader-subtitle").textContent = story.subtitle || "";
  document.getElementById("story-reader-subtitle").style.display = story.subtitle ? "" : "none";
  document.getElementById("story-reader-body").textContent     = story.body     || "";

  // Meta line: who the story belongs to (if not this page) + tagged characters, linked where possible
  const metaEl = document.getElementById("story-reader-meta");
  if (metaEl) {
    const allChars = getCharacters();
    const pageId   = pageCharId();
    const parts = [];
    if (character && charId !== pageId) {
      parts.push(`From <a href="character.html?id=${escHtml(character.id)}">${escHtml(character.name || "Unnamed")}</a>'s stories`);
    }
    const tagged = (story.characterIds || []).map(id => allChars.find(c => c.id === id)).filter(Boolean).map(m =>
      m.id !== pageId && !m.mini
        ? `<a href="character.html?id=${escHtml(m.id)}">${escHtml(m.name || "Unnamed")}</a>`
        : escHtml(m.name || "Unnamed"));
    const featuring = [...tagged, ...(story.unresolvedTags || []).map(escHtml)];
    if (featuring.length) parts.push(`Featuring ${featuring.join(", ")}`);
    metaEl.innerHTML = parts.join(" · ");
  }

  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeStoryReader() {
  document.getElementById("story-reader-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
  _storyReaderCharId  = null;
  _storyReaderStoryId = null;
}

// ── Story editor ─────────────────────────────────────────────────────

let _storyEditingCharId  = null;
let _storyEditingStoryId = null;

function openStoryEditor(charId, storyId) {
  // If called from the reader, close it first
  const readerOverlay = document.getElementById("story-reader-overlay");
  if (readerOverlay?.classList.contains("open")) {
    readerOverlay.classList.remove("open");
  }

  const overlay = document.getElementById("story-editor-overlay");
  if (!overlay) return;
  _storyEditingCharId  = charId;
  _storyEditingStoryId = storyId;

  const character = getCharacters().find(c => c.id === charId);
  const story     = storyId ? (character?.stories || []).find(s => s.id === storyId) : null;

  document.getElementById("sef-title").value    = story?.title    || "";
  document.getElementById("sef-subtitle").value = story?.subtitle || "";
  document.getElementById("sef-body").value     = story?.body     || "";
  const tagInput = document.getElementById("sef-characters");
  if (tagInput) tagInput.value = tagsToText(story);
  ensureDatalist("sef-characters-list", peopleOptionsHtml(getCharacters(), charId));

  const deleteBtn = document.getElementById("story-editor-delete-btn");
  if (deleteBtn) deleteBtn.style.display = storyId ? "" : "none";

  document.getElementById("story-editor-title").textContent = storyId ? "Edit Story" : "New Story";

  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeStoryEditor() {
  document.getElementById("story-editor-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
  _storyEditingCharId  = null;
  _storyEditingStoryId = null;
}

async function handleStoryFormSubmit(e) {
  e.preventDefault();
  if (!_storyEditingCharId) return;

  const title    = (document.getElementById("sef-title")?.value    || "").trim();
  const subtitle = (document.getElementById("sef-subtitle")?.value || "").trim();
  const body     = (document.getElementById("sef-body")?.value     || "").trim();
  const taggedText = document.getElementById("sef-characters")?.value || "";

  if (!title) { alert("Please give your story a title."); return; }

  const characters = getCharacters();
  // Tags must match characters that exist; they are stored as ids.
  const tagResult = resolveTagText(taggedText, characters, _storyEditingCharId);
  const tagProblem = tagProblems(tagResult);
  if (tagProblem) { alert("Some tags don't match a character on this site:\n\n" + tagProblem); return; }
  const tagIds = tagResult.ids;
  const idx = characters.findIndex(c => c.id === _storyEditingCharId);
  if (idx === -1) return;

  if (!characters[idx].stories) characters[idx].stories = [];

  const now = new Date().toISOString();
  if (_storyEditingStoryId) {
    const sIdx = characters[idx].stories.findIndex(s => s.id === _storyEditingStoryId);
    if (sIdx !== -1) {
      characters[idx].stories[sIdx] = { ...characters[idx].stories[sIdx], title, subtitle, body, characterIds: tagIds, unresolvedTags: [], updatedAt: now };
    }
  } else {
    characters[idx].stories.push({ id: generateId(), title, subtitle, body, characterIds: tagIds, createdAt: now, updatedAt: now });
  }
  characters[idx].updatedAt = now;

  // Re-render the story list of the page we're ON (the story may belong to another character)
  const renderFor = pageCharId() || _storyEditingCharId;
  closeStoryEditor();
  renderStories(renderFor);
  await saveCharacters(characters);
}

async function deleteStory(charId, storyId) {
  if (!confirm("Delete this story? This cannot be undone.")) return;
  const characters = getCharacters();
  const idx = characters.findIndex(c => c.id === charId);
  if (idx !== -1) {
    characters[idx].stories = (characters[idx].stories || []).filter(s => s.id !== storyId);
    characters[idx].updatedAt = new Date().toISOString();
  }
  closeStoryEditor();
  renderStories(pageCharId() || charId);
  await saveCharacters(characters);
}


// ══════════════════════════════════════════════════════════════════════
// MINI PROFILES
// A mini profile is a lightweight character (flag: mini = true). It is hidden from
// the index, shows up in relationships / the family tree, and can be promoted to a
// full profile at any time.
// ══════════════════════════════════════════════════════════════════════

let _mini = null; // { id, fromId, name }

function wirePersonLinks(root, fromCharId) {
  root.querySelectorAll("[data-person-id]").forEach(el => {
    el.addEventListener("click", e => {
      e.preventDefault();
      e.stopPropagation();
      openPersonById(el.getAttribute("data-person-id"), fromCharId);
    });
  });
}

function openPersonById(id, fromCharId) {
  const c = getCharacters().find(x => x.id === id);
  if (!c) return;
  if (!c.mini) {
    window.location.href = `character.html?id=${encodeURIComponent(c.id)}`;
    return;
  }
  openMiniProfile(c.id, c.name, fromCharId);
}

function ensureMiniModal() {
  let ov = document.getElementById("mini-overlay");
  if (ov) return ov;
  ov = document.createElement("div");
  ov.id = "mini-overlay";
  ov.className = "editor-overlay";
  ov.innerHTML = `
    <div class="editor-modal mini-modal">
      <div class="editor-modal-header">
        <h2 class="editor-modal-title" id="mini-title">Mini Profile</h2>
        <button type="button" id="mini-close" class="editor-close" aria-label="Close">✕</button>
      </div>
      <div id="mini-view" class="mini-view"></div>
      <form id="mini-form" class="editor-form mini-form" style="display:none">
        <div class="editor-row">
          <label>Name
            <input type="text" id="mf-name" />
            <span class="editor-field-hint">Renaming updates the relationships and family trees too.</span>
          </label>
          <label>Full name <input type="text" id="mf-full" placeholder="Full legal name" /></label>
        </div>
        <div class="editor-row">
          <label>Picture URL <input type="url" id="mf-pic" placeholder="https://…" /></label>
        </div>
        <div class="editor-row">
          <label>Nickname <input type="text" id="mf-nick" /></label>
          <label>Occupation <input type="text" id="mf-occ" /></label>
        </div>
        <div class="editor-row">
          <label>Age <input type="text" id="mf-age" /></label>
          <label>Birthday <input type="text" id="mf-bday" placeholder="Month Day" /></label>
        </div>
        <label class="editor-check"><input type="checkbox" id="mf-dead" /> Deceased</label>
        <label class="editor-label-full">Note
          <textarea id="mf-note" rows="4" maxlength="600" placeholder="A few words about them…"></textarea>
        </label>
        <div class="editor-actions">
          <div class="editor-delete-zone">
            <button type="button" id="mf-delete" class="editor-btn-delete">Delete</button>
          </div>
          <button type="button" id="mf-cancel" class="editor-btn-cancel">Cancel</button>
          <button type="submit" class="editor-btn-save">Save</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(ov);

  ov.addEventListener("click", e => { if (e.target === ov) closeMiniProfile(); });
  ov.querySelector("#mini-close").addEventListener("click", closeMiniProfile);
  ov.querySelector("#mini-form").addEventListener("submit", saveMiniProfile);
  ov.querySelector("#mf-delete").addEventListener("click", deleteMiniProfile);
  ov.querySelector("#mf-cancel").addEventListener("click", () => {
    const c = _mini?.id ? getCharacters().find(x => x.id === _mini.id) : null;
    if (c) showMiniView(c); else closeMiniProfile();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && ov.classList.contains("open")) closeMiniProfile();
  });
  return ov;
}

function openMiniProfile(id, name, fromId) {
  const ov = ensureMiniModal();
  const c = id ? getCharacters().find(x => x.id === id) : null;
  _mini = { id: c ? c.id : null, fromId, name: c ? c.name : name };
  if (c) showMiniView(c); else showMiniForm(null);
  ov.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeMiniProfile() {
  document.getElementById("mini-overlay")?.classList.remove("open");
  document.body.style.overflow = "";
  _mini = null;
}

function showMiniView(c) {
  document.getElementById("mini-form").style.display = "none";
  const view = document.getElementById("mini-view");
  view.style.display = "";
  document.getElementById("mini-title").textContent = "Mini Profile";
  const img = c.titleImage || c.refImage;
  const avatar = img
    ? `<img class="mini-avatar" src="${escHtml(img)}" alt="" />`
    : `<div class="mini-avatar mini-avatar-placeholder">${escHtml((c.name?.[0] || "?").toUpperCase())}</div>`;
  const fullName = (c.details || []).find(d => d.key === "fullName")?.value || "";
  const rows = [["Full name", fullName], ["Age", c.age], ["Birthday", c.birthday], ["Occupation", c.occupation],
                ["Status", c.deceased ? "Deceased" : ""]].filter(r => r[1]);
  view.innerHTML = `
    <div class="mini-head">
      ${avatar}
      <div class="mini-head-text">
        <h3 class="mini-name">${escHtml(c.name || "Unnamed")}</h3>
        ${c.nicknames ? `<p class="mini-nick">aka ${escHtml(c.nicknames)}</p>` : ""}
      </div>
    </div>
    ${rows.length ? `<table class="char-table mini-table">${rows.map(r =>
      `<tr><td>${r[0]}</td><td>${escHtml(r[1])}</td></tr>`).join("")}</table>` : ""}
    ${c.overview ? `<p class="char-body char-formatted mini-note">${escHtml(c.overview)}</p>` : ""}
    <div class="mini-actions">
      <button type="button" id="mini-edit" class="rel-edit-trigger">Edit</button>
      <button type="button" id="mini-promote" class="editor-btn-save mini-promote">Make full profile</button>
    </div>
    <p class="mini-hint">This is a mini profile. It isn't listed on the main index until you make it a full profile.</p>`;
  view.querySelector("#mini-edit").addEventListener("click", () => showMiniForm(c));
  view.querySelector("#mini-promote").addEventListener("click", promoteMiniProfile);
}

function showMiniForm(c) {
  document.getElementById("mini-view").style.display = "none";
  document.getElementById("mini-form").style.display = "";
  document.getElementById("mini-title").textContent = c ? "Edit Mini Profile" : "New Mini Profile";
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ""; };
  set("mf-name",  c ? c.name : _mini?.name);
  set("mf-full",  (c?.details || []).find(d => d.key === "fullName")?.value);
  set("mf-pic",   c?.titleImage || c?.refImage);
  set("mf-nick",  c?.nicknames);
  set("mf-occ",   c?.occupation);
  set("mf-age",   c?.age);
  set("mf-bday",  c?.birthday);
  set("mf-note",  c?.overview);
  const mfDead = document.getElementById("mf-dead");
  if (mfDead) mfDead.checked = !!c?.deceased;
  document.getElementById("mf-delete").style.display = c ? "" : "none";
}

function refreshPersonViews() {
  const id = pageCharId();
  const page = id ? getCharacters().find(c => c.id === id) : null;
  if (!page) return;
  if (document.getElementById("panel-relationships")) renderRelationships(page.relationships || [], id);
  if (document.getElementById("tree-svg")) {
    if (!_treeEditMode) showTreeDefaultSidebar(id);
    redrawTree(id);
  }
}

async function saveMiniProfile(e) {
  e.preventDefault();
  if (!_mini?.id) return;
  const val = id => (document.getElementById(id)?.value || "").trim();
  const name = val("mf-name");
  if (!name) { alert("This mini profile needs a name."); return; }

  const chars = getCharacters();
  const now = new Date().toISOString();
  const c = chars.find(x => x.id === _mini.id);
  if (!c) { alert("Couldn't find this mini profile any more. Try reloading the page."); return; }

  // Links are by id, so a rename only changes the display name — nothing else to patch.
  c.name = name;
  _mini.name = name;
  Object.assign(c, {
    titleImage: val("mf-pic"),
    nicknames:  val("mf-nick"),
    occupation: val("mf-occ"),
    age:        val("mf-age"),
    birthday:   val("mf-bday"),
    overview:   val("mf-note"),
    updatedAt:  now,
  });
  if (document.getElementById("mf-dead")?.checked) c.deceased = true; else delete c.deceased;
  // Full name lives in Details so it carries over when this becomes a full profile
  const fullName = val("mf-full");
  c.details = (c.details || []).filter(d => d.key !== "fullName");
  if (fullName) c.details.unshift({ key: "fullName", label: "Full Legal Name", value: fullName });

  const saving = saveCharacters(chars);
  showMiniView(c);
  refreshPersonViews();
  const ok = await saving;
  if (!ok) alert("The mini profile couldn't be saved. Check the sync icon / your connection and try again.");
}

async function deleteMiniProfile() {
  if (!_mini?.id) return;
  if (!confirm("Delete this mini profile? Relationships that point to them stay as plain names; they're removed from family trees and tags.")) return;
  const all  = getCharacters();
  const gone = all.find(c => c.id === _mini.id);
  const chars = all.filter(c => c.id !== _mini.id);
  purgeCharId(chars, _mini.id, gone?.name);
  const saving = saveCharacters(chars);
  closeMiniProfile();
  refreshPersonViews();
  const ok = await saving;
  if (!ok) alert("Deleted here, but syncing to GitHub failed — it may reappear after a refresh.");
}

async function promoteMiniProfile() {
  if (!_mini?.id) return;
  const chars = getCharacters();
  const c = chars.find(x => x.id === _mini.id);
  if (!c) return;
  delete c.mini;
  c.updatedAt = new Date().toISOString();
  const ok = await saveCharacters(chars);
  if (!ok) alert("Saved on this device, but syncing to GitHub failed. Check the sync icon once the page loads.");
  window.location.href = `character.html?id=${encodeURIComponent(c.id)}&edit=1`;
}

// ══════════════════════════════════════════════════════════════════════
// INIT
// ══════════════════════════════════════════════════════════════════════

document.addEventListener("DOMContentLoaded", function () {
  let _rsT;
  window.addEventListener("resize", () => {
    clearTimeout(_rsT);
    _rsT = setTimeout(() => document.querySelectorAll(".gallery-grid").forEach(layoutMasonry), 150);
  });
  ensureMigrated();
  loadIndexPage();
  loadCharacterPage();
  wireBackupUI();

  // ── Editor modal  ──
  document.getElementById("editor-close")?.addEventListener("click", closeEditor);
  document.getElementById("editor-close-bottom")?.addEventListener("click", closeEditor);
  document.getElementById("editor-overlay")?.addEventListener("click", e => {
    if (e.target.id === "editor-overlay") closeEditor();
  });
  document.getElementById("char-editor-form")?.addEventListener("submit", handleFormSubmit);
  document.getElementById("add-gallery-row")?.addEventListener("click", () => addGalleryRow());
  document.getElementById("add-custom-link-row")?.addEventListener("click", () => addCustomLinkRow());
  document.getElementById("add-ref-extra-row")?.addEventListener("click", () => addRefExtraRow());

  // ── Delete button in editor footer ──
  document.getElementById("editor-delete-btn")?.addEventListener("click", () => {
    if (editingId) deleteCharacter(editingId);
  });

  // ── Relationship editor ──
  document.getElementById("rel-editor-close")?.addEventListener("click", closeRelationshipEditor);
  document.getElementById("rel-editor-cancel")?.addEventListener("click", closeRelationshipEditor);
  document.getElementById("rel-editor-overlay")?.addEventListener("click", e => {
    if (e.target.id === "rel-editor-overlay") closeRelationshipEditor();
  });
  document.getElementById("rel-editor-form")?.addEventListener("submit", handleRelFormSubmit);
  document.getElementById("add-rel-row")?.addEventListener("click", () => addRelRow());

  // ── Overview editor ──
  document.getElementById("overview-editor-close")?.addEventListener("click", closeOverviewEditor);
  document.getElementById("overview-editor-cancel")?.addEventListener("click", closeOverviewEditor);
  document.getElementById("overview-editor-overlay")?.addEventListener("click", e => {
    if (e.target.id === "overview-editor-overlay") closeOverviewEditor();
  });
  document.getElementById("overview-editor-form")?.addEventListener("submit", handleOverviewFormSubmit);

  // ── Gallery editor ──
  document.getElementById("gallery-editor-close")?.addEventListener("click", closeGalleryEditor);
  document.getElementById("gallery-editor-cancel")?.addEventListener("click", closeGalleryEditor);
  document.getElementById("gallery-editor-overlay")?.addEventListener("click", e => {
    if (e.target.id === "gallery-editor-overlay") closeGalleryEditor();
  });
  document.getElementById("gallery-editor-form")?.addEventListener("submit", handleGalleryFormSubmit);
  document.getElementById("add-gallery-editor-row")?.addEventListener("click", () => addGalleryEditorRow());

  // ── Art by others editor ──
  document.getElementById("otherart-editor-close")?.addEventListener("click", closeOtherArtEditor);
  document.getElementById("otherart-editor-cancel")?.addEventListener("click", closeOtherArtEditor);
  document.getElementById("otherart-editor-overlay")?.addEventListener("click", e => {
    if (e.target.id === "otherart-editor-overlay") closeOtherArtEditor();
  });
  document.getElementById("otherart-editor-form")?.addEventListener("submit", handleOtherArtFormSubmit);
  document.getElementById("add-otherart-editor-row")?.addEventListener("click", () => addOtherArtEditorRow());

  // ── Details editor ──
  document.getElementById("details-editor-close")?.addEventListener("click", () => closeDetailsEditor());
  document.getElementById("details-editor-cancel")?.addEventListener("click", () => closeDetailsEditor());
  document.getElementById("details-editor-overlay")?.addEventListener("click", e => {
    if (e.target.id === "details-editor-overlay") closeDetailsEditor();
  });
  document.getElementById("details-editor-form")?.addEventListener("submit", handleDetailsFormSubmit);
  document.getElementById("add-details-row")?.addEventListener("click", () => { addDetailsRow(); _markDetailsDirty(); });

  // ── Story reader ──
  document.getElementById("story-reader-close")?.addEventListener("click", closeStoryReader);
  document.getElementById("story-reader-overlay")?.addEventListener("click", e => {
    if (e.target.id === "story-reader-overlay") closeStoryReader();
  });
  document.getElementById("story-reader-edit-btn")?.addEventListener("click", () => {
    openStoryEditor(_storyReaderCharId, _storyReaderStoryId);
  });

  // ── Story editor ──
  document.getElementById("story-editor-close")?.addEventListener("click", closeStoryEditor);
  document.getElementById("story-editor-cancel")?.addEventListener("click", closeStoryEditor);
  document.getElementById("story-editor-overlay")?.addEventListener("click", e => {
    if (e.target.id === "story-editor-overlay") closeStoryEditor();
  });
  document.getElementById("story-editor-form")?.addEventListener("submit", handleStoryFormSubmit);
  document.getElementById("story-editor-delete-btn")?.addEventListener("click", () => {
    if (_storyEditingCharId && _storyEditingStoryId)
      deleteStory(_storyEditingCharId, _storyEditingStoryId);
  });
});
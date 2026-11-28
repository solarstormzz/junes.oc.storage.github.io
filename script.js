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
    [...(c.timeline || []), ...(c.timelineNow && c.timelineNow.data ? [c.timelineNow.data] : [])].forEach(p => {
      (p.relationships || []).forEach(r => {
        if (r.charId === id) { r.charId = null; r.name = deletedName || r.name || ""; }
      });
      if (p.tree) roles.forEach(r => { p.tree[r] = (p.tree[r] || []).filter(i => i !== id); });
      purgeTlData(p, id, deletedName, roles);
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

// removes a deleted character from one timeline snapshot's tree map / deceased list
function purgeTlData(p, id, deletedName, roles) {
  if (p.treeMap && typeof p.treeMap === "object") {
    delete p.treeMap[id];
    Object.values(p.treeMap).forEach(nd => roles.forEach(r => { nd[r] = (nd[r] || []).filter(i => i !== id); }));
  }
  if (p.dead) delete p.dead[id];
}

function normalizeTlTreeMap(m) {
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const roles = ["parents", "partners", "children"], out = {};
  Object.keys(m).forEach(k => {
    const v = m[k] || {};
    out[k] = {};
    roles.forEach(r => { out[k][r] = Array.isArray(v[r]) ? v[r].filter(x => typeof x === "string") : []; });
  });
  return out;
}
function normalizeTlExtras(q) {
  q.treeMap = normalizeTlTreeMap(q.treeMap);
  q.dead = q.dead && typeof q.dead === "object" && !Array.isArray(q.dead)
    ? Object.fromEntries(Object.entries(q.dead).filter(([, v]) => v === true)) : {};
  q.people = q.people && typeof q.people === "object" && !Array.isArray(q.people)
    ? Object.fromEntries(Object.entries(q.people).filter(([, v]) => typeof v === "string")) : {};
  return q;
}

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
      : [];
    return normalizeTlExtras(q);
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
    const raw = c.timelineNow || {};
    const data = raw.data && typeof raw.data === "object" ? raw.data : null;
    if (data) {
      const d = { ...data };
      d.image = cleanUrl(d.image);
      ["name", "pronouns", "age", "note"].forEach(k => { d[k] = typeof d[k] === "string" ? d[k] : ""; });
      d.relationships = Array.isArray(d.relationships)
        ? d.relationships.filter(x => x && typeof x === "object").map(x => ({ ...x, link: cleanUrl(x.link) })) : [];
      c.timelineNow = { year: y, data: normalizeTlExtras(d) };
    } else if (y) c.timelineNow = { year: y };
    else delete c.timelineNow;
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
  {
    const fname = (character.fandom || "").trim() || "Uncategorized";
    const href = `fandom.html?f=${encodeURIComponent(fname)}`;
    const fEl = document.getElementById("char-fandom");
    if (fEl && character.fandom) {
      fEl.innerHTML = `<a class="char-fandom-link" href="${escHtml(href)}" title="Open the ${escHtml(fname)} fandom page">${escHtml(character.fandom)}</a>`;
    }
    const fBtn = document.getElementById("char-fandom-btn");
    if (fBtn) { fBtn.href = href; fBtn.title = `Open the ${fname} fandom page`; }
  }
  setText("char-birthday",   character.birthday);
  setText("char-heritage",   character.heritage);
  setText("char-occupation", character.occupation);
  const statusRow = document.getElementById("char-status-row");
  if (statusRow) statusRow.style.display = character.deceased ? "" : "none";
  setFormattedText("char-appearance", character.appearance);

  renderAllLinks(character.links || {}, character.customLinks || []);
  renderBackgroundHistory(character.background, character.history);
  setFormattedText("char-overview", character.overview);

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
function renderViewState(character) {
  const view = character;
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
  const addTimelineBtn  = document.getElementById("add-timeline-btn");
  if (editRelBtn)     editRelBtn.style.display     = "none";
  if (editDetailsBtn) editDetailsBtn.style.display = "none";
  if (addStoryBtn)    addStoryBtn.style.display    = "none";
  if (addTimelineBtn) addTimelineBtn.style.display = "none";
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
    if (addTimelineBtn)  addTimelineBtn.style.display  = key === "timeline"      ? "" : "none";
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
  addTimelineBtn?.addEventListener("click", () => window.TL && window.TL.openEditor(null));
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
      if (addEdge(t, a, b)) inherited.push({ type: t, a, b, from });
    });
  });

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
  return chars;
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
    _treeEditMode = this.checked;
    const hint = document.getElementById("tree-edit-hint");
    if (hint) hint.style.opacity = _treeEditMode ? "1" : "0";
    if (!_treeEditMode) showTreeDefaultSidebar(charId);
    redrawTree(charId);
  });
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
    sections.push({ title: fandom, chars: fandoms[fandom], fandom: true });
  });

  let recentBar = "";
  if (!filter) {
    const seenF = new Map();
    [...characters]
      .filter(c => c.updatedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .forEach(c => {
        const f = (c.fandom || "").trim() || "Uncategorized";
        if (!seenF.has(f)) seenF.set(f, c);
      });
    const recent = [...seenF.entries()].slice(0, 6);
    if (recent.length) {
      const ago = iso => {
        const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
        if (m < 1) return "just now";
        if (m < 60) return `${m} min ago`;
        const h = Math.round(m / 60);
        if (h < 24) return `${h} h ago`;
        const d = Math.round(h / 24);
        if (d < 31) return `${d} day${d === 1 ? "" : "s"} ago`;
        return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
      };
      recentBar = `
    <div class="recent-fandoms">
      <span class="recent-fandoms-label">Recent fandoms</span>
      ${recent.map(([f, c]) => `<a class="recent-fandom-chip" href="fandom.html?f=${encodeURIComponent(f)}" title="${escHtml(c.name || "Unnamed")} was last edited here">
        <span class="recent-fandom-name">${escHtml(f)}</span><span class="recent-fandom-when">${escHtml(ago(c.updatedAt))}</span></a>`).join("")}
    </div>`;
    }
  }

  let html = recentBar + sections.map((sec, sIdx) => `
    <section class="char-section" data-section="${sIdx}">
      <div class="char-section-header">
        <h2 class="char-section-title">${sec.fandom
          ? `<a class="char-section-link" href="fandom.html?f=${encodeURIComponent(sec.title)}" title="Open the ${escHtml(sec.title)} page">${escHtml(sec.title)}</a>`
          : escHtml(sec.title)}</h2>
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

// ══════════════════════════════════════════════════════════════════════
// FEATURES.JS — loaded after script.js on every page.
//   • dark mode toggle          • toast notifications (+ undo for deletes)
//   • image loading polish      • birthday banner (index)
//   • "/" search shortcut       • tab-in-URL + back-to-top (character page)
//   • print / save-as-PDF sheet (character page)
// Nothing here is required by script.js, so a problem in this file can never
// stop characters from loading or saving.
// ══════════════════════════════════════════════════════════════════════

(function () {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const bootTime = Date.now();

  // ════════════════════════════════════════════════════════════════════
  // DARK MODE
  // The saved choice wins; otherwise the system setting. (Each page also has a tiny
  // inline script in <head> that sets data-theme before first paint, so there's no flash.)
  // ════════════════════════════════════════════════════════════════════
  const THEME_KEY = "oc_theme";
  const systemDark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function savedTheme() { try { return localStorage.getItem(THEME_KEY); } catch (_) { return null; } }
  function currentTheme() { return document.documentElement.dataset.theme === "dark" ? "dark" : "light"; }

  function setTheme(t, save) {
    document.documentElement.dataset.theme = t;
    if (save) { try { localStorage.setItem(THEME_KEY, t); } catch (_) {} }
    updateToggle();
  }

  function updateToggle() {
    const b = document.getElementById("theme-toggle");
    if (!b) return;
    const dark = currentTheme() === "dark";
    b.textContent = dark ? "☀" : "☾";
    b.title = dark ? "Switch to light mode" : "Switch to dark mode";
    b.setAttribute("aria-label", b.title);
  }

  function injectThemeToggle() {
    if (document.getElementById("theme-toggle")) return;
    const host = $(".nav-right") || $(".char-nav");
    if (!host) return;
    const b = document.createElement("button");
    b.id = "theme-toggle";
    b.type = "button";
    b.className = "nav-settings-btn theme-toggle";
    b.addEventListener("click", () => {
      const root = document.documentElement;
      root.classList.add("theme-anim");
      setTheme(currentTheme() === "dark" ? "light" : "dark", true);
      setTimeout(() => root.classList.remove("theme-anim"), 400);
    });
    const dot = host.querySelector("#sync-status");
    if (dot) host.insertBefore(b, dot); else host.appendChild(b);
    updateToggle();
  }

  if (!document.documentElement.dataset.theme) {
    setTheme(savedTheme() || (systemDark && systemDark.matches ? "dark" : "light"), false);
  }
  if (systemDark && systemDark.addEventListener) {
    systemDark.addEventListener("change", e => { if (!savedTheme()) setTheme(e.matches ? "dark" : "light", false); });
  }

  // ════════════════════════════════════════════════════════════════════
  // TOASTS
  // toast(message, { type: info|success|warn|error, duration, key, action:{label,onClick} })
  // ════════════════════════════════════════════════════════════════════
  const keyed = new Map();
  let container = null;

  function ensureContainer() {
    if (container && document.body.contains(container)) return container;
    container = document.createElement("div");
    container.id = "toast-container";
    container.setAttribute("aria-live", "polite");
    document.body.appendChild(container);
    return container;
  }

  function toast(message, o) {
    o = o || {};
    message = String(message == null ? "" : message);
    const type = o.type || "info";
    if (o.key && keyed.has(o.key)) keyed.get(o.key).dismiss(true);

    const c = ensureContainer();
    const el = document.createElement("div");
    el.className = "toast toast--" + type;
    el.setAttribute("role", type === "error" ? "alert" : "status");

    const text = document.createElement("span");
    text.className = "toast-msg";
    text.textContent = message;
    el.appendChild(text);

    let timer = null, gone = false;
    const dismiss = instant => {
      if (gone) return;
      gone = true;
      clearTimeout(timer);
      if (o.key && keyed.get(o.key) === el) keyed.delete(o.key);
      el.classList.remove("show");
      if (instant) el.remove(); else setTimeout(() => el.remove(), 250);
    };
    el.dismiss = dismiss;

    if (o.action) {
      const a = document.createElement("button");
      a.type = "button";
      a.className = "toast-action";
      a.textContent = o.action.label;
      a.addEventListener("click", () => { dismiss(); try { o.action.onClick(); } catch (e) { console.error(e); } });
      el.appendChild(a);
    }
    const x = document.createElement("button");
    x.type = "button";
    x.className = "toast-close";
    x.setAttribute("aria-label", "Dismiss");
    x.textContent = "✕";
    x.addEventListener("click", () => dismiss());
    el.appendChild(x);

    c.appendChild(el);
    while (c.children.length > 4) c.firstElementChild.remove();
    if (o.key) keyed.set(o.key, el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("show")));

    const dur = o.duration != null ? o.duration : Math.min(10000, 3200 + message.length * 45);
    if (dur > 0) {
      timer = setTimeout(dismiss, dur);
      el.addEventListener("mouseenter", () => clearTimeout(timer));
      el.addEventListener("mouseleave", () => { if (!gone) timer = setTimeout(dismiss, 1800); });
    }
    return el;
  }
  window.toast = toast;

  // Every alert() in the site becomes a non-blocking toast (confirm() stays a real dialog,
  // because those need an answer).
  let lastSaveFail = 0;
  window.alert = function (msg) {
    if (Date.now() - lastSaveFail < 3000 && keyed.has("save")) keyed.get("save").dismiss(true);
    toast(msg, { type: "warn" });
  };

  // "Saved ✓" / "couldn't save" feedback for every save.
  let internal = 0;            // >0 while a save is part of delete/undo (no "Saved" toast, no undo dismissal)
  let undoEl = null;

  function dismissUndo() { if (undoEl) { undoEl.dismiss(); undoEl = null; } }

  if (typeof window.saveCharacters === "function") {
    const origSave = window.saveCharacters;
    window.saveCharacters = async function () {
      if (!internal) dismissUndo();            // any other edit makes the undo stale
      const ok = await origSave.apply(this, arguments);
      if (ok === false) {
        lastSaveFail = Date.now();
        toast("Couldn't save — check your connection and the sync dot.", { type: "error", key: "save", duration: 7000 });
      } else if (!internal && Date.now() - bootTime > 1800) {
        const synced = typeof isConnected === "function" && isConnected();
        toast(synced ? "Saved & synced ✓" : "Saved on this device ✓", { type: "success", key: "save", duration: 1700 });
      }
      return ok;
    };
  }

  // ── Undo for deletes ────────────────────────────────────────────────
  const UNDO_KEY = "oc_undo_delete";
  const clone = x => JSON.parse(JSON.stringify(x));

  function showUndo(message, restore) {
    dismissUndo();
    undoEl = toast(message, {
      type: "info",
      duration: 9000,
      action: {
        label: "Undo",
        onClick: async () => {
          undoEl = null;
          try { await restore(); } catch (e) { console.error(e); toast("Couldn't undo that.", { type: "error" }); }
        },
      },
    });
  }

  async function restoreSnapshot(snapshot, label) {
    internal++;
    let ok;
    try { ok = await window.saveCharacters(snapshot); } finally { internal--; }
    const grid = document.getElementById("char-sections-container");
    if (grid && typeof renderIndexSections === "function") renderIndexSections(grid);
    toast(ok === false ? "Restored here, but syncing failed." : label + " restored ✓", { type: ok === false ? "warn" : "success" });
  }

  if (typeof window.deleteCharacter === "function") {
    const origDelete = window.deleteCharacter;
    window.deleteCharacter = async function (id) {
      const before = getCharacters();
      const gone = before.find(c => c.id === id);
      const snapshot = clone(before);
      // On the character page the site navigates to the index right after deleting,
      // so the snapshot is parked in sessionStorage and the index offers the undo.
      try { sessionStorage.setItem(UNDO_KEY, JSON.stringify({ t: Date.now(), name: gone ? gone.name || "Character" : "Character", snapshot })); } catch (_) {}
      internal++;
      try { await origDelete.apply(this, arguments); } finally { internal--; }
      const deleted = getCharacters().length < before.length;
      if (!deleted) { try { sessionStorage.removeItem(UNDO_KEY); } catch (_) {} return; }
      if (!document.getElementById("char-name")) {            // still on the index
        try { sessionStorage.removeItem(UNDO_KEY); } catch (_) {}
        showUndo(`"${gone ? gone.name || "Character" : "Character"}" deleted`, () => restoreSnapshot(snapshot, "Character"));
      }
    };
  }

  if (typeof window.deleteStory === "function") {
    const origDeleteStory = window.deleteStory;
    window.deleteStory = async function (charId, storyId) {
      const snapshot = clone(getCharacters());
      const owner = snapshot.find(c => c.id === charId);
      const story = owner && (owner.stories || []).find(s => s.id === storyId);
      const had = owner ? (owner.stories || []).length : 0;
      internal++;
      try { await origDeleteStory.apply(this, arguments); } finally { internal--; }
      const now = (getCharacters().find(c => c.id === charId) || {}).stories;
      if (story && now && now.length < had) {
        showUndo(`"${story.title || "Story"}" deleted`, async () => {
          await restoreSnapshot(snapshot, "Story");
          if (typeof renderStories === "function" && typeof pageCharId === "function" && pageCharId()) renderStories(pageCharId());
        });
      }
    };
  }

  function offerPendingUndo() {
    let p = null;
    try { p = JSON.parse(sessionStorage.getItem(UNDO_KEY) || "null"); sessionStorage.removeItem(UNDO_KEY); } catch (_) {}
    if (!p || !Array.isArray(p.snapshot) || Date.now() - p.t > 60000) return;
    if (getCharacters().length >= p.snapshot.length) return;
    showUndo(`"${p.name}" deleted`, () => restoreSnapshot(p.snapshot, "Character"));
  }

  // ════════════════════════════════════════════════════════════════════
  // IMAGE LOADING POLISH
  // lazy loading + shimmer while loading + graceful fallback for broken URLs
  // ════════════════════════════════════════════════════════════════════
  const AVATAR_CLASSES = [
    ["rel-avatar", "rel-avatar-placeholder"],
    ["tree-sb-avatar", "tree-sb-avatar-placeholder"],
    ["mini-avatar", "mini-avatar-placeholder"],
  ];

  function polishImg(img) {
    if (img.dataset.polished) return;
    if (img.closest("#print-sheet, .lightbox, svg")) return;
    img.dataset.polished = "1";
    if (!img.hasAttribute("loading")) img.loading = "lazy";
    img.decoding = "async";

    const holder = img.parentElement;
    if (!holder) return;
    const isLoaded = () => img.complete && img.naturalWidth > 0;
    const isBroken = () => img.complete && img.naturalWidth === 0 && !!img.getAttribute("src");

    const ok = () => {
      holder.classList.remove("img-loading", "img-broken-holder");
      img.classList.remove("img-broken");
    };
    const fail = () => {
      holder.classList.remove("img-loading");
      // small round avatars / index cards get a letter placeholder like the "no image" case
      const avatar = AVATAR_CLASSES.find(([cls]) => img.classList.contains(cls));
      const isCard = holder.classList.contains("char-card-img-wrap");
      if (avatar || isCard) {
        const ph = document.createElement("div");
        const letter = ((img.alt || "?").trim()[0] || "?").toUpperCase();
        if (avatar) { ph.className = img.className + " " + avatar[1]; ph.textContent = "?"; }
        else { ph.className = "char-card-placeholder"; ph.textContent = letter; }
        img.replaceWith(ph);
        return;
      }
      img.classList.add("img-broken");
      holder.classList.add("img-broken-holder");
    };

    img.addEventListener("load", ok);
    img.addEventListener("error", fail);

    if (isLoaded()) ok();
    else if (isBroken()) fail();
    else if (img.getAttribute("src")) holder.classList.add("img-loading");
  }

  function polishAll(root) {
    if (root.nodeType !== 1) return;
    if (root.tagName === "IMG") polishImg(root);
    root.querySelectorAll && root.querySelectorAll("img").forEach(polishImg);
  }

  function startImagePolish() {
    polishAll(document.body);
    new MutationObserver(muts => {
      muts.forEach(m => m.addedNodes.forEach(polishAll));
    }).observe(document.body, { childList: true, subtree: true });
  }

  // ════════════════════════════════════════════════════════════════════
  // BIRTHDAYS
  // ════════════════════════════════════════════════════════════════════
  const MONTH_KEYS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

  // "March 14", "14 Mar", "14th of March 1998", "14.03.1998", "14/03", "1998-03-14"  ->  { month: 0-11, day: 1-31 | null }
  // Numeric dates are read as DD/MM (like the stats page); MM/DD is used when the second number can't be a month.
  function parseBirthday(raw) {
    const b = String(raw || "").trim().toLowerCase();
    if (!b) return null;

    const mi = MONTH_KEYS.findIndex(m => new RegExp("\\b" + m).test(b));
    if (mi >= 0) {
      const nums = [...b.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\b/g)].map(m => +m[1]).filter(n => n >= 1 && n <= 31);
      return { month: mi, day: nums.length ? nums[0] : null };
    }

    let m = b.match(/^(\d{4})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{1,2})/);
    if (m) {
      const mo = +m[2], d = +m[3];
      return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? { month: mo - 1, day: d } : null;
    }
    m = b.match(/^(\d{1,2})\s*[\/.\-]\s*(\d{1,2})/);
    if (m) {
      let d = +m[1], mo = +m[2];
      if (mo > 12 && d <= 12) { const t = d; d = mo; mo = t; }
      return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? { month: mo - 1, day: d } : null;
    }
    return null;
  }
  window.parseBirthday = parseBirthday;

  const isLeap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  function occurrence(year, month, day) {
    if (month === 1 && day === 29 && !isLeap(year)) day = 28;
    return new Date(year, month, day);
  }
  const dayKey = d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  const BDAY_DISMISS_KEY = "oc_bday_dismissed";
  const BDAY_WINDOW = 14;            // days ahead shown as "coming up"

  function renderBirthdayBanner(filter) {
    const grid = document.getElementById("char-sections-container");
    if (!grid || !grid.parentElement) return;
    let el = document.getElementById("birthday-banner");
    if (!el) {
      el = document.createElement("div");
      el.id = "birthday-banner";
      grid.parentElement.insertBefore(el, grid.parentElement.firstChild);
    }
    el.innerHTML = "";
    if (filter) return;                                    // hide while searching

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let dismissed = null;
    try { dismissed = localStorage.getItem(BDAY_DISMISS_KEY); } catch (_) {}
    if (dismissed === dayKey(today)) return;

    const todayList = [], soonList = [];
    getCharacters().filter(c => !c.mini && !c.deceased).forEach(c => {
      const b = parseBirthday(c.birthday);
      if (!b || b.day == null) return;
      let occ = occurrence(today.getFullYear(), b.month, b.day);
      if (occ < today) occ = occurrence(today.getFullYear() + 1, b.month, b.day);
      const diff = Math.round((occ - today) / 86400000);
      if (diff === 0) todayList.push({ c, occ, diff });
      else if (diff <= BDAY_WINDOW) soonList.push({ c, occ, diff });
    });
    if (!todayList.length && !soonList.length) return;
    soonList.sort((a, b) => a.diff - b.diff || (a.c.name || "").localeCompare(b.c.name || ""));
    todayList.sort((a, b) => (a.c.name || "").localeCompare(b.c.name || ""));

    const link = c => `<a href="character.html?id=${encodeURIComponent(c.id)}">${escHtml(c.name || "Unnamed")}</a>`;
    const joinNames = arr => arr.length < 2 ? arr.join("") : arr.slice(0, -1).join(", ") + " and " + arr[arr.length - 1];
    const when = d => d === 1 ? "tomorrow" : `in ${d} days`;

    const lines = [];
    if (todayList.length) {
      lines.push(`<div class="bday-line">Happy birthday, ${joinNames(todayList.map(x => link(x.c)))}! 🎉</div>`);
    }
    if (soonList.length) {
      const shown = soonList.slice(0, 4).map(x =>
        `${link(x.c)} <span class="bday-when">(${escHtml(x.occ.toLocaleDateString(undefined, { month: "short", day: "numeric" }))}, ${when(x.diff)})</span>`);
      const more = soonList.length > 4 ? ` <span class="bday-when">+ ${soonList.length - 4} more</span>` : "";
      lines.push(`<div class="bday-line">${todayList.length ? "Also coming up" : "Coming up"}: ${shown.join(" · ")}${more}</div>`);
    }

    el.innerHTML = `
      <div class="bday-banner${todayList.length ? " bday-banner--today" : ""}" role="status">
        <span class="bday-emoji">${todayList.length ? "🎂" : "🎈"}</span>
        <div class="bday-text">${lines.join("")}</div>
        <button type="button" class="bday-close" aria-label="Hide until tomorrow" title="Hide until tomorrow">✕</button>
      </div>`;
    el.querySelector(".bday-close").addEventListener("click", () => {
      try { localStorage.setItem(BDAY_DISMISS_KEY, dayKey(today)); } catch (_) {}
      el.innerHTML = "";
    });
  }

  // keep the banner in sync every time the index re-renders (initial load, GitHub sync, search…)
  if (typeof window.renderIndexSections === "function") {
    const origRender = window.renderIndexSections;
    window.renderIndexSections = function (container, filter) {
      const out = origRender.apply(this, arguments);
      try { renderBirthdayBanner(filter); } catch (e) { console.error(e); }
      return out;
    };
  }

  // ════════════════════════════════════════════════════════════════════
  // SEARCH SHORTCUT  ( "/" focuses the search box, Esc clears it )
  // ════════════════════════════════════════════════════════════════════
  function initSearchShortcut() {
    const input = document.getElementById("search-input");
    if (!input) return;
    input.title = "Search names, nicknames, fandoms, occupations…  (press / to focus)";
    document.addEventListener("keydown", e => {
      const t = e.target;
      const typing = t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
      if (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (document.querySelector(".editor-overlay.open")) return;
        e.preventDefault();
        input.focus();
        input.select();
      } else if (e.key === "Escape" && t === input) {
        if (input.value) { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); }
        else input.blur();
      }
    });
  }

  // ════════════════════════════════════════════════════════════════════
  // CHARACTER PAGE: remember the Overview tab in the URL, back-to-top
  // ════════════════════════════════════════════════════════════════════
  const OV_TABS = ["overview", "details", "relationships", "tree", "timeline", "stories"];

  function initTabHash() {
    if (!document.getElementById("tab-overview")) return;
    const clickTab = name => { const b = document.getElementById("tab-" + name); if (b) b.click(); };
    OV_TABS.forEach(name => {
      document.getElementById("tab-" + name)?.addEventListener("click", () => {
        try { history.replaceState(null, "", name === "overview" ? location.pathname + location.search : "#" + name); } catch (_) {}
      });
    });
    const fromHash = () => { const h = location.hash.slice(1); if (OV_TABS.includes(h)) clickTab(h); };
    fromHash();
    window.addEventListener("hashchange", fromHash);
  }

  function initBackToTop() {
    if (document.querySelector(".web-wrap")) return;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "to-top";
    b.textContent = "↑";
    b.title = "Back to top";
    b.setAttribute("aria-label", "Back to top");
    b.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
    document.body.appendChild(b);
    let ticking = false;
    window.addEventListener("scroll", () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => { b.classList.toggle("show", window.scrollY > 600); ticking = false; });
    }, { passive: true });
  }

  // ════════════════════════════════════════════════════════════════════
  // PRINT / SAVE AS PDF
  // Builds a clean, light-themed sheet (always light, even in dark mode) that is the
  // only thing the print stylesheet shows.
  // ════════════════════════════════════════════════════════════════════
  const PRINT_KEY = "oc_print_opts";
  const PRINT_DEFAULTS = { refs: true, basics: true, appearance: true, details: true, story: true, relationships: true, links: true };
  const PRINT_LABELS = [
    ["refs", "Reference sheets"],
    ["basics", "Basic info (age, pronouns, …)"],
    ["appearance", "Appearance"],
    ["details", "Details"],
    ["story", "Overview & background"],
    ["relationships", "Relationships"],
    ["links", "Links"],
  ];

  function loadPrintOpts() {
    try { return { ...PRINT_DEFAULTS, ...JSON.parse(localStorage.getItem(PRINT_KEY) || "{}") }; }
    catch (_) { return { ...PRINT_DEFAULTS }; }
  }

  function buildPrintSheet(c, o) {
    const e = escHtml;
    const all = getCharacters();
    const parts = [];

    const basics = [["Pronouns", c.pronouns], ["Age", c.age], ["Birthday", c.birthday], ["Heritage", c.heritage], ["Occupation", c.occupation],
                    ["Status", c.deceased ? "Deceased" : ""]].filter(r => r[1]);
    parts.push(`<h1>${e(c.name || "Unnamed")}</h1>${c.fandom ? `<div class="ps-fandom">${e(c.fandom)}</div>` : ""}`);
    if (o.basics && basics.length) {
      parts.push(`<table>${basics.map(r => `<tr><td>${r[0]}</td><td>${e(r[1])}</td></tr>`).join("")}</table>`);
    }

    if (o.refs) {
      const sheets = typeof getRefSheets === "function" ? getRefSheets(c) : (c.refImage ? [{ src: c.refImage, label: "" }] : []);
      if (sheets.length) {
        parts.push(`<div class="ps-refs">${sheets.map(s =>
          `<figure><img src="${e(s.src)}" alt="" loading="eager" />${s.label ? `<figcaption>${e(s.label)}</figcaption>` : ""}</figure>`).join("")}</div>`);
      }
    }

    if (o.appearance && (c.appearance || "").trim()) {
      parts.push(`<h2>Appearance</h2><div class="ps-text">${e(c.appearance.trim())}</div>`);
    }

    if (o.details) {
      let details = (c.details || []).filter(d => (d.value || "").trim());
      const hasNick = (c.details || []).some(d => d.key === "nickname" || (d.label || "").toLowerCase() === "nickname");
      if ((c.nicknames || "").trim() && !hasNick) details = [{ label: "Nickname", value: c.nicknames }, ...details];
      if (details.length) {
        parts.push(`<h2>Details</h2><dl>${details.map(d =>
          `<div class="${(d.value || "").length > 70 || /\n/.test(d.value) ? "wide" : ""}"><dt>${e(d.label || d.key || "")}</dt><dd>${e(d.value)}</dd></div>`).join("")}</dl>`);
      }
    }

    if (o.story) {
      const overview = (c.overview || "").trim();
      let bg = c.background || "";
      if (c.history && !bg.includes(c.history)) bg = [bg, c.history].filter(Boolean).join("\n\n");
      bg = bg.trim();
      if (overview) parts.push(`<h2>Overview</h2><div class="ps-text">${e(overview)}</div>`);
      if (bg) parts.push(`<h2>Background &amp; History</h2><div class="ps-text">${e(bg)}</div>`);
    }

    if (o.relationships && (c.relationships || []).length) {
      const items = c.relationships.map(r => {
        const m = r.charId ? all.find(x => x.id === r.charId) : null;
        const name = m ? m.name || "Unnamed" : r.name || "Unknown";
        const tag = r.canon === "canon" ? "canon" : r.canon === "noncanon" ? "OC" : "";
        const sub = [r.type, tag].filter(Boolean).join(" · ");
        return `<li><b>${e(name)}</b>${sub ? ` <span class="ps-sub">— ${e(sub)}</span>` : ""}${r.description ? `<div class="ps-desc">${e(r.description)}</div>` : ""}</li>`;
      });
      parts.push(`<h2>Relationships</h2><ul>${items.join("")}</ul>`);
    }

    if (o.links) {
      const l = c.links || {};
      const rows = [["Unvale", l.unvale], ["CharacterHub", l.characterhub], ["Artfight", l.artfight], ["Art Attack", l.artattack], ["Toyhou.se", l.toyhouse], ["Playlist", l.spotify]]
        .concat((c.customLinks || []).map(x => [x.title || "Link", x.url])).filter(r => r[1]);
      if (rows.length) parts.push(`<h2>Links</h2><ul>${rows.map(r => `<li><b>${e(r[0])}</b> — ${e(r[1])}</li>`).join("")}</ul>`);
    }

    parts.push(`<div class="ps-foot">Printed ${e(new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }))}</div>`);
    return parts.join("");
  }

  function waitForImages(root, maxMs) {
    const imgs = [...root.querySelectorAll("img")];
    return Promise.race([
      Promise.all(imgs.map(img => img.complete ? null : new Promise(res => { img.onload = img.onerror = res; }))),
      new Promise(res => setTimeout(res, maxMs)),
    ]);
  }

  async function printCharacter(c, opts) {
    document.getElementById("print-sheet")?.remove();
    const sheet = document.createElement("div");
    sheet.id = "print-sheet";
    sheet.innerHTML = buildPrintSheet(c, opts);
    document.body.appendChild(sheet);
    await waitForImages(sheet, 6000);
    window.addEventListener("afterprint", () => sheet.remove(), { once: true });
    window.print();
  }

  function openPrintDialog() {
    const id = typeof pageCharId === "function" ? pageCharId() : null;
    const c = id ? getCharacters().find(x => x.id === id) : null;
    if (!c) { toast("Couldn't find this character.", { type: "error" }); return; }

    let ov = document.getElementById("print-overlay");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "print-overlay";
      ov.className = "editor-overlay";
      ov.innerHTML = `
        <div class="editor-modal print-modal">
          <div class="editor-modal-header">
            <h2 class="editor-modal-title">Print / save as PDF</h2>
            <button type="button" class="editor-close" id="print-close" aria-label="Close">✕</button>
          </div>
          <div class="print-body">
            <p class="print-hint">Choose what goes on the sheet. In the print window, pick <strong>Save as PDF</strong> as the destination to get a file you can send to an artist.</p>
            <div class="print-opts" id="print-opts"></div>
            <div class="print-actions">
              <button type="button" class="editor-btn-cancel" id="print-cancel">Cancel</button>
              <button type="button" class="editor-btn-save" id="print-go">Print / Save PDF</button>
            </div>
          </div>
        </div>`;
      document.body.appendChild(ov);
      const close = () => { ov.classList.remove("open"); document.body.style.overflow = ""; };
      ov.addEventListener("click", e => { if (e.target === ov) close(); });
      ov.querySelector("#print-close").addEventListener("click", close);
      ov.querySelector("#print-cancel").addEventListener("click", close);
      document.addEventListener("keydown", e => { if (e.key === "Escape" && ov.classList.contains("open")) close(); });
      ov.querySelector("#print-go").addEventListener("click", () => {
        const opts = {};
        ov.querySelectorAll("#print-opts input").forEach(i => { opts[i.dataset.k] = i.checked; });
        try { localStorage.setItem(PRINT_KEY, JSON.stringify(opts)); } catch (_) {}
        close();
        const id2 = pageCharId();
        const ch = getCharacters().find(x => x.id === id2);
        if (ch) printCharacter(ch, opts);
      });
    }
    const saved = loadPrintOpts();
    ov.querySelector("#print-opts").innerHTML = PRINT_LABELS.map(([k, label]) =>
      `<label><input type="checkbox" data-k="${k}" ${saved[k] ? "checked" : ""} /> ${label}</label>`).join("");
    ov.classList.add("open");
    document.body.style.overflow = "hidden";
  }

  function initPrintButton() {
    document.getElementById("char-print-btn")?.addEventListener("click", openPrintDialog);
  }

  // ════════════════════════════════════════════════════════════════════
  // WORD COUNTERS
  // Live count under the overview / background / story text boxes, and a permanent
  // count at the bottom of the story reader. Refreshed whenever an editor or the
  // reader is opened (their text is filled in by script.js just before that).
  // ════════════════════════════════════════════════════════════════════
  const countWords = t => { const m = String(t || "").trim().match(/\S+/g); return m ? m.length : 0; };
  const wordLabel = n => `${n.toLocaleString()} ${n === 1 ? "word" : "words"}`;
  const counterUpdaters = [];

  function attachCounter(source, readValue, placeAfter, cls) {
    if (!source || !placeAfter || source.dataset.wcAttached) return;
    source.dataset.wcAttached = "1";
    const el = document.createElement("div");
    el.className = cls;
    placeAfter.insertAdjacentElement("afterend", el);
    const update = () => { el.textContent = wordLabel(countWords(readValue())); };
    update();
    counterUpdaters.push(update);
    return update;
  }

  function initWordCounters() {
    ["oef-overview", "oef-background", "ef-overview", "ef-background", "sef-body"].forEach(id => {
      const ta = document.getElementById(id);
      if (!ta) return;
      const update = attachCounter(ta, () => ta.value, ta, "word-count");
      if (update) ta.addEventListener("input", update);
    });
    const body = document.getElementById("story-reader-body");
    attachCounter(body, () => body.textContent, body, "word-count word-count--reader");

    const refresh = () => { counterUpdaters.forEach(fn => fn()); setTimeout(() => counterUpdaters.forEach(fn => fn()), 0); };
    const watch = new MutationObserver(refresh);
    ["overview-editor-overlay", "editor-overlay", "story-editor-overlay", "story-reader-overlay"].forEach(id => {
      const ov = document.getElementById(id);
      if (ov) watch.observe(ov, { attributes: true, attributeFilter: ["class"] });
    });
  }

  // ════════════════════════════════════════════════════════════════════
  // INIT
  // ════════════════════════════════════════════════════════════════════
  document.addEventListener("DOMContentLoaded", () => {
    const steps = [injectThemeToggle, startImagePolish, initSearchShortcut, initTabHash, initBackToTop, initPrintButton, initWordCounters, offerPendingUndo];
    steps.forEach(fn => { try { fn(); } catch (e) { console.error("features.js:", fn.name, e); } });
    try { renderBirthdayBanner(""); } catch (e) { console.error(e); }
  });
})();

// ══════════════════════════════════════════════════════════════════════
// STATS PAGE
// Relies on script.js (getCharacters, loadFromGist, isConnected, setStatus, escHtml).
// ══════════════════════════════════════════════════════════════════════

(function () {
  const root = document.getElementById("stats-root");
  if (!root) return;

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const MONTHS_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  // ── helpers ──────────────────────────────────────────────────────────
  const clean = s => String(s || "").trim();
  const words = s => (clean(s).match(/\S+/g) || []).length;
  const fmt = n => n.toLocaleString();
  const titleCase = s => s.charAt(0).toUpperCase() + s.slice(1);

  // Group characters by one or more keys (case-insensitive). Each group keeps the
  // characters in it, so the hover list can show who is in each bar.
  function groupBy(chars, keysFn) {
    const map = new Map();
    chars.forEach(c => {
      const seen = new Set();
      [].concat(keysFn(c)).forEach(v => {
        const label = clean(v);
        if (!label) return;
        const key = label.toLowerCase();
        if (seen.has(key)) return;           // a character counts once per category
        seen.add(key);
        if (!map.has(key)) map.set(key, { label, count: 0, chars: [] });
        const e = map.get(key);
        e.count++;
        e.chars.push(c);
      });
    });
    return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }

  // Same as groupBy, but adds a "None" row (always first, so it never hides behind
  // "+ more") listing characters that have nothing filled in for this field.
  function groupWithNone(chars, keysFn) {
    const rows = groupBy(chars, keysFn);
    const none = chars.filter(c => ![].concat(keysFn(c)).some(v => clean(v)));
    if (none.length) rows.unshift({ label: "None", count: none.length, chars: none, soft: true });
    return rows;
  }

  function ageOf(c) {
    const m = clean(c.age).match(/\d+/);
    return m ? parseInt(m[0], 10) : null;
  }

  const AGE_BUCKETS = [
    { label: "Under 10", test: a => a <= 10 },          // 10 is included here so nobody falls in a gap
    { label: "11–13",    test: a => a >= 11 && a <= 13 },
    { label: "14–18",    test: a => a >= 14 && a <= 18 },
    { label: "19–24",    test: a => a >= 19 && a <= 24 },
    { label: "25–30",    test: a => a >= 25 && a <= 30 },
    { label: "31–39",    test: a => a >= 31 && a <= 39 },
    { label: "40–49",    test: a => a >= 40 && a <= 49 },
    { label: "50+",      test: a => a >= 50 },
  ];

  // Birth month from: a month name ("March 14", "14 Mar"), DD/MM/YYYY (also . or -),
  // or YYYY-MM-DD. Returns 0–11, or -1 if it can't tell.
  function monthOf(c) {
    const b = clean(c.birthday).toLowerCase();
    if (!b) return -1;
    const named = MONTHS.findIndex(m => new RegExp("\\b" + m.toLowerCase()).test(b));
    if (named >= 0) return named;

    let m = b.match(/^(\d{4})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{1,2})/);       // YYYY-MM-DD
    if (m) { const mo = +m[2]; return mo >= 1 && mo <= 12 ? mo - 1 : -1; }

    m = b.match(/^(\d{1,2})\s*[\/.\-]\s*(\d{1,2})(?:\s*[\/.\-]\s*\d{2,4})?/);      // DD/MM[/YYYY]
    if (m) {
      const day = +m[1], mo = +m[2];
      if (mo >= 1 && mo <= 12) return mo - 1;
      if (day >= 1 && day <= 12) return day - 1;   // looks like MM/DD instead
    }
    return -1;
  }

  const normPronouns = p => clean(p).toLowerCase().replace(/\s*[\/,]\s*/g, "/").replace(/\s+/g, " ");

  // "Italian-Irish", "Italian & Irish", "Italian/Irish", "Italian, Irish" → separate heritages
  const splitHeritage = h => clean(h).split(/[,\/&;\-–—]| and /i).map(clean).filter(Boolean).map(titleCase);

   // "F1 Driver (Ferrari)" → F1 Driver
// "Journalist, working at the New York Post" → Journalist
// "Writer / Illustrator" or "Chef & Baker" → two separate jobs
function splitOccupation(o) {
  let s = clean(o), prev;
  do {                                                   // strip (…), […], {…}, nested too
    prev = s;
    s = s.replace(/[\(\[\{][^\(\)\[\]\{\}]*[\)\]\}]/g, " ");
  } while (s !== prev);
  s = s.replace(/[\(\[\{].*$/, " ");                     // unclosed bracket: drop the rest
  s = s.split(",")[0];                                   // keep only what's before the first comma
  return s.split(/[\/&]/).map(clean).filter(Boolean).map(titleCase);
}

  // ── colour by share of the whole ─────────────────────────────────────
  // 0% = pale dusty blue, 50%+ = deep plum. Everything in between is a smooth blend.
  function shareColor(share) {
    const t = Math.min(1, Math.max(0, share) / 0.5);
    return `hsl(${205 + 130 * t}, ${30 + 15 * t}%, ${76 - 40 * t}%)`;
  }

  // ── hover tooltips ───────────────────────────────────────────────────
  let tips = [];
  const addTip = (title, chars) => { tips.push({ title, chars }); return tips.length - 1; };

  const tipEl = document.createElement("div");
  tipEl.id = "stat-tip";
  document.body.appendChild(tipEl);
  let tipCur = null;

  function hideTip() { tipEl.style.display = "none"; tipCur = null; }

  function placeTip(x, y) {
    const pad = 14, r = tipEl.getBoundingClientRect();
    let left = x + pad, top = y + pad;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - pad;
    if (top + r.height > window.innerHeight - 8) top = window.innerHeight - r.height - 8;
    tipEl.style.left = Math.max(8, left) + "px";
    tipEl.style.top = Math.max(8, top) + "px";
  }

  function showTip(el, x, y) {
    if (el !== tipCur) {
      const t = tips[+el.dataset.tip];
      if (!t) { hideTip(); return; }
      const names = t.chars.map(c => c.name || "Unnamed").sort((a, b) => a.localeCompare(b));
      const MAX = 40;
      tipEl.innerHTML =
        `<div class="tip-title">${escHtml(t.title)} <span>${names.length}</span></div>` +
        `<div class="tip-list ${names.length > 12 ? "cols" : ""}">` +
        names.slice(0, MAX).map(n => `<div>${escHtml(n)}</div>`).join("") +
        (names.length > MAX ? `<div class="tip-more">+ ${names.length - MAX} more</div>` : "") +
        `</div>`;
      tipEl.style.display = "block";
      tipCur = el;
    }
    placeTip(x, y);
  }

  root.addEventListener("mousemove", e => {
    const el = e.target.closest("[data-tip]");
    el ? showTip(el, e.clientX, e.clientY) : hideTip();
  });
  root.addEventListener("mouseleave", hideTip);

  // Touch screens have no hover: tap a bar to show the list, tap elsewhere to close it.
  root.addEventListener("click", e => {
    const more = e.target.closest(".more-btn");
    if (more) {
      const chart = more.previousElementSibling;
      const open = chart.classList.toggle("expanded");
      more.textContent = open ? "Show less" : `+ ${more.dataset.more} more`;
      return;
    }
    if (window.matchMedia("(hover: none)").matches) {
      const el = e.target.closest("[data-tip]");
      el ? showTip(el, e.clientX, e.clientY) : hideTip();
    }
  });
  window.addEventListener("scroll", hideTip, { passive: true });

  // ── building blocks ──────────────────────────────────────────────────
  function barChart(rows, limit) {
    if (!rows.length) return `<p class="stat-empty">Nothing filled in yet.</p>`;
    limit = limit || 10;
    const total = rows.reduce((s, r) => s + r.count, 0) || 1;
    const max = Math.max(...rows.map(r => r.count), 1);

    const html = rows.map((r, i) => {
  const share = r.count / total;
  const pct = r.count === 0 ? "0%" : share * 100 < 1 ? "<1%" : Math.round(share * 100) + "%";
  const color = r.soft ? "#b9b3aa" : shareColor(share);
  return `
      <div class="bar-row${i >= limit ? " bar-extra" : ""}" data-tip="${addTip(r.label, r.chars)}">
        <span class="bar-label">${escHtml(r.label)}</span>
        <span class="bar-track"><span class="bar-fill" style="width:${(r.count / max) * 100}%;background:${color} !important"></span></span>
        <span class="bar-val">${r.count}<span class="bar-pct">${pct}</span></span>
      </div>`;
    }).join("");

    const hidden = rows.length - limit;
    const more = hidden > 0 ? `<button type="button" class="more-btn" data-more="${hidden}">+ ${hidden} more</button>` : "";
    return `<div class="bar-chart">${html}</div>${more}`;
  }

  const card = (title, note, body) =>
    `<section class="stat-card"><h2>${escHtml(title)}</h2>${note ? `<p class="stat-card-note">${escHtml(note)}</p>` : ""}${body}</section>`;

  function leaderboard(chars, valueFn, unit, n) {
    const rows = chars
      .map(c => ({ c, v: valueFn(c) }))
      .filter(r => r.v > 0)
      .sort((a, b) => b.v - a.v)
      .slice(0, n || 5);
    if (!rows.length) return `<p class="stat-empty">Nothing here yet.</p>`;
    return rows.map((r, i) => `
      <div class="lb-row">
        <span class="lb-rank">${i + 1}</span>
        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
          <a class="lb-name" href="character.html?id=${encodeURIComponent(r.c.id)}">${escHtml(r.c.name || "Unnamed")}</a>
          ${r.c.fandom ? `<span class="lb-fandom">${escHtml(r.c.fandom)}</span>` : ""}
        </span>
        <span class="lb-val">${fmt(r.v)} ${unit}</span>
      </div>`).join("");
  }

  // ── main render ──────────────────────────────────────────────────────
  function render() {
    tips = [];
    hideTip();
    const chars = getCharacters().filter(c => !c.mini);

    if (!chars.length) {
      root.innerHTML = `<p class="empty-state">No characters yet — add some on the <a href="index.html">homepage</a> and the stats will appear here.</p>`;
      return;
    }

    // Totals
    const fandoms        = groupBy(chars, c => c.fandom || "Uncategorized");
    const galleryTotal   = chars.reduce((s, c) => s + (c.gallery || []).length, 0);
    const otherTotal     = chars.reduce((s, c) => s + (c.otherArt || []).length, 0);
    const storyTotal     = chars.reduce((s, c) => s + (c.stories || []).length, 0);
    const backstoryWords = c => words(c.background) + words(c.history);
    const wordTotal      = chars.reduce((s, c) => s + backstoryWords(c), 0);
    const ages           = chars.map(ageOf).filter(a => a !== null);
    const avgAge         = ages.length ? Math.round(ages.reduce((s, a) => s + a, 0) / ages.length) : null;

    const tiles = [
      [chars.length, "Characters"],
      [fandoms.length, "Fandoms / settings"],
      [galleryTotal, "Gallery images"],
      [otherTotal, "Art by others"],
      [storyTotal, "Stories"],
      [wordTotal, "Backstory words"],
      [avgAge ?? "—", "Average age"],
    ].map(([n, l]) => `<div class="stat-tile"><div class="stat-tile-num">${typeof n === "number" ? fmt(n) : n}</div><div class="stat-tile-label">${l}</div></div>`).join("");

    const legend = `
      <div class="share-legend">
        <span>Bar colour = share of the chart</span>
        <span class="share-legend-bar" style="background:linear-gradient(to right,${shareColor(0)},${shareColor(0.25)},${shareColor(0.5)})"></span>
        <span>0% → 50%+</span>
        <span class="share-legend-hint">Hover (or tap) a bar to see who is in it</span>
      </div>`;

    // Fandoms
    const fandomCard = card("Characters per fandom", "", barChart(fandoms, 12));

    // Age ranges
    const ageRows = AGE_BUCKETS.map(b => ({ label: b.label, chars: chars.filter(c => { const a = ageOf(c); return a !== null && b.test(a); }) }))
      .map(r => ({ ...r, count: r.chars.length }));
    const unknownAge = chars.filter(c => ageOf(c) === null);
    if (unknownAge.length) ageRows.push({ label: "Unknown / ageless", count: unknownAge.length, chars: unknownAge, soft: true });
    const ageCard = card("Age ranges", "The first number in the Age field is used, so text like \"20s\" or \"~300 (looks 25)\" still counts.", barChart(ageRows, 10));

    // Pronouns / heritage / occupation
    const pronounCard  = card("Pronouns", "", barChart(groupWithNone(chars, c => normPronouns(c.pronouns)), 10));
    const heritageCard = card("Heritage", "Split on commas, slashes, hyphens, “&” and “and”, so mixed heritage counts for each part.", barChart(groupWithNone(chars, c => splitHeritage(c.heritage)), 10));
    const occCard = card("Occupations",
  "Brackets and anything after a comma are ignored; “/” and “&” count as separate jobs.",
  barChart(groupWithNone(chars, c => splitOccupation(c.occupation)), 10));

    // Birthday months
    const monthChars = Array.from({ length: 12 }, () => []);
    chars.forEach(c => { const m = monthOf(c); if (m >= 0) monthChars[m].push(c); });
    const mMax = Math.max(...monthChars.map(a => a.length), 1);
    const monthTotal = monthChars.reduce((s, a) => s + a.length, 0) || 1;
    const monthCard = card("Birthdays by month", "Month names or DD/MM/YYYY both work.",
      monthChars.some(a => a.length) ? `<div class="col-chart">${monthChars.map((list, i) => {
        const n = list.length;
        return `
        <div class="col-item" ${n ? `data-tip="${addTip(MONTHS_FULL[i], list)}"` : ""}>
          <span class="col-val">${n || ""}</span>
          <div class="col-bar ${n ? "" : "empty"}" style="height:${n ? (n / mMax) * 100 : 3}%;${n ? `background:${shareColor(n / monthTotal)}` : ""}"></div>
          <span class="col-label">${MONTHS[i]}</span>
        </div>`;
      }).join("")}</div>` : `<p class="stat-empty">Nothing filled in yet.</p>`);

    // Tagged-in-galleries count
    const tagCounts = new Map();
    chars.forEach(c => (c.gallery || []).forEach(g => (g.characterIds || []).forEach(id => tagCounts.set(id, (tagCounts.get(id) || 0) + 1))));

    const boards = [
      card("Biggest galleries", "Most images in own gallery", leaderboard(chars, c => (c.gallery || []).length, "images")),
      card("Most art by others", "Most fanart / gifts / commissions", leaderboard(chars, c => (c.otherArt || []).length, "pieces")),
      card("Longest backstories", "Background + history, by word count", leaderboard(chars, backstoryWords, "words")),
      card("Most written about", "Total words across all stories", leaderboard(chars, c => (c.stories || []).reduce((s, st) => s + words(st.body), 0), "words")),
      card("Most social", "Most relationships listed", leaderboard(chars, c => (c.relationships || []).length, "relationships")),
      card("Most tagged", "Appears most in other characters' galleries", leaderboard(chars, c => tagCounts.get(c.id) || 0, "tags")),
    ];

    root.innerHTML = `
      ${legend}
      <div class="stat-tiles">${tiles}</div>
      <div class="stat-grid">
        ${fandomCard}${ageCard}${pronounCard}${heritageCard}${occCard}${monthCard}
        ${boards.join("")}
      </div>`;
  }

  // ── init ─────────────────────────────────────────────────────────────
  document.addEventListener("DOMContentLoaded", async () => {
    render();
    if (typeof isConnected === "function" && isConnected()) {
      await loadFromGist();
      render();
    } else if (typeof setStatus === "function") {
      setStatus("off");
    }
  });
})();

// ══════════════════════════════════════════════════════════════════════
// TIMELINE.JS — everything about the Timeline tab lives here.
//
// The timeline is SELF-CONTAINED. It never changes what the rest of the page shows
// (name, age, ref sheet, relationships, family tree) and nothing in it writes to the
// main profile or to other characters. Every point (and "Now") holds its own copy of:
//   name, pronouns, age, image, note, relationships, family tree, deceased flags.
//
// "Now" carries the current profile over (Overview text as the note, the current
// relationships and family tree). Until it is edited it simply mirrors the profile;
// the first time it is edited it is copied into `timelineNow.data` and from then on
// it is independent.
//
// Data on the character:
//   timelineNow: { year: "", data?: PointData }
//   timeline: [ { id, dir: "past"|"future", n, unit: "days"|"months"|"years", label, ...PointData } ]
//   PointData = {
//     name, pronouns, age, image, note,
//     relationships: [ {charId|null, name, type, canon, link, description} ],
//     treeMap: { [personId]: { parents[], partners[], children[] } } | null,
//     dead:   { [personId]: true }        // deceased ONLY at this point in time
//     people: { [localId]: "Name" }       // people typed into the tree that aren't characters on the site
//   }
//
// script.js only calls window.TL.render(character) and window.TL.openEditor(id).
// ══════════════════════════════════════════════════════════════════════

(function () {
  "use strict";

  const ROLES = ["parents", "partners", "children"];
  const BACK = { parents: "children", children: "parents", partners: "partners" };
  const UNIT_DAYS = { days: 1, months: 30.4375, years: 365.25 };
  const UNIT_NAME = { days: ["day", "days"], months: ["month", "months"], years: ["year", "years"] };
  const NOTE_CHARS = 260;      // longer notes start collapsed
  const NOTE_LINES = 4;
  const NOW = "now";

  let openId = null;                   // which card is unfolded ("now" or a point id)
  const openNotes = new Set();         // cards whose note is expanded

  const $ = (sel, root) => (root || document).querySelector(sel);
  const clone = o => JSON.parse(JSON.stringify(o));
  const charId = () => pageCharId();
  const loadChars = () => getCharacters();
  const loadChar = () => loadChars().find(c => c.id === charId()) || null;
  const blankNode = () => ({ parents: [], partners: [], children: [] });

  // ── points: order, labels ─────────────────────────────────────────────
  const keyOf = p => (p.dir === "future" ? 1 : -1) * (Number(p.n) || 0) * (UNIT_DAYS[p.unit] || 365.25);
  const fmtN = n => { const x = Number(n); return Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100); };

  function autoLabel(p) {
    const x = Number(p.n) || 0;
    const [one, many] = UNIT_NAME[p.unit] || UNIT_NAME.years;
    return `${fmtN(x)} ${x === 1 ? one : many} ${p.dir === "future" ? "later" : "earlier"}`;
  }
  const titleOf = p => p.label || autoLabel(p);

  const nowYear = c => String((c && c.timelineNow && c.timelineNow.year) || "").trim();
  function pointYear(c, p) {
    const y = nowYear(c);
    if (!/^-?\d+$/.test(y) || p.unit !== "years" || !Number.isInteger(Number(p.n))) return "";
    return String(Number(y) + (p.dir === "future" ? 1 : -1) * Number(p.n));
  }
  const subOf = (c, p) => [p.label ? autoLabel(p) : "", pointYear(c, p)].filter(Boolean).join(" · ");

  const pointsOf = c => (Array.isArray(c && c.timeline) ? c.timeline : []).filter(p => p && typeof p === "object" && p.id);
  function sortPts(list) {
    return list.map((p, i) => ({ p, i })).sort((a, b) => keyOf(a.p) - keyOf(b.p) || a.i - b.i).map(x => x.p);
  }
  const sortedPoints = c => sortPts(pointsOf(c));

  // ── data of a point / of "Now" ────────────────────────────────────────
  function mapFromDirect(t, fid) {          // older points stored only the focal person's direct family
    const m = { [fid]: blankNode() };
    ROLES.forEach(r => (t[r] || []).forEach(id => {
      if (!id || id === fid) return;
      if (!m[fid][r].includes(id)) m[fid][r].push(id);
      const n = m[id] || (m[id] = blankNode());
      if (!n[BACK[r]].includes(fid)) n[BACK[r]].push(fid);
    }));
    return m;
  }

  function dataOf(c, src) {
    const d = {
      name: src.name || "", pronouns: src.pronouns || "", age: src.age || "",
      image: src.image || "", note: src.note || "",
      relationships: clone(Array.isArray(src.relationships) ? src.relationships : []),
      dead: { ...(src.dead && typeof src.dead === "object" ? src.dead : {}) },
      people: { ...(src.people && typeof src.people === "object" ? src.people : {}) },
      treeMap: null,
    };
    if (src.treeMap && typeof src.treeMap === "object") d.treeMap = clone(src.treeMap);
    else if (src.tree && typeof src.tree === "object") d.treeMap = mapFromDirect(src.tree, c.id);
    return d;
  }

  // A snapshot of the main profile. READ-ONLY use: copies everything, changes nothing.
  function profileData(c, chars) {
    let map = {};
    try { map = clone(buildEffectiveTree(c, chars).map); } catch (_) { map = {}; }
    if (!map[c.id]) map[c.id] = blankNode();
    const hasKin = ROLES.some(r => map[c.id][r].length) || Object.keys(map).length > 1;
    const dead = {};
    Object.keys(map).forEach(id => { const x = chars.find(y => y.id === id); if (x && x.deceased) dead[id] = true; });
    if (c.deceased) dead[c.id] = true;
    return {
      name: c.name || "", pronouns: c.pronouns || "", age: c.age || "",
      image: c.refImage || c.titleImage || "", note: c.overview || "",
      relationships: clone(c.relationships || []),
      treeMap: hasKin ? map : null, dead, people: {},
    };
  }

  const nowIsCustom = c => !!(c && c.timelineNow && c.timelineNow.data);
  const nowData = (c, chars) => nowIsCustom(c) ? dataOf(c, c.timelineNow.data) : profileData(c, chars);

  function dataFor(c, chars, id) {
    if (id === NOW) return nowData(c, chars);
    const p = pointsOf(c).find(x => x.id === id);
    return p ? dataOf(c, p) : null;
  }

  function labelOf(chars, d, id) {
    const x = chars.find(y => y.id === id);
    if (x) return x.name || "Unnamed";
    return (d.people && d.people[id]) || "(unknown)";
  }
  const isKnown = (chars, d, c, id) => id === c.id || chars.some(y => y.id === id) || !!(d.people && d.people[id]);

  // ══════════════════════════════════════════════════════════════════════
  // CARD BODY PIECES
  // ══════════════════════════════════════════════════════════════════════
  function noteHtml(id, text) {
    const t = (text || "").trim();
    if (!t) return "";
    const long = t.length > NOTE_CHARS || t.split("\n").length > NOTE_LINES;
    const open = openNotes.has(id);
    return `<div class="tl-note-wrap${long && !open ? " is-clamped" : ""}">
      <div class="tl-note">${escHtml(t)}</div>
      ${long ? `<button type="button" class="tl-note-toggle" data-tl-note="${escHtml(id)}">${open ? "Show less" : "Read more"}</button>` : ""}
    </div>`;
  }

  function infoHtml(c, d, id) {
    const rows = [["Name", d.name], ["Pronouns", d.pronouns], ["Age", d.age], ["Status", d.dead && d.dead[c.id] ? "Deceased" : ""]]
      .filter(r => r[1]);
    const table = rows.length
      ? `<table class="char-table tl-info-table">${rows.map(r => `<tr><td>${r[0]}</td><td>${escHtml(r[1])}</td></tr>`).join("")}</table>` : "";
    const note = noteHtml(id, d.note);
    if (!table && !note) return "";
    return `<div class="tl-info">${table}${note}</div>`;
  }

  function imageHtml(d) {
    return d.image ? `<div class="tl-img"><img src="${escHtml(d.image)}" alt="" loading="lazy" /></div>` : "";
  }

  function relsHtml(c, chars, d) {
    const rels = d.relationships || [];
    if (!rels.length) return "";
    const items = rels.map(r => {
      const m = r.charId ? chars.find(x => x.id === r.charId) : null;
      const shown = m ? (m.name || "Unnamed") : (r.name || "Unknown");
      const img = m && (m.titleImage || m.refImage);
      const av = img
        ? `<img class="tl-rel-av" src="${escHtml(img)}" alt="" loading="lazy" />`
        : `<span class="tl-rel-av tl-rel-av-ph">${escHtml((shown[0] || "?").toUpperCase())}</span>`;
      const nameHtml = m && !m.mini && m.id !== c.id
        ? `<a class="tl-rel-name" href="character.html?id=${encodeURIComponent(m.id)}">${escHtml(shown)}</a>`
        : `<span class="tl-rel-name">${escHtml(shown)}</span>`;
      return `<div class="tl-rel">
        ${av}
        <div class="tl-rel-main">
          <div>${nameHtml}${r.type ? ` <span class="tl-rel-type">${escHtml(r.type)}</span>` : ""}</div>
          ${r.description ? `<div class="tl-rel-desc">${escHtml(r.description)}</div>` : ""}
        </div>
      </div>`;
    }).join("");
    return `<div class="tl-rels"><p class="tl-sec-title">Relationships <span>${rels.length}</span></p><div class="tl-rels-scroll">${items}</div></div>`;
  }

  // ── mini family tree ────────────────────────────────────────────────────
  // Builds the SVG for one point. Returns null when there is nobody to draw besides the character.
  function buildTree(c, chars, d, uid) {
    const raw = d.treeMap || {};
    let map = {};
    Object.keys(raw).forEach(k => {
      if (!isKnown(chars, d, c, k)) return;
      const v = raw[k] || {};
      map[k] = {};
      ROLES.forEach(r => { map[k][r] = (Array.isArray(v[r]) ? v[r] : []).filter(x => isKnown(chars, d, c, x)); });
    });
    if (!map[c.id]) map[c.id] = blankNode();
    const reach = treeReach(map, c.id, new Set());
    if (reach.size < 2) return null;
    const m2 = {};
    reach.forEach(k => { m2[k] = {}; ROLES.forEach(r => { m2[k][r] = map[k][r].filter(x => reach.has(x)); }); });
    map = m2;

    const R = T.NODE_R, LINE = 15;
    const L = layoutFamilyTree(map, c.id);
    const { pos, gen, unitOf } = L;
    const get = n => map[n] || blankNode();
    let defs = `<defs><filter id="${uid}-ds"><feColorMatrix type="saturate" values="0"/></filter>`;
    let conns = "", nodes = "", n = 0, arcs = false;

    const heart = (x, y) => `<text x="${x}" y="${y}" text-anchor="middle" font-size="13" font-family="serif" fill="var(--ink-light)">♥</text>`;
    const done = new Set();
    pos.forEach((q, id) => get(id).partners.forEach(other => {
      const o = pos.get(other);
      if (!o || q.y !== o.y) return;
      const k = [id, other].sort().join("|||");
      if (done.has(k)) return;
      done.add(k);
      const [l, r] = q.x <= o.x ? [q, o] : [o, q];
      const ua = unitOf.get(id), ub = unitOf.get(other);
      if (ua && ub && ua.u === ub.u && Math.abs(ua.i - ub.i) === 1) {
        conns += `<line x1="${l.x + R}" y1="${l.y}" x2="${r.x - R}" y2="${r.y}" class="tl-conn tl-conn-partner"/>` + heart((l.x + r.x) / 2, l.y - 7);
      } else {
        arcs = true;
        const top = l.y - R;
        conns += `<path d="M${l.x} ${top} C${l.x} ${top - 44},${r.x} ${top - 44},${r.x} ${top}" class="tl-conn tl-conn-partner"/>` + heart((l.x + r.x) / 2, top - 30);
      }
    }));

    const groups = new Map();
    pos.forEach((_, child) => {
      const ps = get(child).parents.filter(p => pos.has(p) && gen.get(p) === gen.get(child) - 1);
      if (!ps.length) return;
      ps.sort((a, b) => pos.get(a).x - pos.get(b).x);
      const key = ps.join("|||");
      if (!groups.has(key)) groups.set(key, { parents: ps, children: [] });
      groups.get(key).children.push(child);
    });
    const stagger = new Map();
    groups.forEach(gr => {
      const pPos = gr.parents.map(id => pos.get(id));
      const py = pPos[0].y, cy = pos.get(gr.children[0]).y;
      const idx = stagger.get(py) || 0;
      stagger.set(py, idx + 1);
      const busY = cy - R - 22 - (idx % 3) * 8;
      const ua = gr.parents.length === 2 ? unitOf.get(gr.parents[0]) : null;
      const ub = gr.parents.length === 2 ? unitOf.get(gr.parents[1]) : null;
      const couple = ua && ub && ua.u === ub.u && Math.abs(ua.i - ub.i) === 1 && get(gr.parents[0]).partners.includes(gr.parents[1]);
      const xs = gr.children.map(ch => pos.get(ch).x);
      if (couple) {
        const mx = (pPos[0].x + pPos[1].x) / 2;
        conns += `<line x1="${mx}" y1="${py}" x2="${mx}" y2="${busY}" class="tl-conn"/>`;
        xs.push(mx);
      } else {
        pPos.forEach(pp => { conns += `<line x1="${pp.x}" y1="${py + R}" x2="${pp.x}" y2="${busY}" class="tl-conn"/>`; xs.push(pp.x); });
      }
      const a = Math.min(...xs), b = Math.max(...xs);
      if (b > a) conns += `<line x1="${a}" y1="${busY}" x2="${b}" y2="${busY}" class="tl-conn"/>`;
      gr.children.forEach(ch => { const cp = pos.get(ch); conns += `<line x1="${cp.x}" y1="${busY}" x2="${cp.x}" y2="${cp.y - R}" class="tl-conn"/>`; });
    });

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    pos.forEach((q, id) => {
      const focal = id === c.id;
      const person = chars.find(x => x.id === id);
      const name = focal ? (d.name || c.name || "Unnamed") : labelOf(chars, d, id);
      const dead = !!(d.dead && d.dead[id]);
      const img = focal ? (d.image || c.titleImage || c.refImage || "") : (person ? (person.titleImage || person.refImage || "") : "");
      const r = focal ? R + 4 : R, cid = `${uid}-c${++n}`;
      minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
      defs += `<clipPath id="${cid}"><circle cx="${q.x}" cy="${q.y}" r="${r}"/></clipPath>`;
      const imgEl = img
        ? `<image href="${escHtml(img)}" x="${q.x - r}" y="${q.y - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${cid})" preserveAspectRatio="xMidYMid slice"${dead ? ` filter="url(#${uid}-ds)" opacity="0.6"` : ""}/>`
        : `<text x="${q.x}" y="${q.y}" text-anchor="middle" dominant-baseline="central" font-family="Cormorant Garamond,serif" font-size="${Math.round(r * 0.85)}" fill="var(--ink-light)"${dead ? ` opacity="0.6"` : ""}>${escHtml((name[0] || "?").toUpperCase())}</text>`;
      const ring = focal ? `stroke="var(--ink)" stroke-width="2.5"` : `stroke="var(--border)" stroke-width="1.5"`;
      const lines = wrapTreeLabel(dead ? `† ${name}` : name, T.LABEL_MAX);
      const tspans = lines.map((ln, i) => `<tspan x="${q.x}" dy="${i === 0 ? 0 : LINE}">${escHtml(ln)}</tspan>`).join("");
      const href = person && !person.mini && !focal ? `character.html?id=${encodeURIComponent(id)}` : "";
      nodes += `<g class="tl-node"${href ? ` data-href="${escHtml(href)}" style="cursor:pointer"` : ""}>
        <title>${escHtml(name + (dead ? " (deceased)" : ""))}</title>
        <circle cx="${q.x}" cy="${q.y}" r="${r}" fill="${dead ? "var(--surface)" : "var(--card)"}" ${ring}/>${imgEl}
        <text x="${q.x}" y="${q.y + r + 16}" text-anchor="middle" font-family="DM Sans,sans-serif" font-size="12" font-weight="${focal ? 600 : 400}"
          fill="${focal ? "var(--ink)" : dead ? "var(--ink-light)" : "var(--ink-mid)"}" stroke="var(--surface)" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${tspans}</text></g>`;
    });
    defs += `</defs>`;
    const topPad = arcs ? 90 : 40, botPad = 16 + LINE * 2 + 28;
    const b = { x: minX - R - 54, y: minY - R - 4 - topPad, w: (maxX - minX) + 2 * (R + 54), h: (maxY - minY) + 2 * (R + 4) + topPad + botPad };
    return { inner: defs + conns + nodes, bounds: b };
  }

  function treeHtml(c, chars, d, uid) {
    const t = buildTree(c, chars, d, uid);
    if (!t) return "";
    const b = t.bounds;
    return `<div class="tl-treebox">
      <p class="tl-sec-title">Family tree</p>
      <div class="tl-tree-wrap">
        <svg class="tl-tree-svg" xmlns="http://www.w3.org/2000/svg" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" data-bounds="${b.x} ${b.y} ${b.w} ${b.h}">${t.inner}</svg>
        <div class="tl-zoom">
          <button type="button" data-tl-zoom="in" title="Zoom in" aria-label="Zoom in">+</button>
          <button type="button" data-tl-zoom="out" title="Zoom out" aria-label="Zoom out">−</button>
          <button type="button" data-tl-zoom="fit" title="Fit to view" aria-label="Fit to view">⤢</button>
        </div>
      </div>
    </div>`;
  }

  // Pan / zoom for the small trees (drag to pan, Ctrl + scroll or the buttons to zoom).
  function wireTrees(root) {
    root.querySelectorAll(".tl-tree-svg").forEach(svg => {
      if (svg.dataset.wired) return;
      svg.dataset.wired = "1";
      const bb = svg.dataset.bounds.split(" ").map(Number);
      const home = { x: bb[0], y: bb[1], w: bb[2], h: bb[3] };
      let v = { ...home };
      const apply = () => svg.setAttribute("viewBox", `${v.x} ${v.y} ${v.w} ${v.h}`);
      const scale = () => { const r = svg.getBoundingClientRect(); return Math.max(v.w / (r.width || 1), v.h / (r.height || 1)); };
      const zoom = (f, cx, cy) => {
        const nw = Math.min(home.w * 4, Math.max(home.w * 0.12, v.w * f)), k = nw / v.w, nh = v.h * k;
        const px = cx == null ? v.x + v.w / 2 : cx, py = cy == null ? v.y + v.h / 2 : cy;
        v = { x: px - (px - v.x) * k, y: py - (py - v.y) * k, w: nw, h: nh };
        apply();
      };
      svg._tlZoom = act => { if (act === "in") zoom(1 / 1.3); else if (act === "out") zoom(1.3); else { v = { ...home }; apply(); } };
      let drag = null, moved = false;
      svg.addEventListener("pointerdown", e => { drag = { x: e.clientX, y: e.clientY }; moved = false; });
      svg.addEventListener("pointermove", e => {
        if (!drag) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        if (!moved) { moved = true; try { svg.setPointerCapture(e.pointerId); } catch (_) {} svg.classList.add("panning"); }
        const s = scale();
        v.x -= dx * s; v.y -= dy * s;
        drag = { x: e.clientX, y: e.clientY };
        apply();
      });
      const end = () => { drag = null; svg.classList.remove("panning"); setTimeout(() => { moved = false; }, 0); };
      svg.addEventListener("pointerup", end);
      svg.addEventListener("pointercancel", end);
      svg.addEventListener("wheel", e => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const r = svg.getBoundingClientRect(), s = scale();
        const cx = v.x + v.w / 2 + (e.clientX - (r.left + r.width / 2)) * s;
        const cy = v.y + v.h / 2 + (e.clientY - (r.top + r.height / 2)) * s;
        zoom(Math.exp(e.deltaY * 0.0015), cx, cy);
      }, { passive: false });
      svg.addEventListener("click", e => {
        if (moved) return;
        const g = e.target.closest("[data-href]");
        if (g) window.location.href = g.getAttribute("data-href");
      });
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  // TIMELINE TAB
  // ══════════════════════════════════════════════════════════════════════
  function bodyHtml(c, chars, id) {
    const d = dataFor(c, chars, id);
    if (!d) return "";
    const uid = "tlt" + id.replace(/[^a-z0-9]/gi, "");
    const info = infoHtml(c, d, id), img = imageHtml(d);
    const rels = relsHtml(c, chars, d), tree = treeHtml(c, chars, d, uid);
    const top = (info || img)
      ? `<div class="tl-top${info && img ? "" : " tl-single"}">${info}${img}</div>` : "";
    const bottom = (rels || tree)
      ? `<div class="tl-bottom${rels && tree ? "" : " tl-single"}">${rels}${tree}</div>` : "";
    const empty = (!top && !bottom) ? `<p class="tl-empty-body">Nothing filled in for this point yet.</p>` : "";
    return `<div class="tl-body">${top}${bottom}${empty}</div>`;
  }

  function cardHtml(c, chars, p) {
    const isNow = !p, id = isNow ? NOW : p.id, open = openId === id;
    const side = isNow ? "now" : (keyOf(p) < 0 ? "past" : "future");
    const title = isNow ? "Now" : titleOf(p);
    const sub = isNow ? nowYear(c) : subOf(c, p);
    const actions = open ? `<div class="tl-card-actions">
        ${isNow && nowIsCustom(c) ? `<span class="tl-badge" title="Edited separately from the profile">edited</span>` : ""}
        <button type="button" class="tl-btn" data-tl-edit="${escHtml(id)}">Edit</button>
        ${isNow ? "" : `<button type="button" class="tl-btn tl-btn--danger" data-tl-del="${escHtml(id)}" title="Delete this point" aria-label="Delete this point">✕</button>`}
      </div>` : "";
    return `<li class="tl-card tl-card--${side}${open ? " is-open" : ""}">
      <div class="tl-card-head" data-tl-toggle="${escHtml(id)}" role="button" tabindex="0" aria-expanded="${open}">
        <span class="tl-chev" aria-hidden="true">▸</span>
        <span class="tl-card-titles">
          <span class="tl-card-title">${escHtml(title)}</span>
          ${sub ? `<span class="tl-card-sub">${escHtml(sub)}</span>` : ""}
        </span>
        ${actions}
      </div>
      ${open ? bodyHtml(c, chars, id) : ""}
    </li>`;
  }

  function renderPanel(c) {
    const panel = $("#panel-timeline");
    if (!panel) return;
    const chars = loadChars();
    const pts = sortedPoints(c);
    if (openId && openId !== NOW && !pts.some(p => p.id === openId)) openId = null;
    const past = pts.filter(p => keyOf(p) < 0), future = pts.filter(p => keyOf(p) > 0);
    panel.innerHTML = `
      <div class="tl-panel">
        <p class="tl-panel-hint">Click a point to unfold it. Everything here is separate from the main profile —
          editing a point never changes the profile, and “Now” starts as a copy of it.</p>
        <ol class="tl-list">
          ${past.map(p => cardHtml(c, chars, p)).join("")}
          ${cardHtml(c, chars, null)}
          ${future.map(p => cardHtml(c, chars, p)).join("")}
        </ol>
        ${pts.length ? "" : `<p class="tl-empty">No timeline points yet. Use <b>＋ Add</b> at the top right to add one.</p>`}
      </div>`;
    wireTrees(panel);
    if (!panel.dataset.wired) {
      panel.dataset.wired = "1";
      panel.addEventListener("click", onPanelClick);
      panel.addEventListener("keydown", e => {
        if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-tl-toggle]")) { e.preventDefault(); toggle(e.target.getAttribute("data-tl-toggle")); }
      });
    }
  }

  function toggle(id) {
    openId = openId === id ? null : id;
    const c = loadChar();
    if (c) renderPanel(c);
  }

  function onPanelClick(e) {
    const t = e.target.closest("[data-tl-edit],[data-tl-del],[data-tl-note],[data-tl-zoom],[data-tl-toggle]");
    if (!t) return;
    if (t.hasAttribute("data-tl-edit")) return openEditor(t.getAttribute("data-tl-edit"));
    if (t.hasAttribute("data-tl-del")) return deletePoint(t.getAttribute("data-tl-del"));
    if (t.hasAttribute("data-tl-zoom")) {
      const svg = t.closest(".tl-tree-wrap")?.querySelector("svg");
      if (svg && svg._tlZoom) svg._tlZoom(t.getAttribute("data-tl-zoom"));
      return;
    }
    if (t.hasAttribute("data-tl-note")) {
      const id = t.getAttribute("data-tl-note");
      if (openNotes.has(id)) openNotes.delete(id); else openNotes.add(id);
      const c = loadChar();
      if (c) renderPanel(c);
      return;
    }
    toggle(t.getAttribute("data-tl-toggle"));
  }

  // ══════════════════════════════════════════════════════════════════════
  // EDITOR  (one modal for every point and for "Now")
  // ══════════════════════════════════════════════════════════════════════
  let ed = null;   // { id (null = new), isNow, c, chars, idx, d, sel }

  function ensureModal() {
    if ($("#tl-editor-overlay")) return;
    const wrap = document.createElement("div");
    wrap.id = "tl-editor-overlay";
    wrap.className = "editor-overlay";
    wrap.innerHTML = `
    <div class="editor-modal" style="max-width:780px">
      <div class="editor-modal-header">
        <h2 id="tl-editor-title" class="editor-modal-title">New timeline point</h2>
        <button type="button" id="tl-editor-close" class="editor-close" aria-label="Close">✕</button>
      </div>
      <form id="tl-editor-form" class="editor-form">

        <fieldset class="editor-fieldset" id="tle-when-set">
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
              <span class="editor-field-hint">Shown on the timeline instead of “3 years earlier”.</span></label>
          </div>
          <div class="editor-row" id="tle-start-row">
            <label>Start from
              <select id="tle-start"></select>
              <span class="editor-field-hint">Copies that moment's info into this new point. It stays a copy — nothing is linked.</span></label>
          </div>
        </fieldset>

        <fieldset class="editor-fieldset" id="tle-year-set" style="display:none">
          <legend>Now</legend>
          <label class="editor-label-full">Year (optional)
            <input type="text" id="tle-year" placeholder="e.g. 1204" />
            <span class="editor-field-hint">Any text works. If it is a plain number, points measured in whole years show their own year too.</span>
          </label>
          <p class="editor-field-hint" id="tle-now-note" style="margin-top:.6rem"></p>
        </fieldset>

        <fieldset class="editor-fieldset">
          <legend>Info at this point</legend>
          <div class="editor-row">
            <label>Name <input type="text" id="tle-name" /></label>
            <label>Pronouns <input type="text" id="tle-pronouns" /></label>
            <label>Age <input type="text" id="tle-age" /></label>
          </div>
          <div class="editor-row">
            <label>Picture URL <input type="url" id="tle-image" placeholder="https://…" /></label>
          </div>
          <label class="editor-label-full">Note
            <textarea id="tle-note" rows="5" placeholder="What happens here? Any length — long notes are collapsible."></textarea>
          </label>
        </fieldset>

        <fieldset class="editor-fieldset">
          <legend>Relationships</legend>
          <table class="gallery-editor-table tl-rel-table">
            <thead><tr><th>Name</th><th>Relationship type</th><th>Description</th><th></th></tr></thead>
            <tbody id="tle-rel-rows"></tbody>
          </table>
          <button type="button" id="tle-rel-add" class="add-gallery-btn">+ Add Relationship</button>
        </fieldset>

        <fieldset class="editor-fieldset">
          <legend>Family tree</legend>
          <p class="editor-field-hint" style="margin-bottom:.6rem">Pick anyone on the tree and set their parents, partners and children. Names that aren't characters on the site are kept only inside this point.
            “Deceased” only applies to this point in time.</p>
          <div id="tle-fam"></div>
        </fieldset>

        <div class="editor-actions">
          <div class="editor-delete-zone">
            <button type="button" id="tle-delete" class="editor-btn-delete" style="display:none">Delete Point</button>
            <button type="button" id="tle-reset" class="editor-btn-delete" style="display:none">Reset to profile</button>
          </div>
          <button type="button" class="editor-btn-cancel" id="tle-cancel">Cancel</button>
          <button type="submit" class="editor-btn-save">Save</button>
        </div>
      </form>
    </div>`;
    document.body.appendChild(wrap);

    $("#tl-editor-close").addEventListener("click", closeEditor);
    $("#tle-cancel").addEventListener("click", closeEditor);
    $("#tl-editor-form").addEventListener("submit", savePoint);
    $("#tle-delete").addEventListener("click", () => { if (ed && ed.id) deletePoint(ed.id, true); });
    $("#tle-reset").addEventListener("click", resetNow);
    $("#tle-rel-add").addEventListener("click", () => addRelRow());
    $("#tle-start").addEventListener("change", onStartChange);

    const fam = $("#tle-fam");
    fam.addEventListener("change", e => {
      if (e.target.id === "tle-fam-sel") { ed.sel = e.target.value; renderFam(); }
      else if (e.target.id === "tle-fam-dead") { if (e.target.checked) ed.d.dead[ed.sel] = true; else delete ed.d.dead[ed.sel]; }
    });
    fam.addEventListener("click", e => {
      const rm = e.target.closest("[data-tl-rm]");
      if (rm) return removeLink(rm.getAttribute("data-tl-rm"), rm.getAttribute("data-id"));
      const add = e.target.closest("[data-tl-add-role]");
      if (add) addLink(add.getAttribute("data-tl-add-role"));
    });
    fam.addEventListener("keydown", e => {
      if (e.key !== "Enter" || !e.target.matches("[data-tl-input]")) return;
      e.preventDefault();
      addLink(e.target.getAttribute("data-tl-input"));
    });
  }

  const val = id => ($("#" + id)?.value || "").trim();

  // ── family tree section ────────────────────────────────────────────────
  function famMap() {
    const d = ed.d;
    if (!d.treeMap) d.treeMap = {};
    if (!d.treeMap[ed.c.id]) d.treeMap[ed.c.id] = blankNode();
    return d.treeMap;
  }
  const edLabel = id => id === ed.c.id ? (val("tle-name") || ed.d.name || ed.c.name || "This character") : labelOf(ed.chars, ed.d, id);

  function renderFam() {
    const host = $("#tle-fam");
    if (!host) return;
    const map = famMap();
    if (!map[ed.sel]) ed.sel = ed.c.id;
    ensureDatalist("tl-people-list", peopleOptionsHtml(ed.chars, ed.sel));
    const ids = Object.keys(map).filter(id => isKnown(ed.chars, ed.d, ed.c, id));
    ids.sort((a, b) => (a === ed.c.id ? -1 : b === ed.c.id ? 1 : edLabel(a).localeCompare(edLabel(b))));
    const options = ids.map(id => `<option value="${escHtml(id)}"${id === ed.sel ? " selected" : ""}>${escHtml(edLabel(id))}${id === ed.c.id ? " (this character)" : ""}</option>`).join("");
    const node = map[ed.sel];
    const section = (role, title, cls) => {
      const pills = node[role].filter(id => isKnown(ed.chars, ed.d, ed.c, id)).map(id => `
        <span class="tree-pill">${escHtml(edLabel(id))}
          <button type="button" class="tree-pill-rm" data-tl-rm="${role}" data-id="${escHtml(id)}" title="Remove">✕</button></span>`).join("");
      return `<div class="tree-sb-section tl-tree-section">
        <p class="tree-sb-role ${cls}">${title}</p>
        <div class="tree-pills">${pills || '<span class="tree-pill-empty">None</span>'}</div>
        <div class="tree-add-row">
          <input type="text" class="tree-add-input" data-tl-input="${role}" list="tl-people-list" placeholder="Add name…" autocomplete="off" />
          <button type="button" class="tree-add-btn" data-tl-add-role="${role}" title="Add">+</button>
        </div>
      </div>`;
    };
    host.innerHTML = `
      <div class="tl-fam-top">
        <label class="tl-fam-pick">Editing the family of
          <select id="tle-fam-sel">${options}</select></label>
        <label class="tree-sb-check"><input type="checkbox" id="tle-fam-dead" ${ed.d.dead[ed.sel] ? "checked" : ""}/> <span>Deceased at this point</span></label>
      </div>
      <div class="tl-tree-grid">
        ${section("parents", "Parents", "tree-sb-role--parent")}
        ${section("partners", "Partners", "tree-sb-role--partner")}
        ${section("children", "Children", "tree-sb-role--child")}
      </div>
      <p class="tl-msg" id="tle-fam-msg" aria-live="polite"></p>`;
  }

  const famMsg = t => { const m = $("#tle-fam-msg"); if (m) m.textContent = t || ""; };

  function addLink(role) {
    const input = $(`[data-tl-input="${role}"]`, $("#tle-fam"));
    const text = (input?.value || "").trim();
    if (!text) return;
    const map = famMap();
    const found = findPeople(ed.chars, text, ed.idx);
    let id;
    if (found.length > 1) return famMsg(`More than one character is called “${text}” — pick one from the suggestions (the entries with the fandom in brackets).`);
    if (found.length === 1) id = found[0].id;
    else {
      const k = normName(text);
      id = Object.keys(ed.d.people).find(x => normName(ed.d.people[x]) === k);
      if (!id) { id = "L" + generateId(); ed.d.people[id] = text; }
    }
    if (id === ed.sel) return famMsg("A person can’t be their own relative.");
    const node = map[ed.sel];
    if (node[role].includes(id)) return famMsg(`${text} is already listed here.`);
    node[role].push(id);
    const other = map[id] || (map[id] = blankNode());
    if (!other[BACK[role]].includes(ed.sel)) other[BACK[role]].push(ed.sel);
    renderFam();
    $(`[data-tl-input="${role}"]`, $("#tle-fam"))?.focus();
  }

  function removeLink(role, id) {
    const map = famMap();
    map[ed.sel][role] = map[ed.sel][role].filter(x => x !== id);
    if (map[id]) map[id][BACK[role]] = map[id][BACK[role]].filter(x => x !== ed.sel);
    // anybody no longer connected to this character falls off the tree
    const reach = treeReach(map, ed.c.id, new Set());
    Object.keys(map).forEach(k => { if (!reach.has(k)) delete map[k]; });
    Object.values(map).forEach(nd => ROLES.forEach(r => { nd[r] = nd[r].filter(x => reach.has(x)); }));
    if (!map[ed.sel]) ed.sel = ed.c.id;
    renderFam();
  }

  // ── relationships section ──────────────────────────────────────────────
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
    tr.dataset.canon = rel.canon || "";
    tr.dataset.link = rel.link || "";
    tr.innerHTML = `
      <td><input type="text" class="tl-r-name" list="tl-rel-list" placeholder="Name" autocomplete="off" value="${escHtml(label)}" /></td>
      <td><input type="text" class="tl-r-type" placeholder="e.g. best friend, rival" value="${escHtml(rel.type || "")}" /></td>
      <td><textarea class="tl-r-desc" rows="2" placeholder="Short description…">${escHtml(rel.description || "")}</textarea></td>
      <td><button type="button" class="rm-rel-row" title="Remove">✕</button></td>`;
    tr.querySelector(".rm-rel-row").addEventListener("click", () => tr.remove());
    tbody.appendChild(tr);
  }

  // ── open / fill / collect ──────────────────────────────────────────────
  function fillForm() {
    const d = ed.d;
    $("#tle-name").value = d.name;
    $("#tle-pronouns").value = d.pronouns;
    $("#tle-age").value = d.age;
    $("#tle-image").value = d.image;
    $("#tle-note").value = d.note;
    $("#tle-rel-rows").innerHTML = "";
    d.relationships.forEach(r => addRelRow(r));
    ed.sel = ed.c.id;
    renderFam();
  }

  function onStartChange() {
    if (!ed || ed.id) return;
    const v = $("#tle-start").value;
    ed.d = v ? clone(dataFor(ed.c, ed.chars, v)) : dataOf(ed.c, {});
    fillForm();
  }

  function openEditor(pointId) {
    const c = loadChar();
    if (!c) return;
    ensureModal();
    const chars = loadChars();
    const isNow = pointId === NOW;
    const p = pointId && !isNow ? pointsOf(c).find(x => x.id === pointId) : null;
    ed = {
      id: p ? p.id : (isNow ? NOW : null), isNow, c, chars, idx: buildPeopleIndex(chars), sel: c.id,
      d: isNow ? nowData(c, chars) : p ? dataOf(c, p) : dataOf(c, {}),
    };
    ensureDatalist("tl-rel-list", peopleOptionsHtml(chars, c.id));

    $("#tl-editor-title").textContent = isNow ? "Edit Now" : p ? "Edit timeline point" : "New timeline point";
    $("#tle-when-set").style.display = isNow ? "none" : "";
    $("#tle-year-set").style.display = isNow ? "" : "none";
    $("#tle-start-row").style.display = p ? "none" : "";
    $("#tle-delete").style.display = p ? "" : "none";
    $("#tle-reset").style.display = isNow && nowIsCustom(c) ? "" : "none";

    if (isNow) {
      $("#tle-year").value = nowYear(c);
      $("#tle-now-note").textContent = nowIsCustom(c)
        ? "This is Now's own copy. It no longer follows the profile — “Reset to profile” copies the profile over it again."
        : "Now currently mirrors the profile. As soon as you save, it becomes its own copy and stops following the profile (and the profile is never changed).";
    } else if (p) {
      $("#tle-n").value = fmtN(p.n);
      $("#tle-unit").value = p.unit;
      $("#tle-dir").value = p.dir;
      $("#tle-label").value = p.label || "";
    } else {
      $("#tle-n").value = "";
      $("#tle-unit").value = "years";
      $("#tle-dir").value = "past";
      $("#tle-label").value = "";
      const opts = [`<option value="">Blank</option>`, `<option value="${NOW}">Copy of Now</option>`]
        .concat(sortedPoints(c).map(q => `<option value="${escHtml(q.id)}">Copy of “${escHtml(titleOf(q))}”</option>`));
      $("#tle-start").innerHTML = opts.join("");
      $("#tle-start").value = "";
    }
    fillForm();
    $("#tl-editor-overlay").classList.add("open");
    document.body.style.overflow = "hidden";
    (isNow ? $("#tle-year") : $("#tle-n")).focus();
  }

  function closeEditor() {
    $("#tl-editor-overlay")?.classList.remove("open");
    document.body.style.overflow = "";
    ed = null;
  }

  // Reads the plain fields + relationship rows into ed.d. Returns false (after telling the user) on a problem.
  function collect() {
    const d = ed.d;
    d.name = val("tle-name"); d.pronouns = val("tle-pronouns"); d.age = val("tle-age");
    d.note = ($("#tle-note").value || "").trim();
    d.image = val("tle-image");
    if (d.image && !cleanUrl(d.image)) { alert("That picture URL isn’t allowed."); return false; }

    const rows = Array.from(document.querySelectorAll("#tle-rel-rows .tl-rel-row")).map(tr => ({
      tr,
      name: (tr.querySelector(".tl-r-name")?.value || "").trim(),
      type: (tr.querySelector(".tl-r-type")?.value || "").trim(),
      description: (tr.querySelector(".tl-r-desc")?.value || "").trim(),
    })).filter(r => r.name || r.type || r.description);
    if (rows.some(r => !r.name)) { alert("Every relationship needs a name — fill in the Name column (or remove the row)."); return false; }
    const ambiguous = [];
    rows.forEach(r => {
      const prev = r.tr.dataset.charId ? ed.chars.find(c => c.id === r.tr.dataset.charId) : null;
      if (prev && r.name === r.tr.dataset.origLabel) { r.person = prev; return; }
      const found = findPeople(ed.chars, r.name, ed.idx);
      if (found.length === 1) r.person = found[0];
      else if (found.length > 1) ambiguous.push(r.name);
    });
    if (ambiguous.length) {
      alert(`More than one character is called: ${[...new Set(ambiguous)].join(", ")}.\nPick one from the suggestions (the entries with the fandom in brackets).`);
      return false;
    }
    if (rows.some(r => r.person && r.person.id === ed.c.id)) { alert("A character can’t have a relationship with themselves."); return false; }
    d.relationships = rows.map(r => ({
      charId: r.person ? r.person.id : null,
      name: r.person ? r.person.name : r.name,       // a name that matches nobody stays plain text
      type: r.type,
      canon: r.tr.dataset.canon || "",
      link: r.tr.dataset.link || "",
      description: r.description,
    }));
    return true;
  }

  // Tidy the working data before saving: drop orphans, store null when there is no tree.
  function finalize(d, focal) {
    let map = d.treeMap;
    if (map) {
      if (!map[focal]) map[focal] = blankNode();
      const reach = treeReach(map, focal, new Set());
      Object.keys(map).forEach(k => { if (!reach.has(k)) delete map[k]; });
      Object.values(map).forEach(nd => ROLES.forEach(r => { nd[r] = nd[r].filter(x => reach.has(x)); }));
      if (reach.size < 2) map = null;
    }
    d.treeMap = map;
    const keep = k => k === focal || (map && map[k]);
    Object.keys(d.dead).forEach(k => { if (!d.dead[k] || !keep(k)) delete d.dead[k]; });
    Object.keys(d.people).forEach(k => { if (!map || !map[k]) delete d.people[k]; });
    return d;
  }

  async function savePoint(e) {
    e.preventDefault();
    if (!ed) return;
    let n = 0;
    if (!ed.isNow) {
      n = Number(val("tle-n"));
      if (!(n > 0)) { alert("Enter how far from now this point is — a number above 0 (for example 3 years, 6 months or 10 days)."); $("#tle-n").focus(); return; }
    }
    // The Now year is saved on its own, before the rest of the form is checked, so a
    // complaint about some other field can never swallow it.
    let yearSaved = false;
    if (ed.isNow) {
      const chars0 = loadChars();
      const c0 = chars0.find(x => x.id === ed.c.id);
      if (c0) {
        const y0 = val("tle-year");
        const prev = c0.timelineNow || {};
        if ((prev.year || "") !== y0) {
          c0.timelineNow = prev.data ? { year: y0, data: prev.data } : (y0 ? { year: y0 } : undefined);
          if (!c0.timelineNow) delete c0.timelineNow;
          c0.updatedAt = new Date().toISOString();
          yearSaved = true;
          saveCharacters(chars0);
          try { renderPanel(c0); } catch (_) {}
        }
      }
    }
    if (!collect()) {
      if (yearSaved) toast("The year was saved, but the rest of Now wasn’t — fix the field above and save again.", { type: "warn" });
      return;
    }

    const chars = loadChars();
    const c = chars.find(x => x.id === ed.c.id);
    if (!c) { alert("Couldn’t find this character in storage. Try reloading the page."); return; }
    const d = finalize(ed.d, c.id);
    const now = new Date().toISOString();
    let focus = NOW;
    c.updatedAt = now;

    if (ed.isNow) {
      const y = val("tle-year");
      // Only turn Now into its own copy if something besides the year was actually changed;
      // otherwise it keeps mirroring the profile.
      const canon = v => JSON.stringify(v, (k, x) => x && typeof x === "object" && !Array.isArray(x)
        ? Object.keys(x).sort().reduce((o, key) => (o[key] = x[key], o), {}) : x);
      const same = !nowIsCustom(c) && canon(finalize(dataOf(c, profileData(c, chars)), c.id)) === canon(d);
      c.timelineNow = same ? (y ? { year: y } : undefined) : { year: y, data: d };
      if (!c.timelineNow) delete c.timelineNow;
    } else {
      const list = Array.isArray(c.timeline) ? c.timeline : [];
      const existing = ed.id ? list.find(p => p.id === ed.id) : null;
      const point = {
        id: existing ? existing.id : generateId(),
        dir: val("tle-dir") === "future" ? "future" : "past",
        n,
        unit: ["days", "months", "years"].includes(val("tle-unit")) ? val("tle-unit") : "years",
        label: val("tle-label"),
        ...d,
        tree: null,                                   // older versions kept only direct family here; treeMap replaces it
        createdAt: existing ? (existing.createdAt || now) : now,
        updatedAt: now,
      };
      c.timeline = existing ? list.map(p => (p.id === existing.id ? point : p)) : [...list, point];
      focus = point.id;
    }
    // only the timeline fields changed — the profile itself is untouched
    const saving = saveCharacters(chars);
    closeEditor();
    openId = focus;
    renderPanel(c);
    const ok = await saving;
    if (!ok) alert("The timeline couldn’t be synced to GitHub. It is saved on this device — check the sync icon and try again.");
  }

  async function resetNow() {
    if (!ed || !ed.isNow) return;
    if (!confirm("Reset “Now” to the current profile? Your edits to Now are replaced by a fresh mirror of the profile.")) return;
    const chars = loadChars();
    const c = chars.find(x => x.id === ed.c.id);
    if (!c) return;
    const y = val("tle-year") || nowYear(c);
    c.timelineNow = y ? { year: y } : undefined;
    if (!c.timelineNow) delete c.timelineNow;
    c.updatedAt = new Date().toISOString();
    const saving = saveCharacters(chars);
    closeEditor();
    openId = NOW;
    renderPanel(c);
    await saving;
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
    if (openId === id) openId = null;
    const saving = saveCharacters(chars);
    if (fromEditor) closeEditor();
    renderPanel(c);
    const ok = await saving;
    if (!ok) alert("The point was removed on this device, but syncing to GitHub failed — it may reappear after a refresh.");
  }

  // ── entry points used by script.js ─────────────────────────────────────
  function render(character) { renderPanel(character); }

  window.TL = { render, openEditor, _resolveData: dataFor };
})();

// ══════════════════════════════════════════════════════════════════════
// RELATIONSHIP WEB
// A force-directed graph of every relationship on the site.
// Relies on script.js (getCharacters, loadFromGist, isConnected, setStatus, escHtml,
// searchMatch, wrapTreeLabel, openMiniProfile).
// ══════════════════════════════════════════════════════════════════════

(function () {
  const root = document.getElementById("web-root");
  if (!root) return;

  const NS = "http://www.w3.org/2000/svg";

  // Relationship types are free text, so the colour is guessed from keywords.
  const CATS = [
    { key: "family",  label: "Family",            color: "#6fa07c", re: /\b(famil|parent|mother|father|mom\b|dad\b|mum\b|sibling|brother|sister|child|son\b|daughter|cousin|aunt|uncle|niece|nephew|grand|twin|guardian|adopt|step)/ },
    { key: "romance", label: "Romantic",          color: "#cf7b9d", re: /\b(love|lover|spouse|husband|wife|boyfriend|girlfriend|fianc|crush|romanc|dating|married|marri|ex\b|soulmate|couple|flirt|sweetheart|significant|(life|romantic) partner)/ },
    { key: "rival",   label: "Rivals & enemies",  color: "#d08a55", re: /\b(rival|enem|nemes|foe|antagon|hate|villain|opponent|archenem|betray)/ },
    { key: "friend",  label: "Friends & allies",  color: "#6c97cf", re: /\b(friend|bestie|buddy|pal\b|ally|allies|companion|colleague|teammate|mentor|student|crew|bff|sidekick|roommate|neighbo|co-?worker|boss|employ|partner)/ },
    { key: "other",   label: "Other",             color: "#9a948b", re: null },
  ];
  function catOf(text) {
    const t = String(text || "").toLowerCase();
    return CATS.find(c => c.re && c.re.test(t)) || CATS[CATS.length - 1];
  }

  const fandomColor = f => {
    let h = 0;
    for (let i = 0; i < f.length; i++) h = (h * 31 + f.charCodeAt(i)) >>> 0;
    return `hsl(${h % 360}, 42%, 56%)`;
  };
  const fandomOf = c => (c.fandom || "").trim() || "Uncategorized";
  const svgEl = (tag, attrs) => {
    const e = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(k => e.setAttribute(k, attrs[k]));
    return e;
  };

  // ── state ────────────────────────────────────────────────────────────
  const state = {
    fandom: "", hideIsolated: true, showMinis: true,
    cats: new Set(CATS.map(c => c.key)),
    q: "", selected: null, hover: null,
    catCounts: {}, isolated: 0, totalPairs: 0, totalChars: 0,
  };
  let nodes = [], edges = [];
  const byId = new Map();
  const posCache = new Map();
  let view = null, bounds = null, touched = false, fitW = 1000;
  let svg, panel, emptyEl, gEdges, gNodes;
  let raf = null, temp = 0;

  // ── shell (built once) ───────────────────────────────────────────────
  root.innerHTML = `
    <div class="web-controls">
      <label>Fandom <select id="web-fandom"><option value="">All fandoms</option></select></label>
      <input type="search" id="web-search" placeholder="Find a character…" autocomplete="off" />
      <label class="web-check"><input type="checkbox" id="web-hide-iso" checked /> Hide characters without relationships</label>
      <label class="web-check"><input type="checkbox" id="web-minis" checked /> Mini profiles</label>
      <button type="button" class="web-btn" id="web-relayout" title="Throw the layout away and arrange everyone again">Re-arrange</button>
      <span class="web-hint">Drag nodes · scroll or pinch to zoom · click for details · double-click to open</span>
    </div>
    <div class="web-body">
      <div class="web-canvas-wrap">
        <svg id="web-svg" class="web-svg" xmlns="http://www.w3.org/2000/svg"></svg>
        <div class="web-zoom">
          <button type="button" data-z="in"  title="Zoom in"  aria-label="Zoom in">+</button>
          <button type="button" data-z="out" title="Zoom out" aria-label="Zoom out">−</button>
          <button type="button" data-z="fit" title="Fit to view" aria-label="Fit to view">⤢</button>
        </div>
        <div class="web-empty" id="web-empty"></div>
      </div>
      <aside class="web-panel" id="web-panel"></aside>
    </div>`;
  svg = document.getElementById("web-svg");
  panel = document.getElementById("web-panel");
  emptyEl = document.getElementById("web-empty");

  // ── graph data ───────────────────────────────────────────────────────
  function buildGraph() {
    const chars = getCharacters();
    state.totalChars = chars.filter(c => !c.mini).length;
    const cand = chars.filter(c => state.showMinis || !c.mini);
    const candById = new Map(cand.map(c => [c.id, c]));

    // one edge per pair of characters, no matter which side(s) listed the relationship
    const pairs = new Map();
    cand.forEach(c => (c.relationships || []).forEach(r => {
      if (!r.charId || r.charId === c.id || !candById.has(r.charId)) return;
      const [a, b] = [c.id, r.charId].sort();
      const key = a + "|" + b;
      if (!pairs.has(key)) pairs.set(key, { a, b, items: [] });
      pairs.get(key).items.push({ from: c.id, type: (r.type || "").trim(), canon: r.canon });
    }));
    pairs.forEach(p => { p.cat = catOf(p.items.map(i => i.type).join(" ")); });

    state.catCounts = {};
    CATS.forEach(c => { state.catCounts[c.key] = 0; });
    pairs.forEach(p => { state.catCounts[p.cat.key]++; });
    state.totalPairs = pairs.size;

    const linked = new Set();
    pairs.forEach(p => { linked.add(p.a); linked.add(p.b); });
    state.isolated = cand.filter(c => !c.mini && !linked.has(c.id)).length;

    let list = [...pairs.values()].filter(p => state.cats.has(p.cat.key));
    let ids;
    if (state.fandom) {
      const inFandom = new Set(cand.filter(c => fandomOf(c) === state.fandom).map(c => c.id));
      list = list.filter(p => inFandom.has(p.a) || inFandom.has(p.b));       // keep their links to other fandoms too
      ids = new Set(inFandom);
      list.forEach(p => { ids.add(p.a); ids.add(p.b); });
    } else {
      ids = new Set(cand.map(c => c.id));
    }
    if (state.hideIsolated) {
      const used = new Set();
      list.forEach(p => { used.add(p.a); used.add(p.b); });
      ids = new Set([...ids].filter(id => used.has(id)));
    }

    // nodes (reuse cached positions so filtering doesn't scramble the layout)
    const fandoms = [...new Set(cand.map(fandomOf))].sort();
    const seen = new Map();
    byId.clear();
    nodes = cand.filter(c => ids.has(c.id)).map(c => {
      const f = fandomOf(c);
      const k = seen.get(f) || 0;
      seen.set(f, k + 1);
      const cached = posCache.get(c.id);
      const ang = (fandoms.indexOf(f) / Math.max(1, fandoms.length)) * Math.PI * 2 + k * 0.5;
      const rad = 200 + (k % 4) * 50 + (cand.length > 40 ? 120 : 0);
      const n = {
        id: c.id, c, name: c.name || "Unnamed", mini: !!c.mini, fandom: f,
        img: c.titleImage || c.refImage || "", color: fandomColor(f),
        x: cached ? cached.x : Math.cos(ang) * rad, y: cached ? cached.y : Math.sin(ang) * rad,
        vx: 0, vy: 0, fx: 0, fy: 0, pinned: false, deg: 0, r: 20, fresh: !cached,
      };
      byId.set(n.id, n);
      return n;
    });

    edges = list.map(p => {
      const a = byId.get(p.a), b = byId.get(p.b);
      if (!a || !b) return null;
      a.deg++; b.deg++;
      const types = [...new Set(p.items.map(i => i.type).filter(Boolean))];
      return { a, b, cat: p.cat, items: p.items, label: types.join(" / ").slice(0, 44) };
    }).filter(Boolean);

    nodes.forEach(n => { n.r = (n.mini ? 14 : 20) + Math.min(n.deg, 10) * 1.8; });
    if (state.selected && !byId.has(state.selected)) state.selected = null;
    if (state.hover && !byId.has(state.hover)) state.hover = null;
  }

  // ── physics ──────────────────────────────────────────────────────────
  const REPEL = 14000, LINK = 120, SPRING = 0.035, GRAVITY = 0.012;

  function step(maxMove) {
    const N = nodes, n = N.length;
    for (let i = 0; i < n; i++) { N[i].fx = 0; N[i].fy = 0; }
    for (let i = 0; i < n; i++) {
      const a = N[i];
      for (let j = i + 1; j < n; j++) {
        const b = N[j];
        let dx = a.x - b.x, dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = ((i * 7919 + j) % 13 - 6) / 6 + 0.3; dy = ((j * 104729 + i) % 11 - 5) / 5 + 0.3; d2 = dx * dx + dy * dy; }
        const d = Math.sqrt(d2);
        let f = REPEL / d2;
        const min = a.r + b.r + 36;                       // never let circles (and labels) touch
        if (d < min) f += (min - d) * 0.6;
        const fx = dx / d * f, fy = dy / d * f;
        a.fx += fx; a.fy += fy; b.fx -= fx; b.fy -= fy;
      }
    }
    for (const e of edges) {
      const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = (d - (LINK + e.a.r + e.b.r)) * SPRING;
      const fx = dx / d * f, fy = dy / d * f;
      e.a.fx += fx; e.a.fy += fy; e.b.fx -= fx; e.b.fy -= fy;
    }
    for (let i = 0; i < n; i++) {
      const a = N[i];
      a.fx -= a.x * GRAVITY; a.fy -= a.y * GRAVITY;
      if (a.pinned) { a.vx = a.vy = 0; continue; }
      a.vx = (a.vx + a.fx) * 0.6; a.vy = (a.vy + a.fy) * 0.6;
      const sp = Math.sqrt(a.vx * a.vx + a.vy * a.vy);
      if (sp > maxMove) { a.vx *= maxMove / sp; a.vy *= maxMove / sp; }
      a.x += a.vx; a.y += a.vy;
    }
  }

  function prerun() {
    const iter = nodes.length > 250 ? 150 : nodes.length ? (nodes.every(n => !n.fresh) ? 90 : 320) : 0;
    for (let t = 0; t < iter; t++) step(60 * (1 - t / iter) + 1.5);
  }

  function savePositions() { nodes.forEach(n => posCache.set(n.id, { x: n.x, y: n.y })); }

  function reheat(t) {
    temp = Math.max(temp, t);
    if (!raf) raf = requestAnimationFrame(loop);
  }
  function loop() {
    raf = null;
    if (temp < 1.2) { savePositions(); return; }
    step(temp);
    temp *= 0.965;
    place();
    raf = requestAnimationFrame(loop);
  }

  // ── drawing ──────────────────────────────────────────────────────────
  function draw() {
    svg.innerHTML = "";
    gEdges = svgEl("g");
    gNodes = svgEl("g");
    svg.append(gEdges, gNodes);

    edges.forEach(e => {
      const g = svgEl("g", { class: "web-edge" });
      const line = svgEl("line", { class: "web-edge-line", stroke: e.cat.color });
      const hit = svgEl("line", { class: "web-edge-hit" });
      const tip = svgEl("title");
      tip.textContent = `${e.a.name} ↔ ${e.b.name}` + e.items.map(i => {
        const from = i.from === e.a.id ? e.a.name : e.b.name;
        return i.type ? `\n${from}: ${i.type}` : "";
      }).join("");
      hit.appendChild(tip);
      const text = svgEl("text", { class: "web-elabel" });
      text.textContent = e.label;
      g.append(line, hit, text);
      gEdges.appendChild(g);
      e.g = g; e.line = line; e.hit = hit; e.text = text;
    });

    nodes.forEach((n, i) => {
      const g = svgEl("g", { class: "web-node" + (n.mini ? " mini" : ""), "data-id": n.id });
      const tip = svgEl("title");
      tip.textContent = n.name + (n.fandom ? " — " + n.fandom : "") + (n.mini ? " (mini profile)" : "");
      const ring = svgEl("circle", { class: "web-ring", r: n.r, stroke: n.color });
      const init = svgEl("text", { class: "web-initial", "font-size": Math.round(n.r * 0.95) });
      init.textContent = (n.name[0] || "?").toUpperCase();
      g.append(tip, ring, init);
      if (n.img) {
        const cid = "wc" + i;
        const cp = svgEl("clipPath", { id: cid });
        cp.appendChild(svgEl("circle", { r: n.r - 1.5 }));
        g.append(cp, svgEl("image", {
          href: n.img, x: -n.r, y: -n.r, width: n.r * 2, height: n.r * 2,
          preserveAspectRatio: "xMidYMid slice", "clip-path": `url(#${cid})`,
        }));
      }
      const label = svgEl("text", { class: "web-label", y: n.r + 14 });
      wrapTreeLabel(n.name, 16).forEach((line, li) => {
        const ts = svgEl("tspan", { x: 0, dy: li ? 12 : 0 });
        ts.textContent = line;
        label.appendChild(ts);
      });
      g.appendChild(label);
      gNodes.appendChild(g);
      n.g = g;
    });
  }

  function place() {
    nodes.forEach(n => n.g && n.g.setAttribute("transform", `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`));
    edges.forEach(e => {
      const x1 = e.a.x.toFixed(1), y1 = e.a.y.toFixed(1), x2 = e.b.x.toFixed(1), y2 = e.b.y.toFixed(1);
      [e.line, e.hit].forEach(l => { l.setAttribute("x1", x1); l.setAttribute("y1", y1); l.setAttribute("x2", x2); l.setAttribute("y2", y2); });
      e.text.setAttribute("x", ((e.a.x + e.b.x) / 2).toFixed(1));
      e.text.setAttribute("y", ((e.a.y + e.b.y) / 2 - 5).toFixed(1));
    });
  }

  function applyHighlight() {
    const focus = state.hover || state.selected;
    let near = null;
    if (focus) {
      near = new Set([focus]);
      edges.forEach(e => { if (e.a.id === focus) near.add(e.b.id); else if (e.b.id === focus) near.add(e.a.id); });
    }
    let hits = null;
    if (state.q) hits = new Set(nodes.filter(n => searchMatch(n.c, state.q)).map(n => n.id));

    nodes.forEach(n => {
      const dim = (near && !near.has(n.id)) || (hits && !hits.has(n.id));
      n.g.classList.toggle("dim", !!dim);
      n.g.classList.toggle("sel", n.id === state.selected);
      n.g.classList.toggle("hot", n.id === focus);
    });
    edges.forEach(e => {
      const incident = !!focus && (e.a.id === focus || e.b.id === focus);
      const faded = (!!focus && !incident) || (hits && !(hits.has(e.a.id) && hits.has(e.b.id)));
      e.g.classList.toggle("active", incident);
      e.g.classList.toggle("dim", !!faded);
    });
  }

  // ── pan / zoom ───────────────────────────────────────────────────────
  function rect() {
    const r = svg.getBoundingClientRect();
    return { w: r.width > 0 ? r.width : 800, h: r.height > 0 ? r.height : 560 };
  }
  function applyView() {
    if (view) svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
  }
  function fit() {
    if (!nodes.length) { view = { x: -400, y: -280, w: 800, h: 560 }; fitW = 800; applyView(); return; }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    nodes.forEach(n => {
      minX = Math.min(minX, n.x - n.r); maxX = Math.max(maxX, n.x + n.r);
      minY = Math.min(minY, n.y - n.r); maxY = Math.max(maxY, n.y + n.r + 42);
    });
    const b = { x: minX - 50, y: minY - 40, w: maxX - minX + 100, h: maxY - minY + 70 };
    bounds = b;
    const r = rect();
    const s = Math.max(Math.max(b.w, 420) / r.w, b.h / r.h);
    const w = s * r.w, h = s * r.h;
    view = { x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h };
    fitW = w;
    touched = false;
    applyView();
  }
  function zoom(factor, px, py) {
    if (!view) return;
    const r = rect();
    const nw = Math.min(fitW * 5, Math.max(fitW * 0.1, view.w * factor));
    const f = nw / view.w, nh = view.h * f;
    const fx = (px == null ? r.w / 2 : px) / r.w, fy = (py == null ? r.h / 2 : py) / r.h;
    view.x += (view.w - nw) * fx;
    view.y += (view.h - nh) * fy;
    view.w = nw; view.h = nh;
    touched = true;
    applyView();
  }
  function focusNode(n) {
    if (!n || !view) return;
    view.x = n.x - view.w / 2; view.y = n.y - view.h / 2;
    touched = true;
    applyView();
  }

  function wireInteractions() {
    const pts = new Map();

    svg.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const nodeEl = e.target.closest(".web-node");
      pts.set(e.pointerId, {
        x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false,
        node: nodeEl ? byId.get(nodeEl.getAttribute("data-id")) || null : null,
      });
    });

    svg.addEventListener("pointermove", e => {
      const p = pts.get(e.pointerId);
      if (!p || !view) return;
      const r = svg.getBoundingClientRect();
      if (pts.size === 1) {
        if (!p.moved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 5) return;
        if (!p.moved) {
          p.moved = true;
          try { svg.setPointerCapture(e.pointerId); } catch (_) {}
          if (p.node) p.node.pinned = true; else svg.classList.add("panning");
        }
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
        const sx = view.w / r.width, sy = view.h / r.height;
        if (p.node) {
          p.node.x += dx * sx; p.node.y += dy * sy;
          p.node.vx = p.node.vy = 0;
          reheat(10);
          place();
        } else {
          view.x -= dx * sx; view.y -= dy * sy;
          touched = true;
          applyView();
        }
      } else if (pts.size === 2) {
        const other = [...pts.entries()].find(([id]) => id !== e.pointerId)[1];
        const oldD = Math.hypot(p.x - other.x, p.y - other.y);
        p.x = e.clientX; p.y = e.clientY;
        p.moved = true;
        const newD = Math.hypot(p.x - other.x, p.y - other.y);
        if (oldD > 0 && newD > 0) zoom(oldD / newD, (p.x + other.x) / 2 - r.left, (p.y + other.y) / 2 - r.top);
      }
    });

    const end = e => {
      const p = pts.get(e.pointerId);
      pts.delete(e.pointerId);
      if (!pts.size) svg.classList.remove("panning");
      if (!p) return;
      if (p.node) { p.node.pinned = false; if (p.moved) savePositions(); }
      if (!p.moved && e.type === "pointerup") {
        if (p.node) select(state.selected === p.node.id ? null : p.node.id);
        else if (state.selected) select(null);
      }
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);

    svg.addEventListener("wheel", e => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      zoom(Math.exp(e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    svg.addEventListener("dblclick", e => {
      const el = e.target.closest(".web-node");
      const n = el && byId.get(el.getAttribute("data-id"));
      if (n && !n.mini) window.location.href = `character.html?id=${encodeURIComponent(n.id)}`;
    });

    svg.addEventListener("mouseover", e => {
      const el = e.target.closest(".web-node");
      const id = el ? el.getAttribute("data-id") : null;
      if (id !== state.hover) { state.hover = id; applyHighlight(); }
    });
    svg.addEventListener("mouseleave", () => {
      if (state.hover) { state.hover = null; applyHighlight(); }
    });

    root.querySelectorAll(".web-zoom button").forEach(btn => btn.addEventListener("click", () => {
      const z = btn.dataset.z;
      if (z === "in") zoom(1 / 1.3); else if (z === "out") zoom(1.3); else fit();
    }));

    window.addEventListener("resize", () => {
      if (!view) return;
      if (!touched) fit(); else { const r = rect(); view.h = view.w * r.h / r.w; applyView(); }
    });
  }

  // ── panel ────────────────────────────────────────────────────────────
  function select(id) {
    state.selected = id;
    applyHighlight();
    renderPanel();
  }

  function renderPanel() {
    const sel = state.selected && byId.get(state.selected);
    if (sel) {
      const inc = edges.filter(e => e.a === sel || e.b === sel);
      const rows = inc.map(e => {
        const other = e.a === sel ? e.b : e.a;
        return `<button type="button" class="web-link-row" data-id="${escHtml(other.id)}">
          <span class="web-swatch" style="background:${e.cat.color}"></span>
          <span>${escHtml(other.name)}</span>
          <span class="web-link-type">${escHtml(e.label || "—")}</span>
        </button>`;
      }).join("");
      const open = sel.mini
        ? `<button type="button" class="web-open" data-mini="${escHtml(sel.id)}">View mini profile</button>`
        : `<a class="web-open" href="character.html?id=${encodeURIComponent(sel.id)}">Open profile →</a>`;
      panel.innerHTML = `
        <button type="button" class="web-back" id="web-back">← Back to overview</button>
        <h2>${escHtml(sel.name)}</h2>
        <div class="web-sub">${escHtml(sel.fandom)}${sel.mini ? " · mini profile" : ""}</div>
        <h3>Connections (${inc.length})</h3>
        <div class="web-links">${rows || `<span class="web-stat">No visible connections with the current filters.</span>`}</div>
        ${open}`;
      return;
    }

    const legend = CATS.map(c => `
      <label>
        <input type="checkbox" data-cat="${c.key}" ${state.cats.has(c.key) ? "checked" : ""} />
        <span class="web-swatch" style="background:${c.color}"></span>${c.label}
        <span class="web-count">${state.catCounts[c.key] || 0}</span>
      </label>`).join("");
    const iso = state.isolated
      ? `<div class="web-stat">${state.isolated} character${state.isolated === 1 ? " has" : "s have"} no relationships yet${state.hideIsolated ? " (hidden)" : ""}.</div>` : "";
    panel.innerHTML = `
      <h2>Relationship web</h2>
      <div class="web-stat">${nodes.length} character${nodes.length === 1 ? "" : "s"} · ${edges.length} connection${edges.length === 1 ? "" : "s"}</div>
      ${iso}
      <h3>Connection types</h3>
      <div class="web-legend">${legend}</div>
      <div class="web-stat" style="font-size:.72rem;color:var(--ink-light)">Colours are guessed from the relationship type text (e.g. “sister”, “rival”, “best friend”). The ring colour shows the fandom.</div>`;
  }

  panel.addEventListener("click", e => {
    if (e.target.closest("#web-back")) { select(null); return; }
    const row = e.target.closest(".web-link-row");
    if (row) { const n = byId.get(row.getAttribute("data-id")); select(row.getAttribute("data-id")); focusNode(n); return; }
    const mini = e.target.closest("[data-mini]");
    if (mini && typeof openMiniProfile === "function") {
      const c = getCharacters().find(x => x.id === mini.getAttribute("data-mini"));
      if (c) openMiniProfile(c.id, c.name, null);
    }
  });
  panel.addEventListener("change", e => {
    const cb = e.target.closest("input[data-cat]");
    if (!cb) return;
    if (cb.checked) state.cats.add(cb.dataset.cat); else state.cats.delete(cb.dataset.cat);
    rebuild();
  });

  // ── controls ─────────────────────────────────────────────────────────
  function fillFandomSelect() {
    const sel = document.getElementById("web-fandom");
    const list = [...new Set(getCharacters().filter(c => !c.mini).map(fandomOf))].sort((a, b) => a.localeCompare(b));
    if (state.fandom && !list.includes(state.fandom)) state.fandom = "";
    sel.innerHTML = `<option value="">All fandoms</option>` + list.map(f => `<option value="${escHtml(f)}">${escHtml(f)}</option>`).join("");
    sel.value = state.fandom;
  }

  document.getElementById("web-fandom").addEventListener("change", e => { state.fandom = e.target.value; rebuild(); });
  document.getElementById("web-hide-iso").addEventListener("change", e => { state.hideIsolated = e.target.checked; rebuild(); });
  document.getElementById("web-minis").addEventListener("change", e => { state.showMinis = e.target.checked; rebuild(); });
  document.getElementById("web-relayout").addEventListener("click", () => { posCache.clear(); rebuild(); });
  const search = document.getElementById("web-search");
  search.addEventListener("input", () => { state.q = search.value.trim().toLowerCase(); applyHighlight(); });
  search.addEventListener("keydown", e => {
    if (e.key !== "Enter" || !state.q) return;
    const hit = nodes.find(n => searchMatch(n.c, state.q));
    if (hit) { select(hit.id); focusNode(hit); }
  });

  // ── build everything ─────────────────────────────────────────────────
  function rebuild() {
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    temp = 0;
    buildGraph();
    fillFandomSelect();

    if (!nodes.length) {
      svg.innerHTML = "";
      emptyEl.style.display = "flex";
      emptyEl.textContent = !state.totalChars
        ? "No characters yet — add some on the homepage."
        : !state.totalPairs
          ? "No relationships yet. Add some in a character's “Relationships” tab and they will appear here."
          : "Nothing matches the current filters.";
      view = null;
      fit();
      renderPanel();
      return;
    }
    emptyEl.style.display = "none";

    prerun();
    nodes.forEach(n => { n.fresh = false; });
    savePositions();
    draw();
    place();
    if (!touched || !view) fit(); else applyView();
    applyHighlight();
    renderPanel();
  }

  wireInteractions();

  document.addEventListener("DOMContentLoaded", async () => {
    rebuild();
    if (typeof isConnected === "function" && isConnected()) {
      await loadFromGist();
      rebuild();
    } else if (typeof setStatus === "function") {
      setStatus("off");
    }
  });
})();

// ══════════════════════════════════════════════════════════════════════
// FANDOM PAGE  (fandom.html?f=<fandom>[&g=<subgroup>])
//   • subgroups ("AU 1", "AU 2"…) that bundle characters of one fandom
//   • stats, relationship net, merged family tree and shared gallery for
//     the whole fandom or for one subgroup
// Relies on script.js: getCharacters, saveCharacters, loadFromGist, isConnected, setStatus,
// escHtml, renderCharCard, renderMasonry, buildEffectiveTree, treeReach, layoutFamilyTree,
// wrapTreeLabel, T, searchMatch, openPersonById, openMiniProfile.
//
// Data: a subgroup is stored on each member as   character.subgroups = { "<fandom>": ["AU 1", …] }
// (keyed by fandom, so changing a character's fandom never drags stale groups along).
// Nothing else in the data format changes, so GitHub sync and backups just work.
// ══════════════════════════════════════════════════════════════════════

(function () {
  "use strict";
  const main = document.getElementById("fandom-main");
  if (!main) return;

  const NS = "http://www.w3.org/2000/svg";
  const $ = (s, r) => (r || document).querySelector(s);
  const clean = s => String(s == null ? "" : s).trim();
  const norm = s => clean(s).toLowerCase();
  const fandomOf = c => clean(c.fandom) || "Uncategorized";
  const byName = (a, b) => (a.name || "").localeCompare(b.name || "");
  const fmt = n => n.toLocaleString();
  const titleCase = s => s.charAt(0).toUpperCase() + s.slice(1);
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const svgEl = (tag, attrs) => {
    const e = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(k => e.setAttribute(k, attrs[k]));
    return e;
  };

  // ── state ────────────────────────────────────────────────────────────
  const qs = new URLSearchParams(location.search);
  const FANDOM = clean(qs.get("f"));
  let scope = clean(qs.get("g"));
  let tab = "characters";
  let all = [], members = [], inScope = [], scopeIds = new Set();
  const done = {};                                  // tab -> already drawn for the current data/scope
  const activePZ = {};                              // tab -> PanZoom (for the resize handler)

  // ── subgroups (stored on the characters) ─────────────────────────────
  function subsOf(c) {
    const m = c && c.subgroups;
    const a = m && typeof m === "object" && !Array.isArray(m) ? m[fandomOf(c)] : null;
    return Array.isArray(a) ? a.filter(s => typeof s === "string" && s.trim()) : [];
  }
  function setSubs(c, list) {
    if (!c.subgroups || typeof c.subgroups !== "object" || Array.isArray(c.subgroups)) c.subgroups = {};
    const f = fandomOf(c);
    if (list.length) c.subgroups[f] = list; else delete c.subgroups[f];
    if (!Object.keys(c.subgroups).length) delete c.subgroups;
  }
  // Description text lives on the members too: character.subgroupDesc = { "<fandom>": { "<subgroup>": "text" } }
  function descOf(c, name) {
    const m = c && c.subgroupDesc;
    const f = m && typeof m === "object" && !Array.isArray(m) ? m[fandomOf(c)] : null;
    const t = f && typeof f === "object" ? f[name] : "";
    return typeof t === "string" ? t.trim() : "";
  }
  function setDesc(c, name, text) {
    if (!c.subgroupDesc || typeof c.subgroupDesc !== "object" || Array.isArray(c.subgroupDesc)) c.subgroupDesc = {};
    const fk = fandomOf(c);
    if (!c.subgroupDesc[fk] || typeof c.subgroupDesc[fk] !== "object") c.subgroupDesc[fk] = {};
    if (text) c.subgroupDesc[fk][name] = text; else delete c.subgroupDesc[fk][name];
    if (!Object.keys(c.subgroupDesc[fk]).length) delete c.subgroupDesc[fk];
    if (!Object.keys(c.subgroupDesc).length) delete c.subgroupDesc;
  }
  function groupDesc(name) {
    for (const c of members) { const t = descOf(c, name); if (t) return t; }
    return "";
  }
  function groups() {
    const m = new Map();
    members.forEach(c => subsOf(c).forEach(n => {
      if (!m.has(n)) m.set(n, []);
      m.get(n).push(c);
    }));
    return [...m.entries()].map(([name, chars]) => ({ name, chars, desc: groupDesc(name) })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  function load() {
    all = getCharacters();
    members = all.filter(c => !c.mini && fandomOf(c) === FANDOM).sort(byName);
    if (scope && !groups().some(g => g.name === scope)) scope = "";
    inScope = scope ? members.filter(c => subsOf(c).includes(scope)) : members;
    scopeIds = new Set(inScope.map(c => c.id));
  }

  function setUrl() {
    try {
      const u = new URL(location.href);
      if (scope) u.searchParams.set("g", scope); else u.searchParams.delete("g");
      history.replaceState(null, "", u.pathname + u.search + u.hash);
    } catch (_) {}
  }

  const scopeLabel = () => scope ? `“${scope}”` : `the ${FANDOM} fandom`;
  const avatarOf = c => c.titleImage || c.refImage || "";
  const charLink = c => c.mini
    ? `<a href="#" data-person-id="${escHtml(c.id)}">${escHtml(c.name || "Unnamed")}</a>`
    : `<a href="character.html?id=${encodeURIComponent(c.id)}">${escHtml(c.name || "Unnamed")}</a>`;

  // ══════════════════════════════════════════════════════════════════════
  // HEADER + SCOPE BAR
  // ══════════════════════════════════════════════════════════════════════
  function renderHeader() {
    const g = groups();
    $("#fandom-title").textContent = FANDOM || "Fandom";
    document.title = `${FANDOM || "Fandom"} — June's Character Storage`;
    $("#fandom-sub").textContent = members.length
      ? `${plural(members.length, "character")}${g.length ? ` · ${plural(g.length, "subgroup")}` : ""}. Mini profiles aren’t counted, but they appear in the relationship net and family tree.`
      : "";
  }

  function renderScopeBar() {
    const bar = $("#scope-bar");
    if (!members.length) { bar.innerHTML = ""; return; }
    const g = groups();
    const chips = [
      `<button type="button" class="scope-chip${scope ? "" : " active"}" data-g="">Whole fandom <span class="scope-chip-n">${members.length}</span></button>`,
      ...g.map(x => `<button type="button" class="scope-chip${scope === x.name ? " active" : ""}" data-g="${escHtml(x.name)}"${x.desc ? ` title="${escHtml(x.desc)}"` : ""}>${escHtml(x.name)} <span class="scope-chip-n">${x.chars.length}</span></button>`),
      `<button type="button" class="scope-chip scope-chip--add" data-new>＋ New subgroup</button>`,
    ].join("");
    const curDesc = scope ? groupDesc(scope) : "";
    const note = scope
      ? `${curDesc ? `<p class="scope-desc">${escHtml(curDesc)}</p>` : ""}<div class="scope-note"><span>Showing only the ${plural(inScope.length, "character")} in “${escHtml(scope)}”.</span>
           <button type="button" class="scope-link" data-edit>${curDesc ? "Edit subgroup" : "Edit subgroup / add a description"}</button></div>`
      : (g.length ? "" : `<div class="scope-note"><span>Subgroups bundle characters inside this fandom — for example one per AU — and every tab can then show just that bundle.</span></div>`);
    bar.innerHTML = `<div class="scope-chips">${chips}</div>${note}`;
  }

  $("#scope-bar").addEventListener("click", e => {
    const chip = e.target.closest("[data-g]");
    if (chip) { setScope(chip.getAttribute("data-g")); return; }
    if (e.target.closest("[data-new]")) openGroupEditor(null);
    else if (e.target.closest("[data-edit]")) openGroupEditor(scope);
  });

  function setScope(name) {
    scope = clean(name);
    setUrl();
    renderAll();
  }

  // ══════════════════════════════════════════════════════════════════════
  // SUBGROUP EDITOR
  // ══════════════════════════════════════════════════════════════════════
  let sg = null;      // { orig, checked:Set }

  function sgRows() {
    const q = norm($("#sg-filter").value);
    const list = $("#sg-list");
    const rows = members.filter(c => !q || norm(c.name).includes(q));
    list.innerHTML = rows.length ? rows.map(c => {
      const img = avatarOf(c);
      const others = subsOf(c).filter(s => s !== sg.orig);
      return `<label class="sg-row">
        <input type="checkbox" data-id="${escHtml(c.id)}" ${sg.checked.has(c.id) ? "checked" : ""} />
        ${img ? `<img class="sg-av" src="${escHtml(img)}" alt="" />` : `<span class="sg-av sg-av-ph">${escHtml((c.name || "?")[0].toUpperCase())}</span>`}
        <span>${escHtml(c.name || "Unnamed")}</span>
        ${others.length ? `<span class="sg-other">${escHtml(others.join(", "))}</span>` : ""}
      </label>`;
    }).join("") : `<p class="fandom-empty" style="padding:.8rem">No characters match.</p>`;
    $("#sg-count").textContent = `${plural(sg.checked.size, "character")} selected`;
  }

  function openGroupEditor(name) {
    sg = { orig: name || null, checked: new Set(name ? members.filter(c => subsOf(c).includes(name)).map(c => c.id) : []) };
    $("#sg-title").textContent = name ? "Edit subgroup" : "New subgroup";
    $("#sg-name").value = name || "";
    $("#sg-desc").value = name ? groupDesc(name) : "";
    $("#sg-filter").value = "";
    $("#sg-err").textContent = "";
    $("#sg-delete").style.display = name ? "" : "none";
    sgRows();
    $("#sg-overlay").classList.add("open");
    document.body.style.overflow = "hidden";
    $("#sg-name").focus();
  }

  function closeGroupEditor() {
    $("#sg-overlay").classList.remove("open");
    document.body.style.overflow = "";
    sg = null;
  }

  async function saveGroup(e) {
    e.preventDefault();
    if (!sg) return;
    const err = t => { $("#sg-err").textContent = t; };
    const name = clean($("#sg-name").value).replace(/\s+/g, " ");
    if (!name) return err("Give the subgroup a name.");
    if (groups().some(g => norm(g.name) === norm(name) && g.name !== sg.orig)) return err(`There is already a subgroup called “${name}” in this fandom.`);
    if (!sg.checked.size) return err("Pick at least one character. A subgroup with nobody in it can’t be kept — it only exists through its members.");

    const desc = clean($("#sg-desc").value).replace(/\s*\n\s*/g, "\n").slice(0, 400);
    const chars = getCharacters();
    let changed = false;
    chars.forEach(c => {
      if (c.mini || fandomOf(c) !== FANDOM) return;
      const before = subsOf(c);
      let next = before.filter(s => s !== sg.orig && s !== name);
      if (sg.checked.has(c.id)) next.push(name);
      if (JSON.stringify(before.slice().sort()) !== JSON.stringify(next.slice().sort())) { setSubs(c, next); changed = true; }
      // description: stored on every member, cleared for everybody else (and under the old name on a rename)
      const dBefore = JSON.stringify(c.subgroupDesc || null);
      if (sg.orig) setDesc(c, sg.orig, "");
      setDesc(c, name, sg.checked.has(c.id) ? desc : "");
      if (JSON.stringify(c.subgroupDesc || null) !== dBefore) changed = true;
    });
    const target = name;
    closeGroupEditor();
    if (changed) await saveCharacters(chars);
    scope = target;
    setUrl();
    renderAll();
  }

  async function deleteGroup() {
    if (!sg || !sg.orig) return;
    if (!confirm(`Delete the subgroup “${sg.orig}”? The characters in it are not deleted — they just leave the subgroup.`)) return;
    const chars = getCharacters();
    chars.forEach(c => {
      if (c.mini || fandomOf(c) !== FANDOM) return;
      const before = subsOf(c);
      if (before.includes(sg.orig)) setSubs(c, before.filter(s => s !== sg.orig));
      setDesc(c, sg.orig, "");
    });
    closeGroupEditor();
    await saveCharacters(chars);
    scope = "";
    setUrl();
    renderAll();
  }

  $("#sg-close").addEventListener("click", closeGroupEditor);
  $("#sg-cancel").addEventListener("click", closeGroupEditor);
  $("#sg-overlay").addEventListener("click", e => { if (e.target.id === "sg-overlay") closeGroupEditor(); });
  $("#sg-form").addEventListener("submit", saveGroup);
  $("#sg-delete").addEventListener("click", deleteGroup);
  $("#sg-filter").addEventListener("input", () => sg && sgRows());
  $("#sg-list").addEventListener("change", e => {
    const cb = e.target.closest("input[data-id]");
    if (!cb || !sg) return;
    if (cb.checked) sg.checked.add(cb.dataset.id); else sg.checked.delete(cb.dataset.id);
    $("#sg-count").textContent = `${plural(sg.checked.size, "character")} selected`;
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && sg) closeGroupEditor(); });

  // ══════════════════════════════════════════════════════════════════════
  // CHARACTERS TAB
  // ══════════════════════════════════════════════════════════════════════
  function emptyMsg() {
    if (!members.length) return `<p class="fandom-empty">There are no characters in “${escHtml(FANDOM)}”. <a href="index.html">Back to all characters</a></p>`;
    return `<p class="fandom-empty">Nobody in ${escHtml(scopeLabel())} yet. <button type="button" class="scope-link" data-edit-inline>Add characters</button></p>`;
  }

  function renderCharacters() {
    const p = $("#fp-characters");
    if (!inScope.length) { p.innerHTML = emptyMsg(); return; }
    p.innerHTML = `<div class="fandom-cards">${inScope.map(c => {
      const tags = subsOf(c);
      return `<div class="fandom-card">${renderCharCard(c)}${tags.length ? `<div class="fandom-tags">${
        tags.map(t => `<button type="button" class="fandom-tag" data-g="${escHtml(t)}" title="Show only ${escHtml(t)}">${escHtml(t)}</button>`).join("")}</div>` : ""}</div>`;
    }).join("")}</div>`;
  }

  // ══════════════════════════════════════════════════════════════════════
  // STATS TAB   (same rules as stats.html, but for the characters in scope)
  // ══════════════════════════════════════════════════════════════════════
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const MONTHS_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const words = s => (clean(s).match(/\S+/g) || []).length;

  function groupBy(chars, keysFn) {
    const map = new Map();
    chars.forEach(c => {
      const seen = new Set();
      [].concat(keysFn(c)).forEach(v => {
        const label = clean(v);
        if (!label) return;
        const key = label.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        if (!map.has(key)) map.set(key, { label, count: 0, chars: [] });
        const e = map.get(key);
        e.count++; e.chars.push(c);
      });
    });
    return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }
  function groupWithNone(chars, keysFn) {
    const rows = groupBy(chars, keysFn);
    const none = chars.filter(c => ![].concat(keysFn(c)).some(v => clean(v)));
    if (none.length) rows.unshift({ label: "None", count: none.length, chars: none, soft: true });
    return rows;
  }
  function ageOf(c) { const m = clean(c.age).match(/\d+/); return m ? parseInt(m[0], 10) : null; }
  const AGE_BUCKETS = [
    { label: "Under 10", test: a => a <= 10 }, { label: "11–13", test: a => a >= 11 && a <= 13 },
    { label: "14–18", test: a => a >= 14 && a <= 18 }, { label: "19–24", test: a => a >= 19 && a <= 24 },
    { label: "25–30", test: a => a >= 25 && a <= 30 }, { label: "31–39", test: a => a >= 31 && a <= 39 },
    { label: "40–49", test: a => a >= 40 && a <= 49 }, { label: "50+", test: a => a >= 50 },
  ];
  function monthOf(c) {
    const b = clean(c.birthday).toLowerCase();
    if (!b) return -1;
    const named = MONTHS.findIndex(m => new RegExp("\\b" + m.toLowerCase()).test(b));
    if (named >= 0) return named;
    let m = b.match(/^(\d{4})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{1,2})/);
    if (m) { const mo = +m[2]; return mo >= 1 && mo <= 12 ? mo - 1 : -1; }
    m = b.match(/^(\d{1,2})\s*[\/.\-]\s*(\d{1,2})(?:\s*[\/.\-]\s*\d{2,4})?/);
    if (m) {
      const day = +m[1], mo = +m[2];
      if (mo >= 1 && mo <= 12) return mo - 1;
      if (day >= 1 && day <= 12) return day - 1;
    }
    return -1;
  }
  const normPronouns = p => clean(p).toLowerCase().replace(/\s*[\/,]\s*/g, "/").replace(/\s+/g, " ");
  const splitHeritage = h => clean(h).split(/[,\/&;\-–—]| and /i).map(clean).filter(Boolean).map(titleCase);
  function splitOccupation(o) {
    let s = clean(o), prev;
    do { prev = s; s = s.replace(/[\(\[\{][^\(\)\[\]\{\}]*[\)\]\}]/g, " "); } while (s !== prev);
    s = s.replace(/[\(\[\{].*$/, " ");
    s = s.split(",")[0];
    return s.split(/[\/&]/).map(clean).filter(Boolean).map(titleCase);
  }
  function shareColor(share) {
    const t = Math.min(1, Math.max(0, share) / 0.5);
    return `hsl(${205 + 130 * t}, ${30 + 15 * t}%, ${76 - 40 * t}%)`;
  }

  let tips = [];
  const addTip = (title, chars) => { tips.push({ title, chars }); return tips.length - 1; };
  const tipEl = document.createElement("div");
  tipEl.id = "stat-tip";
  document.body.appendChild(tipEl);
  let tipCur = null;
  const hideTip = () => { tipEl.style.display = "none"; tipCur = null; };
  function placeTip(x, y) {
    const pad = 14, r = tipEl.getBoundingClientRect();
    let left = x + pad, top = y + pad;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - pad;
    if (top + r.height > window.innerHeight - 8) top = window.innerHeight - r.height - 8;
    tipEl.style.left = Math.max(8, left) + "px";
    tipEl.style.top = Math.max(8, top) + "px";
  }
  function showTip(el, x, y) {
    if (el !== tipCur) {
      const t = tips[+el.dataset.tip];
      if (!t) { hideTip(); return; }
      const names = t.chars.map(c => c.name || "Unnamed").sort((a, b) => a.localeCompare(b));
      const MAX = 40;
      tipEl.innerHTML = `<div class="tip-title">${escHtml(t.title)} <span>${names.length}</span></div>` +
        `<div class="tip-list ${names.length > 12 ? "cols" : ""}">` +
        names.slice(0, MAX).map(n => `<div>${escHtml(n)}</div>`).join("") +
        (names.length > MAX ? `<div class="tip-more">+ ${names.length - MAX} more</div>` : "") + `</div>`;
      tipEl.style.display = "block";
      tipCur = el;
    }
    placeTip(x, y);
  }
  const statsPanel = $("#fp-stats");
  statsPanel.addEventListener("mousemove", e => { const el = e.target.closest("[data-tip]"); el ? showTip(el, e.clientX, e.clientY) : hideTip(); });
  statsPanel.addEventListener("mouseleave", hideTip);
  statsPanel.addEventListener("click", e => {
    const more = e.target.closest(".more-btn");
    if (more) {
      const open = more.previousElementSibling.classList.toggle("expanded");
      more.textContent = open ? "Show less" : `+ ${more.dataset.more} more`;
      return;
    }
    if (window.matchMedia("(hover: none)").matches) { const el = e.target.closest("[data-tip]"); el ? showTip(el, e.clientX, e.clientY) : hideTip(); }
  });
  window.addEventListener("scroll", hideTip, { passive: true });

  function barChart(rows, limit) {
    if (!rows.length) return `<p class="stat-empty">Nothing filled in yet.</p>`;
    limit = limit || 10;
    const total = rows.reduce((s, r) => s + r.count, 0) || 1;
    const max = Math.max(...rows.map(r => r.count), 1);
    const html = rows.map((r, i) => {
      const share = r.count / total;
      const pct = r.count === 0 ? "0%" : share * 100 < 1 ? "<1%" : Math.round(share * 100) + "%";
      const color = r.soft ? "#b9b3aa" : shareColor(share);
      return `<div class="bar-row${i >= limit ? " bar-extra" : ""}" data-tip="${addTip(r.label, r.chars)}">
        <span class="bar-label">${escHtml(r.label)}</span>
        <span class="bar-track"><span class="bar-fill" style="width:${(r.count / max) * 100}%;background:${color} !important"></span></span>
        <span class="bar-val">${r.count}<span class="bar-pct">${pct}</span></span></div>`;
    }).join("");
    const hidden = rows.length - limit;
    return `<div class="bar-chart">${html}</div>${hidden > 0 ? `<button type="button" class="more-btn" data-more="${hidden}">+ ${hidden} more</button>` : ""}`;
  }
  const card = (title, note, body) =>
    `<section class="stat-card"><h2>${escHtml(title)}</h2>${note ? `<p class="stat-card-note">${escHtml(note)}</p>` : ""}${body}</section>`;
  function leaderboard(chars, valueFn, unit) {
    const rows = chars.map(c => ({ c, v: valueFn(c) })).filter(r => r.v > 0).sort((a, b) => b.v - a.v).slice(0, 5);
    if (!rows.length) return `<p class="stat-empty">Nothing here yet.</p>`;
    return rows.map((r, i) => `<div class="lb-row"><span class="lb-rank">${i + 1}</span>
      <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><a class="lb-name" href="character.html?id=${encodeURIComponent(r.c.id)}">${escHtml(r.c.name || "Unnamed")}</a></span>
      <span class="lb-val">${fmt(r.v)} ${unit}</span></div>`).join("");
  }

  function renderStats() {
    tips = []; hideTip();
    const p = statsPanel, chars = inScope;
    if (!chars.length) { p.innerHTML = emptyMsg(); return; }

    const galleryTotal = chars.reduce((s, c) => s + (c.gallery || []).length, 0);
    const otherTotal = chars.reduce((s, c) => s + (c.otherArt || []).length, 0);
    const storyTotal = chars.reduce((s, c) => s + (c.stories || []).length, 0);
    const backstoryWords = c => words(c.background) + words(c.history);
    const wordTotal = chars.reduce((s, c) => s + backstoryWords(c), 0);
    const ages = chars.map(ageOf).filter(a => a !== null);
    const avgAge = ages.length ? Math.round(ages.reduce((s, a) => s + a, 0) / ages.length) : null;
    const g = groups();
    const relCount = (() => {
      const seen = new Set();
      chars.forEach(c => (c.relationships || []).forEach(r => { if (r.charId && r.charId !== c.id) seen.add([c.id, r.charId].sort().join("|")); }));
      return seen.size;
    })();

    const tiles = [
      [chars.length, "Characters"],
      ...(!scope && g.length ? [[g.length, "Subgroups"]] : []),
      [relCount, "Relationships"],
      [galleryTotal, "Gallery images"], [otherTotal, "Art by others"], [storyTotal, "Stories"],
      [wordTotal, "Backstory words"], [avgAge ?? "—", "Average age"],
    ].map(([n, l]) => `<div class="stat-tile"><div class="stat-tile-num">${typeof n === "number" ? fmt(n) : n}</div><div class="stat-tile-label">${l}</div></div>`).join("");

    const legend = `<div class="share-legend"><span>Bar colour = share of the chart</span>
      <span class="share-legend-bar" style="background:linear-gradient(to right,${shareColor(0)},${shareColor(0.25)},${shareColor(0.5)})"></span>
      <span>0% → 50%+</span><span class="share-legend-hint">Hover (or tap) a bar to see who is in it</span></div>`;

    const cards = [];
    if (!scope && g.length) {
      const rows = g.map(x => ({ label: x.name, count: x.chars.length, chars: x.chars }));
      const none = members.filter(c => !subsOf(c).length);
      if (none.length) rows.push({ label: "Not in a subgroup", count: none.length, chars: none, soft: true });
      cards.push(card("Characters per subgroup", "A character can be in several subgroups, so the bars can add up to more than the fandom.", barChart(rows, 12)));
    }
    const ageRows = AGE_BUCKETS.map(b => ({ label: b.label, chars: chars.filter(c => { const a = ageOf(c); return a !== null && b.test(a); }) })).map(r => ({ ...r, count: r.chars.length }));
    const unknownAge = chars.filter(c => ageOf(c) === null);
    if (unknownAge.length) ageRows.push({ label: "Unknown / ageless", count: unknownAge.length, chars: unknownAge, soft: true });
    cards.push(card("Age ranges", "The first number in the Age field is used.", barChart(ageRows, 10)));
    cards.push(card("Pronouns", "", barChart(groupWithNone(chars, c => normPronouns(c.pronouns)), 10)));
    cards.push(card("Heritage", "Split on commas, slashes, hyphens, “&” and “and”.", barChart(groupWithNone(chars, c => splitHeritage(c.heritage)), 10)));
    cards.push(card("Occupations", "Brackets and anything after a comma are ignored; “/” and “&” count as separate jobs.", barChart(groupWithNone(chars, c => splitOccupation(c.occupation)), 10)));

    const monthChars = Array.from({ length: 12 }, () => []);
    chars.forEach(c => { const m = monthOf(c); if (m >= 0) monthChars[m].push(c); });
    const mMax = Math.max(...monthChars.map(a => a.length), 1);
    const monthTotal = monthChars.reduce((s, a) => s + a.length, 0) || 1;
    cards.push(card("Birthdays by month", "Month names or DD/MM/YYYY both work.",
      monthChars.some(a => a.length) ? `<div class="col-chart">${monthChars.map((list, i) => {
        const n = list.length;
        return `<div class="col-item" ${n ? `data-tip="${addTip(MONTHS_FULL[i], list)}"` : ""}><span class="col-val">${n || ""}</span>
          <div class="col-bar ${n ? "" : "empty"}" style="height:${n ? (n / mMax) * 100 : 3}%;${n ? `background:${shareColor(n / monthTotal)}` : ""}"></div>
          <span class="col-label">${MONTHS[i]}</span></div>`;
      }).join("")}</div>` : `<p class="stat-empty">Nothing filled in yet.</p>`));

    cards.push(card("Biggest galleries", "Most images in own gallery", leaderboard(chars, c => (c.gallery || []).length, "images")));
    cards.push(card("Most art by others", "Most fanart / gifts / commissions", leaderboard(chars, c => (c.otherArt || []).length, "pieces")));
    cards.push(card("Longest backstories", "Background + history, by word count", leaderboard(chars, backstoryWords, "words")));
    cards.push(card("Most written about", "Total words across all stories", leaderboard(chars, c => (c.stories || []).reduce((s, st) => s + words(st.body), 0), "words")));
    cards.push(card("Most social", "Most relationships listed", leaderboard(chars, c => (c.relationships || []).length, "relationships")));

    p.innerHTML = `${legend}<div class="stat-tiles">${tiles}</div><div class="stat-grid">${cards.join("")}</div>`;
  }

  // ══════════════════════════════════════════════════════════════════════
  // PAN / ZOOM  (shared by the relationship net and the family tree)
  // o: getBounds() -> {x,y,w,h}|null · ctrlWheel · find(e) -> item under pointer
  //    move(item, dx, dy) / release(item, moved) for draggable items · click(item|null, e)
  // ══════════════════════════════════════════════════════════════════════
  function PanZoom(svg, o) {
    const s = { view: null, fitW: 1000, touched: false };
    const pts = new Map();
    const rect = () => { const r = svg.getBoundingClientRect(); return { w: r.width > 0 ? r.width : 800, h: r.height > 0 ? r.height : 560, l: r.left, t: r.top }; };
    const apply = () => { if (s.view) svg.setAttribute("viewBox", `${s.view.x} ${s.view.y} ${s.view.w} ${s.view.h}`); };
    s.apply = apply;

    s.fit = minW => {
      const b = o.getBounds();
      if (!b) { s.view = { x: -400, y: -280, w: 800, h: 560 }; s.fitW = 800; s.touched = false; apply(); return; }
      const r = rect();
      const k = Math.max(Math.max(b.w, minW || 420) / r.w, b.h / r.h);
      const w = k * r.w, h = k * r.h;
      s.view = { x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h };
      s.fitW = w; s.touched = false;
      apply();
    };
    s.refit = () => {
      if (!s.view || !s.touched) s.fit();
      else { const r = rect(); s.view.h = s.view.w * r.h / r.w; apply(); }
    };
    s.zoom = (f, px, py) => {
      if (!s.view) return;
      const r = rect(), v = s.view;
      const nw = Math.min(s.fitW * 5, Math.max(s.fitW * 0.1, v.w * f));
      const k = nw / v.w, nh = v.h * k;
      v.x += (v.w - nw) * ((px == null ? r.w / 2 : px) / r.w);
      v.y += (v.h - nh) * ((py == null ? r.h / 2 : py) / r.h);
      v.w = nw; v.h = nh; s.touched = true; apply();
    };
    s.centerOn = (x, y) => { if (!s.view) return; s.view.x = x - s.view.w / 2; s.view.y = y - s.view.h / 2; s.touched = true; apply(); };

    svg.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, item: o.find ? o.find(e) : null });
    });
    svg.addEventListener("pointermove", e => {
      const p = pts.get(e.pointerId);
      if (!p || !s.view) return;
      const r = svg.getBoundingClientRect();
      if (pts.size === 1) {
        if (!p.moved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 5) return;
        const drag = !!(p.item && o.move);
        if (!p.moved) { p.moved = true; try { svg.setPointerCapture(e.pointerId); } catch (_) {} if (!drag) svg.classList.add("panning"); }
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
        const sx = s.view.w / r.width, sy = s.view.h / r.height;
        if (drag) o.move(p.item, dx * sx, dy * sy);
        else { s.view.x -= dx * sx; s.view.y -= dy * sy; s.touched = true; apply(); }
      } else if (pts.size === 2) {
        const other = [...pts.entries()].find(([id]) => id !== e.pointerId)[1];
        const oldD = Math.hypot(p.x - other.x, p.y - other.y);
        p.x = e.clientX; p.y = e.clientY; p.moved = true;
        const newD = Math.hypot(p.x - other.x, p.y - other.y);
        if (oldD > 0 && newD > 0) s.zoom(oldD / newD, (p.x + other.x) / 2 - r.left, (p.y + other.y) / 2 - r.top);
      }
    });
    const end = e => {
      const p = pts.get(e.pointerId);
      pts.delete(e.pointerId);
      if (!pts.size) svg.classList.remove("panning");
      if (!p) return;
      if (p.item && o.release) o.release(p.item, p.moved);
      if (!p.moved && e.type === "pointerup" && o.click) o.click(p.item, e);
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
    svg.addEventListener("wheel", e => {
      if (o.ctrlWheel && !(e.ctrlKey || e.metaKey)) return;      // plain scrolling still scrolls the page
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      s.zoom(Math.exp(e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    return s;
  }

  window.addEventListener("resize", () => Object.values(activePZ).forEach(pz => { try { pz.refit(); } catch (_) {} }));

  const zoomButtons = (wrap, pz) => wrap.querySelectorAll(".web-zoom button").forEach(btn => btn.addEventListener("click", () => {
    const z = btn.dataset.z;
    if (z === "in") pz.zoom(1 / 1.3); else if (z === "out") pz.zoom(1.3); else pz.fit();
  }));
  const zoomHtml = `<div class="web-zoom">
      <button type="button" data-z="in" title="Zoom in" aria-label="Zoom in">+</button>
      <button type="button" data-z="out" title="Zoom out" aria-label="Zoom out">−</button>
      <button type="button" data-z="fit" title="Fit to view" aria-label="Fit to view">⤢</button></div>`;

  // ══════════════════════════════════════════════════════════════════════
  // RELATIONSHIP NET TAB
  // Nodes = the characters in scope. Optionally their direct links to mini profiles and to
  // characters outside the scope (dashed). Only links that touch someone in scope are drawn.
  // ══════════════════════════════════════════════════════════════════════
  const CATS = [
    { key: "family", label: "Family", color: "#6fa07c", re: /\b(famil|parent|mother|father|mom\b|dad\b|mum\b|sibling|brother|sister|child|son\b|daughter|cousin|aunt|uncle|niece|nephew|grand|twin|guardian|adopt|step)/ },
    { key: "romance", label: "Romantic", color: "#cf7b9d", re: /\b(love|lover|spouse|husband|wife|boyfriend|girlfriend|fianc|crush|romanc|dating|married|marri|ex\b|soulmate|couple|flirt|sweetheart|significant|(life|romantic) partner)/ },
    { key: "rival", label: "Rivals & enemies", color: "#d08a55", re: /\b(rival|enem|nemes|foe|antagon|hate|villain|opponent|archenem|betray)/ },
    { key: "friend", label: "Friends & allies", color: "#6c97cf", re: /\b(friend|bestie|buddy|pal\b|ally|allies|companion|colleague|teammate|mentor|student|crew|bff|sidekick|roommate|neighbo|co-?worker|boss|employ|partner)/ },
    { key: "other", label: "Other", color: "#9a948b", re: null },
  ];
  const catOf = text => { const t = String(text || "").toLowerCase(); return CATS.find(c => c.re && c.re.test(t)) || CATS[CATS.length - 1]; };
  const fandomColor = f => { let h = 0; for (let i = 0; i < f.length; i++) h = (h * 31 + f.charCodeAt(i)) >>> 0; return `hsl(${h % 360}, 42%, 56%)`; };

  const W = { cats: new Set(CATS.map(c => c.key)), hideIso: true, minis: true, outside: false, q: "", selected: null, hover: null };
  const posCache = new Map();

  function renderWeb() {
    const p = $("#fp-web");
    if (!inScope.length) { p.innerHTML = emptyMsg(); return; }
    p.innerHTML = `
      <div class="web-controls">
        <input type="search" id="fw-search" placeholder="Find a character…" autocomplete="off" />
        <label class="web-check"><input type="checkbox" id="fw-iso" ${W.hideIso ? "checked" : ""} /> Hide characters without relationships</label>
        <label class="web-check"><input type="checkbox" id="fw-minis" ${W.minis ? "checked" : ""} /> Mini profiles</label>
        <label class="web-check"><input type="checkbox" id="fw-out" ${W.outside ? "checked" : ""} /> Links to characters outside ${scope ? "this subgroup" : "this fandom"}</label>
        <button type="button" class="web-btn" id="fw-relayout" title="Throw the layout away and arrange everyone again">Re-arrange</button>
        <span class="web-hint">Drag nodes · scroll or pinch to zoom · click for details · double-click to open</span>
      </div>
      <div class="web-body">
        <div class="web-canvas-wrap fandom-canvas"><svg id="fw-svg" class="web-svg" xmlns="${NS}"></svg>${zoomHtml}<div class="web-empty" id="fw-empty"></div></div>
        <aside class="web-panel" id="fw-panel"></aside>
      </div>`;

    const svg = $("#fw-svg"), panel = $("#fw-panel"), emptyEl = $("#fw-empty");
    let nodes = [], edges = [], gEdges, gNodes, raf = null, temp = 0;
    const byId = new Map();
    const stat = { catCounts: {}, isolated: 0, pairs: 0 };

    function build() {
      const byAll = new Map(all.map(c => [c.id, c]));
      const visible = id => {
        if (scopeIds.has(id)) return true;
        const c = byAll.get(id);
        return !!c && (c.mini ? W.minis : W.outside);
      };
      const pairs = new Map();
      all.forEach(c => (c.relationships || []).forEach(r => {
        if (!r.charId || r.charId === c.id || !byAll.has(r.charId)) return;
        if (!scopeIds.has(c.id) && !scopeIds.has(r.charId)) return;
        if (!visible(c.id) || !visible(r.charId)) return;
        const [a, b] = [c.id, r.charId].sort(), key = a + "|" + b;
        if (!pairs.has(key)) pairs.set(key, { a, b, items: [] });
        pairs.get(key).items.push({ from: c.id, type: clean(r.type) });
      }));
      pairs.forEach(pr => { pr.cat = catOf(pr.items.map(i => i.type).join(" ")); });
      stat.catCounts = {}; CATS.forEach(c => { stat.catCounts[c.key] = 0; });
      pairs.forEach(pr => { stat.catCounts[pr.cat.key]++; });
      stat.pairs = pairs.size;
      const linked = new Set();
      pairs.forEach(pr => { linked.add(pr.a); linked.add(pr.b); });
      stat.isolated = inScope.filter(c => !linked.has(c.id)).length;

      const list = [...pairs.values()].filter(pr => W.cats.has(pr.cat.key));
      const used = new Set();
      list.forEach(pr => { used.add(pr.a); used.add(pr.b); });
      const ids = new Set(used);
      if (!W.hideIso) inScope.forEach(c => ids.add(c.id));

      byId.clear();
      const chosen = [...ids].map(id => byAll.get(id)).filter(Boolean);
      const total = chosen.length;
      nodes = chosen.map((c, i) => {
        const cached = posCache.get(c.id);
        const ang = (i / Math.max(1, total)) * Math.PI * 2;
        const rad = 140 + Math.sqrt(total) * 45;
        const outside = !scopeIds.has(c.id);
        const n = {
          id: c.id, c, name: c.name || "Unnamed", mini: !!c.mini, outside,
          img: avatarOf(c), color: outside ? "var(--ink-light)" : fandomColor(fandomOf(c)),
          x: cached ? cached.x : Math.cos(ang) * rad, y: cached ? cached.y : Math.sin(ang) * rad,
          vx: 0, vy: 0, fx: 0, fy: 0, pinned: false, deg: 0, r: 20, fresh: !cached,
        };
        byId.set(n.id, n);
        return n;
      });
      edges = list.map(pr => {
        const a = byId.get(pr.a), b = byId.get(pr.b);
        if (!a || !b) return null;
        a.deg++; b.deg++;
        const types = [...new Set(pr.items.map(i => i.type).filter(Boolean))];
        return { a, b, cat: pr.cat, items: pr.items, label: types.join(" / ").slice(0, 44) };
      }).filter(Boolean);
      nodes.forEach(n => { n.r = (n.mini || n.outside ? 14 : 20) + Math.min(n.deg, 10) * 1.8; });
      if (W.selected && !byId.has(W.selected)) W.selected = null;
    }

    const REPEL = 14000, LINK = 120, SPRING = 0.035, GRAVITY = 0.012;
    function step(maxMove) {
      const N = nodes, n = N.length;
      for (let i = 0; i < n; i++) { N[i].fx = 0; N[i].fy = 0; }
      for (let i = 0; i < n; i++) {
        const a = N[i];
        for (let j = i + 1; j < n; j++) {
          const b = N[j];
          let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
          if (d2 < 1) { dx = ((i * 7919 + j) % 13 - 6) / 6 + 0.3; dy = ((j * 104729 + i) % 11 - 5) / 5 + 0.3; d2 = dx * dx + dy * dy; }
          const d = Math.sqrt(d2);
          let f = REPEL / d2;
          const min = a.r + b.r + 36;
          if (d < min) f += (min - d) * 0.6;
          const fx = dx / d * f, fy = dy / d * f;
          a.fx += fx; a.fy += fy; b.fx -= fx; b.fy -= fy;
        }
      }
      for (const e of edges) {
        const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = (d - (LINK + e.a.r + e.b.r)) * SPRING, fx = dx / d * f, fy = dy / d * f;
        e.a.fx += fx; e.a.fy += fy; e.b.fx -= fx; e.b.fy -= fy;
      }
      for (let i = 0; i < n; i++) {
        const a = N[i];
        a.fx -= a.x * GRAVITY; a.fy -= a.y * GRAVITY;
        if (a.pinned) { a.vx = a.vy = 0; continue; }
        a.vx = (a.vx + a.fx) * 0.6; a.vy = (a.vy + a.fy) * 0.6;
        const sp = Math.sqrt(a.vx * a.vx + a.vy * a.vy);
        if (sp > maxMove) { a.vx *= maxMove / sp; a.vy *= maxMove / sp; }
        a.x += a.vx; a.y += a.vy;
      }
    }
    const savePositions = () => nodes.forEach(n => posCache.set(n.id, { x: n.x, y: n.y }));
    function prerun() {
      const iter = nodes.length > 250 ? 150 : nodes.length ? (nodes.every(n => !n.fresh) ? 90 : 320) : 0;
      for (let t = 0; t < iter; t++) step(60 * (1 - t / iter) + 1.5);
    }
    function reheat(t) { temp = Math.max(temp, t); if (!raf) raf = requestAnimationFrame(loop); }
    function loop() {
      raf = null;
      if (temp < 1.2) { savePositions(); return; }
      step(temp); temp *= 0.965; place();
      raf = requestAnimationFrame(loop);
    }

    function draw() {
      svg.innerHTML = "";
      gEdges = svgEl("g"); gNodes = svgEl("g");
      svg.append(gEdges, gNodes);
      edges.forEach(e => {
        const g = svgEl("g", { class: "web-edge" });
        const line = svgEl("line", { class: "web-edge-line", stroke: e.cat.color });
        const hit = svgEl("line", { class: "web-edge-hit" });
        const tip = svgEl("title");
        tip.textContent = `${e.a.name} ↔ ${e.b.name}` + e.items.map(i => i.type ? `\n${i.from === e.a.id ? e.a.name : e.b.name}: ${i.type}` : "").join("");
        hit.appendChild(tip);
        const text = svgEl("text", { class: "web-elabel" });
        text.textContent = e.label;
        g.append(line, hit, text);
        gEdges.appendChild(g);
        e.g = g; e.line = line; e.hit = hit; e.text = text;
      });
      nodes.forEach((n, i) => {
        const g = svgEl("g", { class: "web-node" + (n.mini ? " mini" : "") + (n.outside ? " outside" : ""), "data-id": n.id });
        const tip = svgEl("title");
        tip.textContent = n.name + (n.outside ? ` — ${fandomOf(n.c)} (outside)` : "") + (n.mini ? " (mini profile)" : "");
        const ring = svgEl("circle", { class: "web-ring", r: n.r, stroke: n.color });
        const init = svgEl("text", { class: "web-initial", "font-size": Math.round(n.r * 0.95) });
        init.textContent = (n.name[0] || "?").toUpperCase();
        g.append(tip, ring, init);
        if (n.img) {
          const cid = "fwc" + i, cp = svgEl("clipPath", { id: cid });
          cp.appendChild(svgEl("circle", { r: n.r - 1.5 }));
          g.append(cp, svgEl("image", { href: n.img, x: -n.r, y: -n.r, width: n.r * 2, height: n.r * 2, preserveAspectRatio: "xMidYMid slice", "clip-path": `url(#${cid})` }));
        }
        const label = svgEl("text", { class: "web-label", y: n.r + 14 });
        wrapTreeLabel(n.name, 16).forEach((line, li) => {
          const ts = svgEl("tspan", { x: 0, dy: li ? 12 : 0 });
          ts.textContent = line; label.appendChild(ts);
        });
        g.appendChild(label);
        gNodes.appendChild(g);
        n.g = g;
      });
    }
    function place() {
      nodes.forEach(n => n.g && n.g.setAttribute("transform", `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`));
      edges.forEach(e => {
        const x1 = e.a.x.toFixed(1), y1 = e.a.y.toFixed(1), x2 = e.b.x.toFixed(1), y2 = e.b.y.toFixed(1);
        [e.line, e.hit].forEach(l => { l.setAttribute("x1", x1); l.setAttribute("y1", y1); l.setAttribute("x2", x2); l.setAttribute("y2", y2); });
        e.text.setAttribute("x", ((e.a.x + e.b.x) / 2).toFixed(1));
        e.text.setAttribute("y", ((e.a.y + e.b.y) / 2 - 5).toFixed(1));
      });
    }
    function highlight() {
      const focus = W.hover || W.selected;
      let near = null;
      if (focus) { near = new Set([focus]); edges.forEach(e => { if (e.a.id === focus) near.add(e.b.id); else if (e.b.id === focus) near.add(e.a.id); }); }
      const hits = W.q ? new Set(nodes.filter(n => searchMatch(n.c, W.q)).map(n => n.id)) : null;
      nodes.forEach(n => {
        n.g.classList.toggle("dim", !!((near && !near.has(n.id)) || (hits && !hits.has(n.id))));
        n.g.classList.toggle("sel", n.id === W.selected);
        n.g.classList.toggle("hot", n.id === focus);
      });
      edges.forEach(e => {
        const inc = !!focus && (e.a.id === focus || e.b.id === focus);
        e.g.classList.toggle("active", inc);
        e.g.classList.toggle("dim", (!!focus && !inc) || !!(hits && !(hits.has(e.a.id) && hits.has(e.b.id))));
      });
    }

    function select(id) { W.selected = id; highlight(); sidePanel(); }
    function sidePanel() {
      const sel = W.selected && byId.get(W.selected);
      if (sel) {
        const inc = edges.filter(e => e.a === sel || e.b === sel);
        const rows = inc.map(e => {
          const other = e.a === sel ? e.b : e.a;
          return `<button type="button" class="web-link-row" data-id="${escHtml(other.id)}"><span class="web-swatch" style="background:${e.cat.color}"></span>
            <span>${escHtml(other.name)}</span><span class="web-link-type">${escHtml(e.label || "—")}</span></button>`;
        }).join("");
        const open = sel.mini
          ? `<button type="button" class="web-open" data-mini="${escHtml(sel.id)}">View mini profile</button>`
          : `<a class="web-open" href="character.html?id=${encodeURIComponent(sel.id)}">Open profile →</a>`;
        panel.innerHTML = `<button type="button" class="web-back" id="fw-back">← Back to overview</button>
          <h2>${escHtml(sel.name)}</h2><div class="web-sub">${escHtml(fandomOf(sel.c))}${sel.mini ? " · mini profile" : ""}${sel.outside ? " · outside" : ""}</div>
          <h3>Connections (${inc.length})</h3><div class="web-links">${rows || `<span class="web-stat">No visible connections with the current filters.</span>`}</div>${open}`;
        return;
      }
      const legend = CATS.map(c => `<label><input type="checkbox" data-cat="${c.key}" ${W.cats.has(c.key) ? "checked" : ""} />
        <span class="web-swatch" style="background:${c.color}"></span>${c.label}<span class="web-count">${stat.catCounts[c.key] || 0}</span></label>`).join("");
      const iso = stat.isolated ? `<div class="web-stat">${plural(stat.isolated, "character")} in ${escHtml(scopeLabel())} ${stat.isolated === 1 ? "has" : "have"} no relationships yet${W.hideIso ? " (hidden)" : ""}.</div>` : "";
      panel.innerHTML = `<h2>Relationship net</h2>
        <div class="web-stat">${plural(nodes.length, "character")} · ${plural(edges.length, "connection")}</div>${iso}
        <h3>Connection types</h3><div class="web-legend">${legend}</div>
        <div class="web-stat" style="font-size:.72rem;color:var(--ink-light)">Colours are guessed from the relationship type text. Dashed circles are mini profiles or people outside ${scope ? "the subgroup" : "the fandom"}.</div>`;
    }

    const pz = PanZoom(svg, {
      getBounds: () => {
        if (!nodes.length) return null;
        let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
        nodes.forEach(n => { a = Math.min(a, n.x - n.r); b = Math.max(b, n.x + n.r); c = Math.min(c, n.y - n.r); d = Math.max(d, n.y + n.r + 42); });
        return { x: a - 50, y: c - 40, w: b - a + 100, h: d - c + 70 };
      },
      find: e => { const el = e.target.closest(".web-node"); return el ? byId.get(el.getAttribute("data-id")) || null : null; },
      move: (n, dx, dy) => { n.pinned = true; n.x += dx; n.y += dy; n.vx = n.vy = 0; reheat(10); place(); },
      release: (n, moved) => { n.pinned = false; if (moved) savePositions(); },
      click: n => { if (n) select(W.selected === n.id ? null : n.id); else if (W.selected) select(null); },
    });
    activePZ.web = pz;
    zoomButtons(p, pz);

    svg.addEventListener("dblclick", e => {
      const el = e.target.closest(".web-node"), n = el && byId.get(el.getAttribute("data-id"));
      if (n && !n.mini) location.href = `character.html?id=${encodeURIComponent(n.id)}`;
    });
    svg.addEventListener("mouseover", e => {
      const el = e.target.closest(".web-node"), id = el ? el.getAttribute("data-id") : null;
      if (id !== W.hover) { W.hover = id; highlight(); }
    });
    svg.addEventListener("mouseleave", () => { if (W.hover) { W.hover = null; highlight(); } });

    panel.addEventListener("click", e => {
      if (e.target.closest("#fw-back")) { select(null); return; }
      const row = e.target.closest(".web-link-row");
      if (row) { const id = row.getAttribute("data-id"), n = byId.get(id); select(id); if (n) pz.centerOn(n.x, n.y); return; }
      const mini = e.target.closest("[data-mini]");
      if (mini) { const c = all.find(x => x.id === mini.getAttribute("data-mini")); if (c) openMiniProfile(c.id, c.name, null); }
    });
    panel.addEventListener("change", e => {
      const cb = e.target.closest("input[data-cat]");
      if (!cb) return;
      if (cb.checked) W.cats.add(cb.dataset.cat); else W.cats.delete(cb.dataset.cat);
      rebuild();
    });

    function rebuild() {
      if (raf) { cancelAnimationFrame(raf); raf = null; }
      temp = 0;
      build();
      if (!nodes.length) {
        svg.innerHTML = "";
        emptyEl.style.display = "flex";
        emptyEl.textContent = !stat.pairs
          ? `No relationships between characters of ${scopeLabel()} yet. Add some in a character’s “Relationships” tab and they appear here.`
          : "Nothing matches the current filters.";
        pz.fit(); sidePanel();
        return;
      }
      emptyEl.style.display = "none";
      prerun();
      nodes.forEach(n => { n.fresh = false; });
      savePositions(); draw(); place();
      if (!pz.touched || !pz.view) pz.fit(); else pz.apply();
      highlight(); sidePanel();
    }

    $("#fw-iso").addEventListener("change", e => { W.hideIso = e.target.checked; rebuild(); });
    $("#fw-minis").addEventListener("change", e => { W.minis = e.target.checked; rebuild(); });
    $("#fw-out").addEventListener("change", e => { W.outside = e.target.checked; rebuild(); });
    $("#fw-relayout").addEventListener("click", () => { posCache.clear(); rebuild(); });
    const search = $("#fw-search");
    search.value = W.q;
    search.addEventListener("input", () => { W.q = search.value.trim().toLowerCase(); highlight(); });
    search.addEventListener("keydown", e => {
      if (e.key !== "Enter" || !W.q) return;
      const hit = nodes.find(n => searchMatch(n.c, W.q));
      if (hit) { select(hit.id); pz.centerOn(hit.x, hit.y); }
    });
    rebuild();
  }

  // ══════════════════════════════════════════════════════════════════════
  // MERGED FAMILY TREE TAB
  // Every in-scope character's effective tree (own tree + what other profiles say about them)
  // is merged into one map. Shared relatives are the same node, so nothing is drawn twice;
  // families that aren't connected sit side by side, each with a small caption.
  // ══════════════════════════════════════════════════════════════════════
  function renderTree() {
    const p = $("#fp-tree");
    if (!inScope.length) { p.innerHTML = emptyMsg(); return; }
    const byId = new Map(all.map(c => [c.id, c]));
    const ROLES = ["parents", "partners", "children"];
    const map = {};
    const ensure = id => map[id] || (map[id] = { parents: [], partners: [], children: [] });
    const loners = [];

    inScope.forEach(c => {
      let eff = {};
      try { eff = buildEffectiveTree(c, all).map; } catch (err) { console.error(err); }
      const reach = eff[c.id] ? treeReach(eff, c.id, new Set()) : new Set();
      if (reach.size < 2) { loners.push(c); return; }
      reach.forEach(id => {
        const nd = eff[id], m = ensure(id);
        ROLES.forEach(r => nd[r].forEach(x => { if (reach.has(x) && !m[r].includes(x)) m[r].push(x); }));
      });
    });

    // connected pieces of the merged map
    const seen = new Set(), comps = [];
    Object.keys(map).forEach(id => {
      if (seen.has(id)) return;
      const ids = [...treeReach(map, id, new Set())];
      ids.forEach(x => seen.add(x));
      const sub = {};
      ids.forEach(x => { sub[x] = map[x]; });
      const mem = ids.map(x => byId.get(x)).filter(c => c && scopeIds.has(c.id)).sort(byName);
      comps.push({ ids, map: sub, members: mem, focal: (mem[0] || { id: ids[0] }).id });
    });
    comps.sort((a, b) => b.members.length - a.members.length || ((a.members[0] || {}).name || "").localeCompare((b.members[0] || {}).name || ""));

    const lonerNote = loners.length
      ? `<p class="ft-note">No family tree yet: ${loners.map(charLink).join(", ")}. Add relatives on a character’s Family Tree tab and they appear here.</p>` : "";
    if (!comps.length) {
      p.innerHTML = `<p class="fandom-empty">None of the characters in ${escHtml(scopeLabel())} has a family tree yet. Open a character, go to its Family Tree tab, turn on Edit mode and add relatives.</p>${lonerNote}`;
      return;
    }

    const R = T.NODE_R, LINE = 15, HEAD = 40, GAP = 70;
    let clip = 0;
    const laid = comps.map(cm => {
      const L = layoutFamilyTree(cm.map, cm.focal);
      let maxX = 0, maxY = 0;
      L.pos.forEach(q => { maxX = Math.max(maxX, q.x); maxY = Math.max(maxY, q.y); });
      return { cm, L, w: maxX + 2 * R + 80, h: maxY + R + 90 + HEAD };
    });
    // shelf-pack the families into rows so many small trees don't become one endless strip
    const area = laid.reduce((s, c) => s + c.w * c.h, 0);
    const rowMax = Math.max(Math.max(...laid.map(c => c.w)), Math.sqrt(area) * 1.7);
    let x = 0, y = 0, rowH = 0, right = 0;
    laid.forEach(c => {
      if (x > 0 && x + c.w > rowMax) { x = 0; y += rowH + GAP; rowH = 0; }
      c.ox = x; c.oy = y;
      x += c.w + GAP; rowH = Math.max(rowH, c.h);
      right = Math.max(right, c.ox + c.w);
    });
    const bounds = { x: 0, y: 0, w: right, h: y + rowH };

    let defs = `<defs><filter id="ft-desat"><feColorMatrix type="saturate" values="0"/></filter>`, conns = "", nodes_ = "", anyDead = false, anyOut = false;

    laid.forEach(({ cm, L, ox, oy }) => {
      const EMPTY = { parents: [], partners: [], children: [] };
      const get = n => cm.map[n] || EMPTY;
      const pos = new Map();
      L.pos.forEach((q, id) => pos.set(id, { x: ox + 40 + R + q.x, y: oy + HEAD + q.y }));
      const { gen, unitOf } = L;

      // caption
      const names = cm.members.map(c => c.name || "Unnamed");
      const cap = names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
      nodes_ += `<text class="ft-title" x="${ox + 40}" y="${oy + 24}">${escHtml(cap)}</text>`;

      const heart = (hx, hy) => `<text x="${hx}" y="${hy}" text-anchor="middle" font-size="13" font-family="serif" fill="var(--ink-light)">♥</text>`;
      const done2 = new Set();
      pos.forEach((q, id) => get(id).partners.forEach(other => {
        const o = pos.get(other);
        if (!o || q.y !== o.y) return;
        const k = [id, other].sort().join("|||");
        if (done2.has(k)) return;
        done2.add(k);
        const [l, r] = q.x <= o.x ? [q, o] : [o, q];
        const ua = unitOf.get(id), ub = unitOf.get(other);
        if (ua && ub && ua.u === ub.u && Math.abs(ua.i - ub.i) === 1) {
          conns += `<line x1="${l.x + R}" y1="${l.y}" x2="${r.x - R}" y2="${r.y}" class="ft-conn-partner"/>` + heart((l.x + r.x) / 2, l.y - 7);
        } else {
          const top = l.y - R;
          conns += `<path d="M${l.x} ${top} C${l.x} ${top - 44},${r.x} ${top - 44},${r.x} ${top}" class="ft-conn-partner"/>` + heart((l.x + r.x) / 2, top - 30);
        }
      }));

      const groups = new Map();
      pos.forEach((_, child) => {
        const ps = get(child).parents.filter(pp => pos.has(pp) && gen.get(pp) === gen.get(child) - 1);
        if (!ps.length) return;
        ps.sort((a, b) => pos.get(a).x - pos.get(b).x);
        const key = ps.join("|||");
        if (!groups.has(key)) groups.set(key, { parents: ps, children: [] });
        groups.get(key).children.push(child);
      });
      const stagger = new Map();
      groups.forEach(gr => {
        const pPos = gr.parents.map(id => pos.get(id));
        const py = pPos[0].y, cy = pos.get(gr.children[0]).y;
        const idx = stagger.get(py) || 0;
        stagger.set(py, idx + 1);
        const busY = cy - R - 22 - (idx % 3) * 8;
        const ua = gr.parents.length === 2 ? unitOf.get(gr.parents[0]) : null;
        const ub = gr.parents.length === 2 ? unitOf.get(gr.parents[1]) : null;
        const couple = ua && ub && ua.u === ub.u && Math.abs(ua.i - ub.i) === 1 && get(gr.parents[0]).partners.includes(gr.parents[1]);
        const xs = gr.children.map(c => pos.get(c).x);
        if (couple) {
          const mx = (pPos[0].x + pPos[1].x) / 2;
          conns += `<line x1="${mx}" y1="${py}" x2="${mx}" y2="${busY}" class="ft-conn"/>`;
          xs.push(mx);
        } else {
          pPos.forEach(pp => { conns += `<line x1="${pp.x}" y1="${py + R}" x2="${pp.x}" y2="${busY}" class="ft-conn"/>`; xs.push(pp.x); });
        }
        const a = Math.min(...xs), b = Math.max(...xs);
        if (b > a) conns += `<line x1="${a}" y1="${busY}" x2="${b}" y2="${busY}" class="ft-conn"/>`;
        gr.children.forEach(c => { const cp = pos.get(c); conns += `<line x1="${cp.x}" y1="${busY}" x2="${cp.x}" y2="${cp.y - R}" class="ft-conn"/>`; });
      });

      pos.forEach((q, id) => {
        const c = byId.get(id) || { name: "(deleted character)" };
        const name = c.name || "Unnamed", dead = !!c.deceased, out = !scopeIds.has(id);
        if (dead) anyDead = true;
        if (out) anyOut = true;
        const img = c.titleImage || c.refImage || "", cid = `ftc${++clip}`;
        defs += `<clipPath id="${cid}"><circle cx="${q.x}" cy="${q.y}" r="${R}"/></clipPath>`;
        const imgEl = img
          ? `<image href="${escHtml(img)}" x="${q.x - R}" y="${q.y - R}" width="${R * 2}" height="${R * 2}" clip-path="url(#${cid})" preserveAspectRatio="xMidYMid slice"${dead ? ` filter="url(#ft-desat)" opacity="0.6"` : ""}/>`
          : `<text x="${q.x}" y="${q.y}" text-anchor="middle" dominant-baseline="central" font-family="Cormorant Garamond,serif" font-size="${Math.round(R * 0.85)}" fill="var(--ink-light)"${dead ? ` opacity="0.6"` : ""}>${escHtml((name[0] || "?").toUpperCase())}</text>`;
        const ring = out ? `stroke="var(--ink-light)" stroke-width="1.5" stroke-dasharray="5 4"` : `stroke="var(--ink)" stroke-width="2"`;
        const lines = wrapTreeLabel(dead ? `† ${name}` : name, T.LABEL_MAX);
        const tspans = lines.map((ln, i) => `<tspan x="${q.x}" dy="${i === 0 ? 0 : LINE}">${escHtml(ln)}</tspan>`).join("");
        const tgt = c.id ? (c.mini ? `data-person-id="${escHtml(id)}"` : `data-href="character.html?id=${encodeURIComponent(id)}"`) : "";
        const tip = `<title>${escHtml(name + (dead ? " (deceased)" : "") + (out ? ` — not in ${scope ? "this subgroup" : "this fandom"}` : ""))}</title>`;
        nodes_ += `<g class="ft-node${out ? " ft-node--out" : ""}" ${tgt}>${tip}
          <circle cx="${q.x}" cy="${q.y}" r="${R}" fill="${dead ? "var(--surface)" : "var(--card)"}" ${ring}/>${imgEl}
          <text x="${q.x}" y="${q.y + R + 16}" text-anchor="middle" font-family="DM Sans,sans-serif" font-size="12" font-weight="${out ? 400 : 500}"
            fill="${dead || out ? "var(--ink-light)" : "var(--ink)"}" stroke="var(--surface)" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${tspans}</text></g>`;
      });
    });
    defs += `</defs>`;

    const people = new Set(laid.flatMap(c => c.cm.ids)).size;
    const legend = [
      anyOut ? `<span>Dashed circle = not in ${scope ? "this subgroup" : "this fandom"} (a relative from elsewhere)</span>` : "",
      anyDead ? `<span>† greyed out = deceased</span>` : "",
      `<span>Drag to pan · Ctrl + scroll or pinch to zoom · click someone to open them</span>`,
    ].filter(Boolean).join("");
    p.innerHTML = `
      <div class="web-canvas-wrap fandom-canvas"><svg id="ft-svg" class="web-svg" xmlns="${NS}"></svg>${zoomHtml}</div>
      <p class="ft-note">${plural(laid.length, "family tree")} · ${plural(people, "person")} in total. Relatives shared by several characters are drawn once.</p>
      <div class="ft-legend">${legend}</div>${lonerNote}`;

    const svg = $("#ft-svg");
    svg.innerHTML = defs + conns + nodes_;
    const pz = PanZoom(svg, {
      ctrlWheel: true,
      getBounds: () => ({ x: bounds.x - 20, y: bounds.y - 10, w: bounds.w + 40, h: bounds.h + 30 }),
      find: e => e.target.closest(".ft-node"),
      click: el => {
        if (!el) return;
        const href = el.getAttribute("data-href"), pid = el.getAttribute("data-person-id");
        if (href) location.href = href; else if (pid) openPersonById(pid, null);
      },
    });
    activePZ.tree = pz;
    zoomButtons(p, pz);
    pz.fit(T.MIN_VIEW_W);
  }

  // ══════════════════════════════════════════════════════════════════════
  // FANDOM GALLERY TAB
  // A picture shows up when two or more characters IN SCOPE are on it — the owner of the gallery
  // plus everybody tagged. The same image listed on several galleries is shown once.
  // ══════════════════════════════════════════════════════════════════════
  let galFilter = "";

  function renderGallery() {
    const p = $("#fp-gallery");
    if (!inScope.length) { p.innerHTML = emptyMsg(); return; }
    const byId = new Map(all.map(c => [c.id, c]));
    const m = new Map();
    all.forEach(owner => (owner.gallery || []).forEach(g => {
      const src = clean(g.src);
      if (!src) return;
      let e = m.get(src);
      if (!e) { e = { src, caption: "", year: "", ids: new Set() }; m.set(src, e); }
      e.ids.add(owner.id);
      (g.characterIds || []).forEach(id => e.ids.add(id));
      if (!e.caption && clean(g.caption)) e.caption = clean(g.caption);
      if (!e.year && clean(g.year)) e.year = clean(g.year);
    }));
    const all2 = [...m.values()].map(e => {
      const ids = [...e.ids].filter(id => byId.has(id));
      return { ...e, ids, inS: ids.filter(id => scopeIds.has(id)) };
    }).filter(e => e.inS.length >= 2);

    const featuring = new Map();
    all2.forEach(e => e.inS.forEach(id => featuring.set(id, byId.get(id))));
    if (galFilter && !featuring.has(galFilter)) galFilter = "";
    const items = all2.filter(e => !galFilter || e.inS.includes(galFilter))
      .sort((a, b) => (parseInt(b.year) || 0) - (parseInt(a.year) || 0) || a.caption.localeCompare(b.caption))
      .map(e => ({
        src: e.src, caption: e.caption, year: e.year,
        _fromChar: e.inS.map(id => byId.get(id).name || "Unnamed").join(", "),
        _ids: e.ids, _inS: new Set(e.inS),
      }));

    const opts = [...featuring.values()].sort(byName)
      .map(c => `<option value="${escHtml(c.id)}"${c.id === galFilter ? " selected" : ""}>${escHtml(c.name || "Unnamed")}</option>`).join("");
    p.innerHTML = `
      <div class="fandom-gal-head">
        <span>Pictures with two or more characters from ${escHtml(scopeLabel())}.</span>
        ${featuring.size ? `<label>Featuring <select id="fg-who"><option value="">Anyone</option>${opts}</select></label>` : ""}
        <span class="fandom-gal-count">${plural(items.length, "picture")}</span>
      </div>
      <div class="gallery-grid" id="fg-grid"></div>`;

    const empty = all2.length
      ? "No pictures match this filter."
      : `No pictures yet with two or more characters from ${scopeLabel()}. Tag characters on a gallery image (the “Characters” column of the gallery editor) and the picture shows up here by itself.`;
    renderMasonry($("#fg-grid"), items, empty, item => {
      const ids = [...item._ids].map(id => byId.get(id)).sort((a, b) => (item._inS.has(b.id) - item._inS.has(a.id)) || byName(a, b));
      const who = ids.map(c => item._inS.has(c.id) ? charLink(c) : `<span class="out">${escHtml(c.name || "Unnamed")}</span>`).join(", ");
      return `<div class="gallery-meta"><span class="gallery-caption">${escHtml(item.caption || "")}</span>
          <div class="gallery-meta-right">${item.year ? `<span class="gallery-year">${escHtml(item.year)}</span>` : ""}</div></div>
        <div class="fandom-gal-who">${who}</div>`;
    });
    const sel = $("#fg-who");
    if (sel) sel.addEventListener("change", () => { galFilter = sel.value; renderGallery(); });
  }

  // ══════════════════════════════════════════════════════════════════════
  // FANDOM TIMELINE TAB
  // One merged, read-only timeline of every character in scope.
  // A character's timeline is stored relative to their own "Now" ("3 years earlier"), so a
  // point only gets a place on the shared axis when that character's Now has a year set
  // (Timeline tab → Now → Edit). Characters without a Now year are listed underneath instead.
  // Months / days / fractional points are placed fractionally and marked "c. <year>".
  // ══════════════════════════════════════════════════════════════════════
  const FT_UNIT_DAYS = { days: 1, months: 30.4375, years: 365.25 };
  const FT_UNIT_NAME = { days: ["day", "days"], months: ["month", "months"], years: ["year", "years"] };
  const FT_NOTE_CHARS = 260;
  const FT_NOTE_LINES = 4;
  const ftHidden = new Set();      // character ids switched off with the chips
  const ftOpen = new Set();        // entry keys that are unfolded
  const ftNotes = new Set();       // entry keys whose note is shown in full

  const ftNum = n => { const x = Number(n); return Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100); };
  function ftAuto(p) {
    const x = Number(p.n) || 0, nm = FT_UNIT_NAME[p.unit] || FT_UNIT_NAME.years;
    return `${ftNum(x)} ${x === 1 ? nm[0] : nm[1]} ${p.dir === "future" ? "later" : "earlier"}`;
  }
  const ftSign = p => (p.dir === "future" ? 1 : -1);
  const ftOffset = p => ftSign(p) * (Number(p.n) || 0) * (FT_UNIT_DAYS[p.unit] || 365.25) / 365.25;   // in years
  const ftWholeYears = p => p.unit === "years" && Number.isInteger(Number(p.n));
  const ftNowYear = c => { const y = clean(c.timelineNow && c.timelineNow.year); return /^-?\d+$/.test(y) ? parseInt(y, 10) : null; };
  const ftPoints = c => (Array.isArray(c.timeline) ? c.timeline : []).filter(p => p && typeof p === "object" && p.id);
  const ftRelKey = p => ftSign(p) * (Number(p.n) || 0) * (FT_UNIT_DAYS[p.unit] || 365.25);

  // What a point shows. "Now" is the saved Now data if it has been edited, otherwise the profile itself.
  function ftEntry(c, p, y0) {
    const now = !p;
    const src = now ? (c.timelineNow && c.timelineNow.data) : p;
    const d = src
      ? { name: src.name, pronouns: src.pronouns, age: src.age, image: src.image, note: src.note }
      : { name: c.name, pronouns: c.pronouns, age: c.age, image: c.refImage || c.titleImage, note: c.overview };
    const exact = now || ftWholeYears(p);
    const y = now ? y0 : exact ? y0 + ftSign(p) * Number(p.n) : y0 + ftOffset(p);
    return {
      c, now, exact, y,
      key: c.id + ":" + (now ? "now" : p.id),
      title: now ? "Now" : (clean(p.label) || ftAuto(p)),
      rel: now || !clean(p.label) ? "" : ftAuto(p),
      d: { name: clean(d.name), pronouns: clean(d.pronouns), age: clean(d.age), image: clean(d.image), note: clean(d.note) },
    };
  }

  function ftBuild() {
    const dated = [], undated = [];
    inScope.forEach(c => {
      const pts = ftPoints(c), y0 = ftNowYear(c);
      if (y0 === null) { if (pts.length) undated.push({ c, pts: pts.slice().sort((a, b) => ftRelKey(a) - ftRelKey(b)) }); return; }
      dated.push(ftEntry(c, null, y0));
      pts.forEach(p => dated.push(ftEntry(c, p, y0)));
    });
    return { dated, undated };
  }

  function ftNoteHtml(key, text) {
    if (!text) return "";
    const long = text.length > FT_NOTE_CHARS || text.split("\n").length > FT_NOTE_LINES;
    const open = ftNotes.has(key);
    return `<div class="ft-note-wrap${long && !open ? " is-clamped" : ""}">
      <div class="ft-note">${escHtml(text)}</div>
      ${long ? `<button type="button" class="ft-note-toggle" data-ft-note="${escHtml(key)}">${open ? "Show less" : "Read more"}</button>` : ""}
    </div>`;
  }

  function ftEntryHtml(e, hue) {
    const c = e.c, d = e.d, open = ftOpen.has(e.key);
    const img = avatarOf(c);
    const av = img
      ? `<img class="ft-av" src="${escHtml(img)}" alt="" loading="lazy" />`
      : `<span class="ft-av ft-av-ph">${escHtml(((c.name || "?")[0] || "?").toUpperCase())}</span>`;
    const sub = [e.rel, e.exact ? "" : `c. ${Math.floor(e.y)}`, d.age ? `Age ${d.age}` : ""].filter(Boolean).join(" · ");
    const rows = [["Name then", d.name && d.name !== clean(c.name) ? d.name : ""], ["Pronouns", d.pronouns], ["Age", d.age]].filter(r => r[1]);
    const body = open ? `<div class="ft-body">
        ${d.image ? `<img class="ft-img" src="${escHtml(d.image)}" alt="" loading="lazy" />` : ""}
        <div class="ft-text">
          ${rows.length ? `<table class="char-table tl-info-table">${rows.map(r => `<tr><td>${r[0]}</td><td>${escHtml(r[1])}</td></tr>`).join("")}</table>` : ""}
          ${ftNoteHtml(e.key, d.note)}
          ${!rows.length && !d.note && !d.image ? `<p class="ft-empty-body">Nothing filled in for this point yet.</p>` : ""}
          <a class="ft-open" href="character.html?id=${encodeURIComponent(c.id)}">Open ${escHtml(c.name || "character")}’s page →</a>
        </div>
      </div>` : "";
    return `<li class="ft-entry${e.now ? " ft-entry--now" : ""}${open ? " is-open" : ""}" style="--c:hsl(${hue} 48% 52%)">
      <div class="ft-head" data-ft-toggle="${escHtml(e.key)}" role="button" tabindex="0" aria-expanded="${open}">
        <span class="ft-chev" aria-hidden="true">▸</span>
        ${av}
        <span class="ft-titles">
          <span class="ft-line"><a class="ft-name" href="character.html?id=${encodeURIComponent(c.id)}">${escHtml(c.name || "Unnamed")}</a><span class="ft-title">${escHtml(e.title)}</span></span>
          ${sub ? `<span class="ft-sub">${escHtml(sub)}</span>` : ""}
        </span>
      </div>
      ${body}
    </li>`;
  }

  function renderTimeline() {
    const p = $("#fp-timeline");
    if (!inScope.length) { p.innerHTML = emptyMsg(); return; }
    const { dated, undated } = ftBuild();
    const hue = new Map(inScope.map((c, i) => [c.id, Math.round((i * 137.508) % 360)]));

    if (!dated.length && !undated.length) {
      p.innerHTML = `<p class="fandom-empty">Nobody in ${escHtml(scopeLabel())} has a timeline yet. Add points on a character’s Timeline tab.</p>`;
      return;
    }

    // chips: only characters that can be placed on the axis
    const placed = new Map();
    dated.forEach(e => placed.set(e.c.id, (placed.get(e.c.id) || 0) + 1));
    const chips = inScope.filter(c => placed.has(c.id)).map(c => {
      const off = ftHidden.has(c.id);
      return `<button type="button" class="ft-chip${off ? " is-off" : ""}" style="--c:hsl(${hue.get(c.id)} 48% 52%)" data-ft-char="${escHtml(c.id)}" aria-pressed="${!off}" title="${off ? "Show" : "Hide"} ${escHtml(c.name || "Unnamed")}">
        <span class="ft-dot"></span>${escHtml(c.name || "Unnamed")}<span class="ft-chip-n">${placed.get(c.id)}</span></button>`;
    }).join("");

    const shown = dated.filter(e => !ftHidden.has(e.c.id));
    const groups = new Map();
    shown.forEach(e => { const k = Math.floor(e.y); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); });
    const years = [...groups.keys()].sort((a, b) => a - b);
    years.forEach(k => groups.get(k).sort((a, b) => a.y - b.y || byName(a.c, b.c)));

    const span = shown.length ? `${Math.floor(Math.min(...shown.map(e => e.y)))} – ${Math.floor(Math.max(...shown.map(e => e.y)))}` : "";
    const summary = shown.length
      ? `${plural(shown.length, "entry")} from ${plural(new Set(shown.map(e => e.c.id)).size, "character")}${years.length > 1 ? `, spanning ${span}` : ""}.`
      : (dated.length ? "Every character is switched off — turn one back on above." : "");

    const list = years.length ? `<ol class="ft-list">${years.map(k => `<li class="ft-year">
        <div class="ft-year-label">${k}</div>
        <ul class="ft-entries">${groups.get(k).map(e => ftEntryHtml(e, hue.get(e.c.id))).join("")}</ul>
      </li>`).join("")}</ol>` : "";

    const noYear = undated.length ? `<details class="ft-undated">
        <summary>${plural(undated.length, "character")} can’t be placed on the timeline</summary>
        <p class="ft-undated-note">Their points are relative to “Now”, and Now has no year yet. Open their Timeline tab → <b>Now → Edit</b> and enter a year to bring them in.</p>
        <ul>${undated.map(u => `<li>${charLink(u.c)} <span class="ft-undated-pts">${escHtml(u.pts.map(pt => clean(pt.label) || ftAuto(pt)).join(" · "))}</span></li>`).join("")}</ul>
      </details>` : "";

    p.innerHTML = `<div class="ft-panel">
      <p class="ft-hint">Every character’s timeline from ${escHtml(scopeLabel())}, merged by year. Click an entry to unfold it.</p>
      ${chips ? `<div class="ft-chips">${chips}${ftHidden.size ? `<button type="button" class="scope-link" data-ft-all>Show all</button>` : ""}</div>` : ""}
      ${summary ? `<p class="ft-summary">${escHtml(summary)}</p>` : ""}
      ${list}${noYear}
    </div>`;

    if (!p.dataset.wired) {
      p.dataset.wired = "1";
      p.addEventListener("click", e => {
        if (e.target.closest("a")) return;
        const chip = e.target.closest("[data-ft-char]");
        if (chip) {
          const id = chip.getAttribute("data-ft-char");
          if (ftHidden.has(id)) ftHidden.delete(id); else ftHidden.add(id);
          renderTimeline();
          return;
        }
        if (e.target.closest("[data-ft-all]")) { ftHidden.clear(); renderTimeline(); return; }
        const note = e.target.closest("[data-ft-note]");
        if (note) {
          const k = note.getAttribute("data-ft-note");
          if (ftNotes.has(k)) ftNotes.delete(k); else ftNotes.add(k);
          renderTimeline();
          return;
        }
        const head = e.target.closest("[data-ft-toggle]");
        if (head) ftToggle(head.getAttribute("data-ft-toggle"));
      });
      p.addEventListener("keydown", e => {
        if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-ft-toggle]")) { e.preventDefault(); ftToggle(e.target.getAttribute("data-ft-toggle")); }
      });
    }
  }
  function ftToggle(key) {
    if (ftOpen.has(key)) ftOpen.delete(key); else ftOpen.add(key);
    renderTimeline();
  }

  // ══════════════════════════════════════════════════════════════════════
  // TABS + INIT
  // ══════════════════════════════════════════════════════════════════════
  const TABS = { characters: renderCharacters, stats: renderStats, web: renderWeb, tree: renderTree, timeline: renderTimeline, gallery: renderGallery };

  function showTab(t, push) {
    if (!TABS[t]) t = "characters";
    tab = t;
    main.querySelectorAll("#fandom-tabs .overview-tab").forEach(b => b.classList.toggle("active", b.dataset.tab === t));
    Object.keys(TABS).forEach(k => { $("#fp-" + k).style.display = k === t ? "" : "none"; });
    if (!done[t]) {
      try { TABS[t](); } catch (err) { console.error("fandom:", t, err); $("#fp-" + t).innerHTML = `<p class="fandom-empty">Something went wrong drawing this tab (see the console).</p>`; }
      done[t] = true;
    } else if (activePZ[t]) activePZ[t].refit();
    if (push) { try { history.replaceState(null, "", location.pathname + location.search + (t === "characters" ? "" : "#" + t)); } catch (_) {} }
  }

  function renderAll() {
    load();
    renderHeader();
    renderScopeBar();
    Object.keys(done).forEach(k => delete done[k]);
    Object.keys(activePZ).forEach(k => delete activePZ[k]);
    if (!FANDOM || !members.length) {
      Object.keys(TABS).forEach(k => { $("#fp-" + k).style.display = k === "characters" ? "" : "none"; });
      $("#fandom-tabs").style.display = "none";
      $("#fp-characters").innerHTML = `<p class="fandom-empty">${FANDOM ? `There are no characters in “${escHtml(FANDOM)}”.` : "No fandom selected."} <a href="index.html">Back to all characters</a></p>`;
      return;
    }
    $("#fandom-tabs").style.display = "";
    showTab(tab, false);
  }

  $("#fandom-tabs").addEventListener("click", e => { const b = e.target.closest(".overview-tab"); if (b) showTab(b.dataset.tab, true); });
  main.addEventListener("click", e => {
    const tag = e.target.closest(".fandom-tag");
    if (tag) { setScope(tag.getAttribute("data-g")); return; }
    if (e.target.closest("[data-edit-inline]")) { openGroupEditor(scope || null); return; }
    const person = e.target.closest("a[data-person-id]");
    if (person) { e.preventDefault(); openPersonById(person.getAttribute("data-person-id"), null); }
  });
  window.addEventListener("hashchange", () => { const h = location.hash.slice(1); if (TABS[h]) showTab(h, false); });

  // Mini-profile edits (opened from the tree / net) call this to redraw whatever is on screen.
  window.refreshPersonViews = function () { renderAll(); };

  const h0 = location.hash.slice(1);
  if (TABS[h0]) tab = h0;
  renderAll();
  (async function () {
    if (typeof isConnected === "function" && isConnected()) { await loadFromGist(); renderAll(); }
    else if (typeof setStatus === "function") setStatus("off");
  })();
})();

// ══════════════════════════════════════════════════════════════════════
// BACK-NAV.JS — the character page's "Back" button returns to the page you
// actually came from (index, a fandom page incl. its tab/subgroup, stats, the
// relationship web, another character…), not always the index.
//
// Load it on EVERY page, after features.js:   <script src="back-nav.js"></script>
// (every page needs it so the page you leave is remembered, including its tab).
// ══════════════════════════════════════════════════════════════════════

(function () {
  "use strict";
  const BACK_PREFIX = "oc_back:";     // sessionStorage: page -> where it was opened from
  const LAST_KEY    = "oc_nav_last";  // sessionStorage: the last page this tab left (with its #tab)

  const ss = {
    get: k => { try { return sessionStorage.getItem(k); } catch (_) { return null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, v); } catch (_) {} },
    del: k => { try { sessionStorage.removeItem(k); } catch (_) {} },
  };

  // "character.html?id=abc" — ignores #tabs and the one-off ?edit=1
  function pageKey(href) {
    try {
      const u = new URL(href, location.href);
      u.hash = "";
      u.searchParams.delete("edit");
      return (u.pathname.split("/").pop() || "index.html") + u.search;
    } catch (_) { return ""; }
  }
  const fileOf = key => key.split("?")[0];
  const sameSite = href => { try { return new URL(href, location.href).origin === location.origin; } catch (_) { return false; } };

  // ── remember where this page was opened from ──────────────────────────
  // Only on a fresh visit; a reload or browser back/forward keeps what was stored before.
  const here = pageKey(location.href);
  let navType = "navigate";
  try { navType = (performance.getEntriesByType("navigation")[0] || {}).type || "navigate"; } catch (_) {}

  if (navType === "navigate") {
    const last = ss.get(LAST_KEY);
    let from = "";
    if (document.referrer) {
      if (sameSite(document.referrer)) {
        from = document.referrer;
        // the referrer has no #tab; the copy saved when that page was left does
        if (last && pageKey(last) === pageKey(from)) from = last;
      }
    } else if (last) {
      from = last;                       // e.g. local files, where browsers send no referrer
    }
    if (from && pageKey(from) !== here) ss.set(BACK_PREFIX + here, from);
    else ss.del(BACK_PREFIX + here);     // came from outside the site: Back falls back to the index
  }

  window.addEventListener("pagehide", () => ss.set(LAST_KEY, location.href));

  // ── the Back button on the character page ─────────────────────────────
  function describe(href) {
    let u;
    try { u = new URL(href, location.href); } catch (_) { return "the previous page"; }
    const file = fileOf(pageKey(href));
    if (file === "index.html" || file === "") return "all characters";
    if (file === "stats.html") return "Stats";
    if (file === "web.html") return "the relationship web";
    if (file === "fandom.html") {
      const f = u.searchParams.get("f") || "fandom", g = u.searchParams.get("g");
      return g ? `${f} › ${g}` : f;
    }
    if (file === "character.html" && typeof getCharacters === "function") {
      const c = getCharacters().find(x => x.id === u.searchParams.get("id"));
      if (c) return c.name || "Unnamed";
    }
    return "the previous page";
  }

  function initBackButton() {
    const btn = document.querySelector(".char-nav-back");
    if (!btn) return;
    const target = () => ss.get(BACK_PREFIX + pageKey(location.href)) || "";

    const t0 = target();
    if (t0) { btn.href = t0; btn.title = "Back to " + describe(t0); }
    else btn.title = "Back to all characters";

    btn.addEventListener("click", e => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;  // new tab etc. use the href
      const t = target();
      if (!t) return;                                     // plain link to index.html
      e.preventDefault();

      const canGoBack = window.navigation && "canGoBack" in window.navigation
        ? window.navigation.canGoBack : history.length > 1;
      if (!canGoBack) { location.href = t; return; }

      // Going back keeps that page's scroll position. If it only moves within this page
      // (a #hash entry) or nothing happens, open the remembered page directly instead.
      let left = false, done = false;
      const go = () => { if (!left && !done) { done = true; location.href = t; } };
      window.addEventListener("pagehide", () => { left = true; }, { once: true });
      window.addEventListener("popstate", go, { once: true });
      history.back();
      setTimeout(go, 1500);
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initBackButton);
  else initBackButton();
})();

"use strict";

const state = {
  templates: [],
  options: null,
  pool: null,
  payload: null,
  layouts: null,
  template: null,
  dirty: false,
  reviewPacket: 0,
  reviewTab: "distribution",
  demo: false,
  demoStage: 0,
  selectedFile: null,
  patterns: [],
  templateDirty: false,
  feasibility: null,
  initialized: false,
  authors: {},
  marks: [],
  markEditor: null,
  locations: {},
  concerns: {},
  swapPreview: null,
  reviewNeeds: [],
  conflictLimit: 20,
  conflictStatusFilter: "all",
  conflictPairFilter: "all",
  conflictCategoryFilter: "all",
  reviewHistory: [],
  reviewFuture: [],
  reviewViewMode: "cards",
  reviewTags: null,
  tagRequest: 0,
  tagEditor: null,
};

const titles = {
  import: "Import a question pool",
  configure: "Configure packet rules",
  compare: "Generate packets",
  review: "Review and arrange packets",
  export: "Export packet files",
};
const demoStages = [
  ["configure", "Choose a ready-to-use template and packet count."],
  ["compare", "Generate a draft. Advanced options allow you to compare alternatives."],
  ["review", "Use Distribution Check, review auto-detected conflicts, then arrange packets."],
  ["export", "Download the reviewed packet files."],
];

const byId = (id) => document.getElementById(id);

async function api(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const contentType = response.headers.get("content-type") || "";
  const result = contentType.includes("application/json")
    ? await response.json()
    : { error: await response.text() };
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function helpTip(text, side = "") {
  const safeText = escapeHtml(text);
  return `<span class="tip ${side}" tabindex="0" role="note" aria-label="${safeText}">i<span class="tip-text">${safeText}</span></span>`;
}

function setNotice(message, kind = "") {
  const notice = byId("notice");
  window.clearTimeout(setNotice.timer);
  byId("notice-text").textContent = message;
  notice.className = `notice ${kind}`;
  notice.setAttribute("role", kind === "error" ? "alert" : "status");
  notice.hidden = !message;
  // Errors stay until dismissed; other messages fade after a few seconds.
  if (message && kind !== "error") {
    setNotice.timer = window.setTimeout(() => { notice.hidden = true; }, 7000);
  }
}

function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.originalLabel = button.textContent;
    button.disabled = true;
    button.textContent = label || "Working…";
  } else {
    button.disabled = false;
    if (button.dataset.originalLabel) button.textContent = button.dataset.originalLabel;
  }
}

function showView(view, { focus = true } = {}) {
  state.view = view;
  document.querySelectorAll(".view").forEach((section) => {
    section.classList.toggle("active", section.id === `view-${view}`);
  });
  document.querySelectorAll(".nav-item").forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
  });
  byId("page-title").textContent = titles[view] || "QTPP Packet Workshop";
  if (view === "review") {
    renderReview();
    refreshMarks();
  }
  updateChrome();
  if (focus && state.initialized) byId("page-title").focus({ preventScroll: true });
  window.scrollTo({ top: 0 });
}

function poolLoaded(pool, source = "", { restoreTagSession = false } = {}) {
  state.pool = pool;
  startReviewTags(restoreTagSession);
  state.reviewTab = "distribution";
  state.poolSource = source;
  byId("pool-pill").textContent = `${pool.tossup_count} tossups · ${pool.bonus_count} bonuses`;
  byId("pool-pill").className = "pill good";
  const summary = byId("pool-summary");
  summary.hidden = false;
  summary.innerHTML = `
    <h3>${escapeHtml(pool.metadata.name || "Question pool")}</h3>
    <div class="pool-stats">
      <span class="stat-chip">${pool.tossup_count.toLocaleString()} tossups</span>
      <span class="stat-chip">${pool.bonus_count.toLocaleString()} bonuses</span>
      <span class="stat-chip">${escapeHtml(pool.metadata.year ?? "Year unknown")}</span>
    </div>
    <div class="audit-table-wrap category-table-wrap">
      <table class="audit-table category-table">
        <thead><tr><th>Category</th><th class="num">Tossups</th><th class="num">Bonuses</th><th class="num">Subcategories</th><th class="num">Alternate subcategories</th><th>Subcategory list</th></tr></thead>
        <tbody>${Object.entries(pool.categories).map(([category, subs]) => {
          const counts = (pool.category_counts || {})[category] || { tossups: 0, bonuses: 0 };
          const alternateCount = (pool.alternate_subcategory_counts || {})[category] || 0;
          return `<tr><td><strong>${escapeHtml(category)}</strong></td><td class="num">${counts.tossups}</td><td class="num">${counts.bonuses}</td><td class="num">${subs.length}</td><td class="num">${alternateCount}</td><td class="wrap">${subs.map(escapeHtml).join(", ")}</td></tr>`;
        }).join("")}</tbody>
        <tfoot><tr><td>Total</td><td class="num">${pool.tossup_count}</td><td class="num">${pool.bonus_count}</td><td class="num"></td><td class="num"></td><td></td></tr></tfoot>
      </table>
    </div>`;
  const categories = Object.keys(pool.categories);
  byId("category-options").innerHTML = categories.map((name) => `<option value="${escapeHtml(name)}"></option>`).join("");
  byId("subcategory-options").innerHTML = [...new Set(Object.values(pool.categories).flat())]
    .sort().map((name) => `<option value="${escapeHtml(name)}"></option>`).join("");
  byId("wizard-run").disabled = false;
  prefillCategoryRows();
  renderPatterns();
  scheduleFeasibility();
  updateChrome();
  byId("config-pool-hint").innerHTML =
    `<strong>${categories.length} categories available</strong><br>${categories.slice(0, 8).map(escapeHtml).join(" · ")}${categories.length > 8 ? " · …" : ""}`;
}

function quotaRow(quota = {}) {
  const selector = quota.selector || {};
  return `<div class="quota-row">
    <input class="quota-category" list="category-options" value="${escapeHtml(selector.category || "")}" placeholder="Category" aria-label="Category">
    <input class="quota-subcategory" list="subcategory-options" value="${escapeHtml(selector.subcategory || "")}" placeholder="Subcategory (optional)" aria-label="Subcategory">
    <input class="quota-min" type="number" min="0" value="${escapeHtml(quota.minimum ?? 0)}" aria-label="Minimum">
    <input class="quota-max" type="number" min="0" value="${escapeHtml(quota.maximum ?? "")}" placeholder="Max" aria-label="Maximum">
    <button type="button" class="remove-row" aria-label="Remove quota">×</button>
  </div>`;
}

function currentTemplateFromForm() {
  const quotas = ["tossup", "bonus"].flatMap((type) =>
    [...document.querySelectorAll(`#${type}-quota-list .quota-row`)].map((row, index) => {
      const category = row.querySelector(".quota-category").value.trim();
      if (!category) throw new Error(`${type === "tossup" ? "Tossup" : "Bonus"} quota ${index + 1} needs a category.`);
      const maximumValue = row.querySelector(".quota-max").value;
      return {
        selector: {
          question_type: type,
          category,
          subcategory: row.querySelector(".quota-subcategory").value.trim() || null,
        },
        minimum: Number(row.querySelector(".quota-min").value || 0),
        maximum: maximumValue === "" ? null : Number(maximumValue),
      };
    })
  );
  const patterns = state.patterns.map((rule, index) => {
    if (isSimpleRule(rule)) {
      const problem = simpleRuleProblem(rule);
      if (problem) throw new Error(`Distribution pattern ${index + 1}: ${problem}`);
    }
    return rule;
  });
  const leftoverBounds = ["tossup", "bonus"].map((type) => ({
    question_type: type,
    minimum: 0,
    maximum: byId(type === "tossup" ? "leftover-tu" : "leftover-bonus").value === ""
      ? null
      : Number(byId(type === "tossup" ? "leftover-tu" : "leftover-bonus").value),
  }));
  return {
    schema_version: 1,
    name: byId("template-name").value.trim() || "Custom template",
    tossup_capacity: Number(byId("tossup-capacity").value),
    bonus_capacity: Number(byId("bonus-capacity").value),
    quotas,
    allowed_patterns: patterns,
    leftover_bounds: leftoverBounds,
    ...separationFromForm(),
  };
}

function separationFromForm() {
  const window_ = Number(byId("sep-window").value);
  if (!window_ || window_ < 1) return {};
  const by_category = byId("sep-category").checked;
  const by_subcategory = byId("sep-subcategory").checked;
  if (!by_category && !by_subcategory) throw new Error("Separation needs category and/or subcategory.");
  return { separation: { window: window_, by_category, by_subcategory } };
}

function loadTemplateForm(template) {
  state.template = structuredClone(template);
  state.templateDirty = false;
  byId("template-name").value = template.name || "";
  byId("tossup-capacity").value = template.tossup_capacity ?? 20;
  byId("bonus-capacity").value = template.bonus_capacity ?? 20;
  for (const type of ["tossup", "bonus"]) {
    byId(`${type}-quota-list`).innerHTML = (template.quotas || [])
      .filter((quota) => quota.selector?.question_type === type)
      .map(quotaRow)
      .join("");
  }
  setPatterns(structuredClone(template.allowed_patterns || []));
  const leftovers = template.leftover_bounds || [];
  const tu = leftovers.find((item) => item.question_type === "tossup");
  const bonus = leftovers.find((item) => item.question_type === "bonus");
  byId("leftover-tu").value = tu?.maximum ?? "";
  byId("leftover-bonus").value = bonus?.maximum ?? "";
  byId("sep-window").value = template.separation?.window ?? 0;
  byId("sep-category").checked = template.separation?.by_category ?? true;
  byId("sep-subcategory").checked = template.separation?.by_subcategory ?? false;
  updateChrome();
}

let feasibilityTimer;
function scheduleFeasibility() {
  window.clearTimeout(feasibilityTimer);
  feasibilityTimer = window.setTimeout(updateFeasibility, 350);
}
let feasibilitySequence = 0;
async function updateFeasibility() {
  const box = byId("feasibility");
  if (!state.pool) {
    box.className = "hint-box feasibility";
    box.textContent = "Import a pool to check feasibility.";
    state.feasibility = null;
    updateChrome();
    return;
  }
  const sequence = ++feasibilitySequence;
  let template;
  try { template = currentTemplateFromForm(); } catch (error) {
    box.className = "hint-box feasibility bad";
    box.textContent = error.message;
    state.feasibility = { feasible: false, max: 0 };
    updateChrome();
    return;
  }
  const packetCount = Number(byId("packet-count").value);
  if (!Number.isInteger(packetCount) || packetCount < 1) {
    box.className = "hint-box feasibility bad";
    box.textContent = "Enter a packet count of 1 or more.";
    return;
  }
  try {
    const result = await api("/api/feasibility", { template, packet_count: packetCount });
    if (sequence !== feasibilitySequence) return;
    const short = result.requirements.filter((row) => !row.ok);
    const messages = result.errors.length ? result.errors : short.map((row) => `${row.label}: need ${row.needed}, pool has ${row.available}`);
    state.feasibility = { feasible: result.feasible, max: result.max_packets };
    updateChrome();
    box.className = `hint-box feasibility ${result.feasible ? "good" : "bad"}`;
    box.innerHTML = `<strong>${result.feasible ? "Pool can support this template" : "Pool cannot support this template"}</strong><br>` +
      `Up to ${result.max_packets} packet${result.max_packets === 1 ? "" : "s"} fit these minimums.` +
      (result.max_packets > 0 && result.max_packets !== packetCount
        ? ` <button type="button" class="linklike" id="use-max-packets" data-count="${result.max_packets}">Use ${result.max_packets}</button>` : "") +
      (messages.length ? `<ul>${messages.slice(0, 8).map((message) => `<li>${escapeHtml(message)}</li>`).join("")}</ul>` : "");
  } catch (error) {
    if (sequence !== feasibilitySequence) return;
    box.className = "hint-box feasibility bad";
    box.textContent = error.message;
  }
}

function catRow(category = {}) {
  const subs = (category.subs || []).map(subRow).join("");
  return `<div class="cat-row">
    <div class="cat-head">
      <input class="cat-name" list="category-options" value="${escapeHtml(category.name || "")}" placeholder="Category" aria-label="Major category">
      <input class="cat-tu" type="number" min="0" value="${Number(category.tossups || 0)}" aria-label="Tossups per packet">
      <input class="cat-bonus" type="number" min="0" value="${Number(category.bonuses || 0)}" aria-label="Bonuses per packet">
      <button type="button" class="button small secondary cat-add-sub">+ Subcategory</button>
      <button type="button" class="remove-row cat-remove" aria-label="Remove category">×</button>
    </div>
    <div class="cat-subs">${subs}</div>
    <div class="sub-labels"><span>Subcategory</span><span>TU min</span><span>TU max</span><span>B min</span><span>B max</span><span></span></div>
    <div class="cat-error" hidden></div>
  </div>`;
}

function subRow(sub = {}) {
  const value = (number) => (number == null ? "" : Number(number));
  return `<div class="sub-row">
    <input class="sub-name" list="subcategory-options" value="${escapeHtml(sub.name || "")}" placeholder="Subcategory" aria-label="Subcategory">
    <input class="sub-tmin" type="number" min="0" value="${value(sub.tmin ?? 0)}" aria-label="Tossup minimum">
    <input class="sub-tmax" type="number" min="0" value="${value(sub.tmax)}" placeholder="max" aria-label="Tossup maximum">
    <input class="sub-bmin" type="number" min="0" value="${value(sub.bmin ?? 0)}" aria-label="Bonus minimum">
    <input class="sub-bmax" type="number" min="0" value="${value(sub.bmax)}" placeholder="max" aria-label="Bonus maximum">
    <button type="button" class="remove-row sub-remove" aria-label="Remove subcategory">×</button>
  </div>`;
}

function readCategoryRows() {
  return [...document.querySelectorAll(".cat-row")].map((row) => {
    const optional = (input) => (input.value === "" ? null : Number(input.value));
    return {
      element: row,
      name: row.querySelector(".cat-name").value.trim(),
      tossups: Number(row.querySelector(".cat-tu").value || 0),
      bonuses: Number(row.querySelector(".cat-bonus").value || 0),
      subs: [...row.querySelectorAll(".sub-row")].map((sub) => ({
        name: sub.querySelector(".sub-name").value.trim(),
        tmin: Number(sub.querySelector(".sub-tmin").value || 0),
        tmax: optional(sub.querySelector(".sub-tmax")),
        bmin: Number(sub.querySelector(".sub-bmin").value || 0),
        bmax: optional(sub.querySelector(".sub-bmax")),
      })),
    };
  });
}

function validateCategoryRows(rows) {
  let valid = rows.length > 0;
  const seen = new Set();
  rows.forEach((row) => {
    const problems = [];
    if (!row.name) problems.push("Enter a category name.");
    else if (seen.has(row.name.toLowerCase())) problems.push("This category is listed twice.");
    seen.add(row.name.toLowerCase());
    for (const [label, count, minKey, maxKey] of [["Tossup", row.tossups, "tmin", "tmax"], ["Bonus", row.bonuses, "bmin", "bmax"]]) {
      const minimumTotal = row.subs.reduce((sum, sub) => sum + sub[minKey], 0);
      if (minimumTotal > count) problems.push(`${label} subcategory minimums (${minimumTotal}) exceed the ${count} per packet for this category.`);
      row.subs.forEach((sub) => {
        if (sub[maxKey] != null && sub[maxKey] < sub[minKey]) problems.push(`${label} maximum is below minimum for “${sub.name || "subcategory"}”.`);
      });
    }
    if (row.subs.some((sub) => !sub.name)) problems.push("Every subcategory needs a name.");
    const names = row.subs.map((sub) => sub.name.toLowerCase());
    if (new Set(names).size !== names.length) problems.push("A subcategory is listed twice.");
    const box = row.element.querySelector(".cat-error");
    box.hidden = problems.length === 0;
    box.innerHTML = [...new Set(problems)].map(escapeHtml).join("<br>");
    if (problems.length) valid = false;
  });
  return valid;
}

function updateCategorySummary() {
  const rows = readCategoryRows();
  const tossups = rows.reduce((sum, row) => sum + row.tossups, 0);
  const bonuses = rows.reduce((sum, row) => sum + row.bonuses, 0);
  byId("cat-summary").textContent = `Totals: ${tossups} tossups and ${bonuses} bonuses per packet.`;
  byId("cat-apply").disabled = !state.pool || rows.length === 0;
}

function prefillCategoryRows() {
  if (!state.pool) return;
  byId("cat-rows").innerHTML = Object.keys(state.pool.categories).map((name) => catRow({ name })).join("");
  updateCategorySummary();
}

function applyCategoryRows() {
  const rows = readCategoryRows();
  if (!validateCategoryRows(rows)) {
    setNotice("Fix the highlighted category rows before applying.", "error");
    return;
  }
  const quotas = [];
  for (const [type, countKey, minKey, maxKey] of [["tossup", "tossups", "tmin", "tmax"], ["bonus", "bonuses", "bmin", "bmax"]]) {
    for (const row of rows) {
      if (row[countKey] > 0) quotas.push({ selector: { question_type: type, category: row.name, subcategory: null }, minimum: row[countKey], maximum: row[countKey] });
      for (const sub of row.subs) {
        if (sub[minKey] > 0 || sub[maxKey] != null) {
          quotas.push({ selector: { question_type: type, category: row.name, subcategory: sub.name }, minimum: sub[minKey], maximum: sub[maxKey] });
        }
      }
    }
  }
  const patterns = structuredClone(state.patterns);
  const template = {
    schema_version: 1,
    name: byId("template-name").value.trim() || "Custom template",
    tossup_capacity: rows.reduce((sum, row) => sum + row.tossups, 0),
    bonus_capacity: rows.reduce((sum, row) => sum + row.bonuses, 0),
    quotas,
    allowed_patterns: patterns,
    leftover_bounds: [
      { question_type: "tossup", minimum: 0, maximum: byId("leftover-tu").value === "" ? null : Number(byId("leftover-tu").value) },
      { question_type: "bonus", minimum: 0, maximum: byId("leftover-bonus").value === "" ? null : Number(byId("leftover-bonus").value) },
    ],
    ...separationFromForm(),
  };
  loadTemplateForm(template);
  byId("template-select").value = "";
  scheduleFeasibility();
  setNotice("Category rules applied to the quota list. Review them below.", "success");
}

function isSimpleRule(rule) {
  return rule && Array.isArray(rule.categories) && rule.counts && !rule.groups;
}

function simpleRuleProblem(rule) {
  const tossups = Number(rule.counts.tossup || 0);
  const bonuses = Number(rule.counts.bonus || 0);
  if (!rule.categories.length) return "choose at least one category.";
  if (tossups + bonuses < 1) return "require at least one tossup or bonus.";
  if (rule.distinct_categories && Math.max(tossups, bonuses) > rule.categories.length) {
    return "with different categories, each question type needs at least as many categories as questions.";
  }
  return "";
}

function plural(count, noun) { return `${count} ${noun}${count === 1 ? "" : "s"}`; }

function ruleSentence(rule) {
  const tossups = Number(rule.counts.tossup || 0);
  const bonuses = Number(rule.counts.bonus || 0);
  const parts = [];
  if (tossups) parts.push(plural(tossups, "tossup"));
  if (bonuses) parts.push(plural(bonuses, "bonus").replace("bonuss", "bonuses"));
  const list = rule.categories.length ? rule.categories.join(", ") : "…";
  return `Each packet needs ${parts.join(" and ") || "no questions"} from ${list}${rule.distinct_categories ? ", each from a different category" : ""}.`;
}

function describeOtherRule(rule) {
  if (rule.groups) {
    const counts = rule.counts || {};
    return `Group rule: ${rule.groups.length} category group${rule.groups.length === 1 ? "" : "s"}, ${counts.tossup ?? 0} tossups and ${counts.bonus ?? 0} bonuses per packet. Edit in Advanced JSON.`;
  }
  if (rule.selectors) return `Exact combinations rule: ${(rule.patterns || []).length} allowed pattern(s) over ${rule.selectors.length} selector(s). Edit in Advanced JSON.`;
  return "Custom rule. Edit in Advanced JSON.";
}

function syncPatternJson() {
  byId("patterns-json").value = JSON.stringify(state.patterns, null, 2);
  byId("patterns-json-error").hidden = true;
}

function setPatterns(patterns) {
  state.patterns = Array.isArray(patterns) ? patterns : [];
  renderPatterns();
}

function patternCard(rule, index) {
  if (!isSimpleRule(rule)) {
    return `<div class="pattern-card readonly" data-index="${index}">
      <div class="pattern-top"><strong>${escapeHtml(rule.name || "Unnamed rule")}</strong><button type="button" class="remove-row pattern-remove" aria-label="Remove rule">×</button></div>
      <p class="small muted-text">${escapeHtml(describeOtherRule(rule))}</p></div>`;
  }
  const known = state.pool ? Object.keys(state.pool.categories) : [];
  const options = [...new Set([...known, ...rule.categories])];
  const chips = options.map((name) => `<label class="chip"><input type="checkbox" class="pattern-cat" value="${escapeHtml(name)}" ${rule.categories.includes(name) ? "checked" : ""}>${escapeHtml(name)}</label>`).join("");
  return `<div class="pattern-card" data-index="${index}">
    <div class="pattern-top">
      <input type="text" class="pattern-name" value="${escapeHtml(rule.name || "")}" placeholder="Rule name (optional)" aria-label="Rule name">
      <button type="button" class="remove-row pattern-remove" aria-label="Remove rule">×</button>
    </div>
    <div class="pattern-counts">
      <label>Tossups <input type="number" min="0" class="pattern-tu" value="${Number(rule.counts.tossup || 0)}"></label>
      <label>Bonuses <input type="number" min="0" class="pattern-bonus" value="${Number(rule.counts.bonus || 0)}"></label>
      <label class="compact-check"><input type="checkbox" class="pattern-distinct" ${rule.distinct_categories ? "checked" : ""}> Each from a different category</label>
    </div>
    <div class="chips" role="group" aria-label="Categories">${chips || '<span class="small muted-text">Import a pool to pick categories, or add one below.</span>'}</div>
    <div class="add-custom"><input type="text" class="pattern-custom" placeholder="Add another category name" aria-label="Custom category" list="category-options"><button type="button" class="button small secondary pattern-add-cat">Add</button></div>
    <div class="pattern-sentence"></div>
    <div class="cat-error" hidden></div>
  </div>`;
}

function refreshPatternCard(card) {
  const rule = state.patterns[Number(card.dataset.index)];
  if (!isSimpleRule(rule)) return;
  card.querySelector(".pattern-sentence").textContent = ruleSentence(rule);
  const problem = simpleRuleProblem(rule);
  const box = card.querySelector(".cat-error");
  box.hidden = !problem;
  box.textContent = problem ? `Needs attention: ${problem}` : "";
}

function renderPatterns() {
  const list = byId("pattern-list");
  list.innerHTML = state.patterns.length
    ? state.patterns.map(patternCard).join("")
    : '<p class="small muted-text">No additional patterns. Add one if some categories should be combined or kept distinct within each packet.</p>';
  list.querySelectorAll(".pattern-card").forEach(refreshPatternCard);
  syncPatternJson();
}

function updatePatternFromCard(card) {
  const rule = state.patterns[Number(card.dataset.index)];
  if (!isSimpleRule(rule)) return;
  rule.name = card.querySelector(".pattern-name").value.trim() || `Category mix ${Number(card.dataset.index) + 1}`;
  rule.counts = {
    tossup: Number(card.querySelector(".pattern-tu").value || 0),
    bonus: Number(card.querySelector(".pattern-bonus").value || 0),
  };
  rule.distinct_categories = card.querySelector(".pattern-distinct").checked;
  rule.categories = [...card.querySelectorAll(".pattern-cat:checked")].map((input) => input.value);
  refreshPatternCard(card);
  syncPatternJson();
  scheduleFeasibility();
}

function renderOptions() {
  const solverHost = byId("solver-options");
  solverHost.innerHTML = state.options.solvers.map((item, index) => `
    <label class="choice">
      <input type="checkbox" name="solver" value="${escapeHtml(item.id)}" ${index === 0 ? "checked" : ""} ${item.available ? "" : "disabled"}>
      <span><strong>${escapeHtml(item.label)}${item.available ? "" : " · unavailable"}</strong>
      <small>${item.available ? (item.id === "cpsat" ? "Exact hard constraints; optional OR-Tools dependency." : "Fast, repeatable local search; core dependency-free solver.") : `Install with ${escapeHtml(item.install || "the optional dependency set")}.`}</small></span>
    </label>`).join("");
  const scorerDescriptions = {
    "balanced-tfidf": "Combines question-text similarity with subcategory and category matches. Configured alternate-subcategory and cross-category theme penalties are also added.",
    "text-only-tfidf": "The base score compares searchable question and answer text only. Configured alternate-subcategory and cross-category theme penalties are still added.",
    "topics-only": "The base score compares category and subcategory labels only, not question wording. Configured alternate-subcategory and cross-category theme penalties are also added.",
  };
  byId("similarity-options").innerHTML = state.options.similarities.map((item, index) => `
    <div class="choice">
      <label class="choice-label">
        <input type="checkbox" name="similarity" value="${escapeHtml(item.id)}" ${index === 0 ? "checked" : ""}>
        <span class="choice-copy"><strong>${escapeHtml(item.label)}</strong><small>Same hard rules; compare the soft-score result.</small></span>
      </label>
      ${scorerDescriptions[item.id] ? helpTip(scorerDescriptions[item.id], "tip-left") : ""}
    </div>`).join("");
}

function updateRunState(payload, preserveReviewNeeds = false) {
  byId("sweep-results").innerHTML = "";
  byId("tune-results").innerHTML = "";
  state.payload = payload;
  state.swapPreview = null;
  if (!preserveReviewNeeds) state.reviewNeeds = [];
  state.dirty = false;
  state.layouts = payload.draft.packets.map((packet) => ({
    tossups: [...packet.tossups],
    bonuses: [...packet.bonuses],
  }));
  renderComparison();
  renderReview();
  scheduleAutosave();
}

function scoreIndex(value, baselineMean) {
  if (!Number.isFinite(value) || !Number.isFinite(baselineMean) || baselineMean <= 1e-12) return null;
  return value * 100 / baselineMean;
}

function formatScoreIndex(value, baselineMean) {
  const index = scoreIndex(value, baselineMean);
  return index === null ? "Unavailable" : index.toFixed(2);
}

function selectedScoreBaseline() {
  const payload = state.payload;
  const run = payload?.runs?.find((item) => item.index === payload.selected_run);
  return payload?.baseline?.[run?.similarity_id]?.mean;
}

function comparisonScore(run, yardstick) {
  if (yardstick === "own") {
    return run.index === state.payload.selected_run ? state.payload.draft.report.score : run.score;
  }
  // The referee has no penalty of its own, so show each run on its own scorer.
  if (yardstick === "referee") return comparisonScore(run, "own");
  return run.cross_scores?.[yardstick] || run.score;
}

function percentBetter(value) {
  const points = Number(value) * 100;
  return `${points >= 0 ? "" : "−"}${Math.abs(points).toFixed(1)}%`;
}

// Higher is better for the ranking value.
function rankingValue(run, yardstick) {
  const { baseline, yardsticks } = state.payload;
  if (yardstick === "referee") {
    if (yardsticks.some((item) => scoreIndex(0, baseline[item.id]?.mean) === null)) return null;
    return run.normalized.referee;
  }
  if (yardstick === "own") {
    const index = scoreIndex(comparisonScore(run, "own").total, baseline[run.similarity_id]?.mean);
    return index === null ? null : -index;
  }
  if (scoreIndex(0, baseline[yardstick]?.mean) === null) return null;
  return run.normalized.improvement[yardstick];
}

function renderComparison() {
  const host = byId("comparison-results");
  const explainer = byId("comparison-explainer");
  if (!state.payload) {
    host.innerHTML = "";
    explainer.hidden = true;
    return;
  }
  const { runs, yardsticks, baseline } = state.payload;
  const multiScorer = yardsticks.length > 1;
  const valid = (value) => ["referee", "own"].includes(value) || yardsticks.some((item) => item.id === value);
  if (!state.yardstick || !valid(state.yardstick)) state.yardstick = "referee";
  const yardstick = state.yardstick;
  const scored = runs.map((run) => ({ run, score: comparisonScore(run, yardstick), value: rankingValue(run, yardstick) }));
  const rankable = scored.every((item) => Number.isFinite(item.value));
  const bestValue = rankable ? Math.max(...scored.map((item) => item.value)) : null;
  const ranked = rankable ? [...scored].sort((a, b) => b.value - a.value) : scored;
  const yardstickName = yardstick === "referee" ? "the referee (all selected scorers)"
    : yardstick === "own" ? "" : yardsticks.find((item) => item.id === yardstick)?.name;
  const samples = Object.values(baseline)[0]?.samples ?? 0;

  explainer.hidden = false;
  explainer.innerHTML = `
    <h3>How to read these results</h3>
    <ul class="small">
      <li><strong>Penalty index (lower is better)</strong>${helpTip("The weighted soft penalty divided by its random-layout mean, multiplied by 100. It measures adjacency, same-packet similarity and nearby similarity; it is not an editorial quality grade.")} uses 100 for the average penalty across ${samples} random layouts with the same hard rules. An index of 30 is 70% below that average; values above 100 are worse than random. The index is unavailable when the random penalty is zero.</li>
      <li><strong>% improvement over random (higher is better)</strong>${helpTip("Compares the penalty with random layouts that obey the same hard rules and use the same scorer. 0% matches random; 100% is a zero penalty; a negative percentage is worse than random.")} uses the same baseline: 0% matches random and negative percentages are worse than random. This is a comparison of measured penalties, not a count of editorial issues.</li>
      <li><strong>Referee${helpTip("Average of the percentage better than random across selected scorers. No solver optimizes this average directly.")}:</strong> the average % better than random across all selected scorers. No solver optimizes it directly, so it avoids favoring the scorer a build was tuned for. ${multiScorer ? "Choose a single scorer below to rank by it instead." : "With one scorer selected it equals that scorer's % better than random."}</li>
      <li>Hard rules are enforced regardless of score. Equal results are all marked best. Random baselines use the seed and ${samples} samples; more samples give a steadier baseline.</li>
    </ul>
    <div class="field-row yardstick-row"><label for="yardstick">Rank builds by ${helpTip("Choose the measure used to order build results. Referee averages improvement over random across selected scorers; a single scorer uses that scorer's improvement; own index compares each build with its own scorer's random baseline.")}</label>
      <select id="yardstick">
        <option value="referee" ${yardstick === "referee" ? "selected" : ""}>Referee: average % better than random</option>
        ${multiScorer ? yardsticks.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === yardstick ? "selected" : ""}>${escapeHtml(item.name)} only</option>`).join("") : ""}
        <option value="own" ${yardstick === "own" ? "selected" : ""}>Each build's penalty index</option>
      </select></div>`;

  const header = !rankable
    ? `<div class="best-summary">Ranking unavailable: a required random baseline is zero or missing.</div>`
    : yardstick === "own"
      ? `<div class="best-summary"><strong>Best: ${escapeHtml(solverLabel(ranked[0].run))} · ${escapeHtml(ranked[0].run.similarity)}</strong> with penalty index ${(-bestValue).toFixed(2)}.</div>`
      : `<div class="best-summary"><strong>Best: ${escapeHtml(solverLabel(ranked[0].run))} · ${escapeHtml(ranked[0].run.similarity)}</strong>, ${percentBetter(bestValue)} improvement over random on ${escapeHtml(yardstickName)}.</div>`;

  host.innerHTML = header + scored.map(({ run, score, value }) => {
    const selected = run.index === state.payload.selected_run;
    const isBest = rankable && Math.abs(value - bestValue) < 1e-9 && runs.length > 1;
    const rank = rankable ? ranked.findIndex((item) => item.run === run) + 1 : null;
    const gap = rankable ? (bestValue - value) * 100 : null;
    const scorerId = yardstick === "referee" || yardstick === "own" ? run.similarity_id : yardstick;
    const mean = baseline[scorerId]?.mean;
    const index = scoreIndex(score.total, mean);
    const penaltyLabel = yardstick === "referee" || yardstick === "own" ? `${run.similarity} penalty index` : "penalty index";
    const heading = yardstick === "referee" ? "Referee" : yardstick === "own" ? "Own scorer" : "On this scorer";
    return `<article class="result-card ${selected ? "selected" : ""} ${isBest ? "best" : ""}">
      <div class="result-head"><strong>${escapeHtml(solverLabel(run))} · ${escapeHtml(run.similarity)}</strong>
        <span class="badges">${isBest ? '<span class="pill best-pill">★ Best score</span>' : ""}${selected ? '<span class="pill good">Reviewing</span>' : ""}</span></div>
      <div class="score-pair">
        <div class="score-block"><div class="score">${yardstick === "own" ? (index === null ? "Unavailable" : percentBetter(1 - index / 100)) : (Number.isFinite(value) ? percentBetter(value) : "Unavailable")}</div><small>improvement over random · ${heading}${helpTip("Higher is better; negative means worse than random. The referee averages this value over selected scorers.")}</small>
          ${rankable && runs.length > 1 && yardstick !== "own" ? `<div class="rank">${isBest ? "Best of " + runs.length : `${gap.toFixed(1)} points behind best · rank ${rank} of ${runs.length}`}</div>` : ""}</div>
        <div class="score-block"><div class="score">${formatScoreIndex(score.total, mean)}</div><small>${escapeHtml(penaltyLabel)} · random = 100 · lower is better${helpTip("Weighted penalty divided by this scorer's mean random penalty, multiplied by 100. It is a soft preference, not a hard-rule check.")}</small>${index === null ? "<div class=\"small\">Random baseline is zero or missing.</div>" : yardstick === "referee" && multiScorer ? `<div class="small">${percentBetter(1 - index / 100)} improvement on this scorer</div>` : ""}</div>
      </div>
      <div class="score-detail">
        <span>Adjacency${helpTip("Contribution to the penalty index from adjacent same-category pairs.")}<br>${formatScoreIndex(score.adjacent_category, mean)}</span>
        <span>Same packet${helpTip("Contribution to the penalty index from pairwise similarity within packets.", "tip-left")}<br>${formatScoreIndex(score.same_packet, mean)}</span>
        <span>Nearby${helpTip("Contribution to the penalty index from similarity within the nearby window.", "tip-left")}<br>${formatScoreIndex(score.nearby, mean)}</span>
      </div>
      <p class="result-meta">${Number(run.seconds).toFixed(2)}s · seed ${run.seed} · ${run.leftover_count} leftover</p>
      <button class="button secondary small" data-select-run="${run.index}" ${selected ? "disabled" : ""}>${selected ? "Selected for review" : "Review this result"}</button>
    </article>`;
  }).join("");
}

function solverLabel(run) {
  return optionLabel("solvers", run.solver === "python-baseline" ? "baseline" : run.solver === "cpsat" || run.solver === "cp-sat" ? "cpsat" : run.solver);
}

function reviewMessage() {
  if (!state.payload) return "";
  const report = state.payload.draft.report;
  if (report.hard_errors.length) {
    const suggestions = report.hard_suggestions?.length
      ? `<p><strong>Suggested fixes</strong></p><ul>${report.hard_suggestions.map((message) => `<li>${escapeHtml(message)}</li>`).join("")}</ul>`
      : "";
    return `<div class="review-banner error"><strong>Hard-rule violations: ${report.hard_errors.length}</strong><ul>${report.hard_errors.map((message) => `<li>${escapeHtml(message)}</li>`).join("")}</ul>${suggestions}</div>`;
  }
  const preferences = report.approved_pairs_together || [];
  const preferenceNotice = preferences.length
    ? `<div class="review-banner warn"><strong>${preferences.length} approved pair preference${preferences.length === 1 ? "" : "s"} still together.</strong> These are preferences, not hard rules.
      <ul>${preferences.map((pair) => `<li>${escapeHtml(locationLabel(pair[0]))} ↔ ${escapeHtml(locationLabel(pair[1]))}</li>`).join("")}</ul></div>`
    : "";
  if (report.leftover_ids.length) {
    return preferenceNotice + `<div class="review-banner warn"><strong>Valid draft with ${report.leftover_ids.length} unassigned pool questions.</strong> Leftovers remain available outside the packets.</div>`;
  }
  return preferenceNotice + `<div class="review-banner good"><strong>All hard rules currently pass.</strong></div>`;
}

function renderReview() {
  updateChrome();
  const summary = byId("review-summary");
  const host = byId("packet-list");
  if (!state.payload || !state.layouts) {
    summary.innerHTML = `<div class="review-banner">Generate a build to inspect packet placements.</div>`;
    host.innerHTML = "";
    return;
  }
  state.locations = questionLocations();
  state.swapPreviewPlaced = false;
  summary.innerHTML = reviewMessage() + `<div id="review-tag-status">${renderTagStatus()}</div>` + renderConcernsOverview() + renderMarksSummary();
  if (state.dirty) {
    summary.insertAdjacentHTML("afterbegin", `<div class="review-banner warn"><strong>Unsaved placement edits.</strong> Recalculate and validate before export.</div>`);
  }
  const questions = Object.fromEntries(state.payload.draft.questions.map((question) => [question.id, question]));
  const packets = state.payload.draft.packets;
  if (state.reviewNeeds.length) {
    const names = state.reviewNeeds.map((index) =>
      `<span>${escapeHtml(packets[index]?.name || `Packet ${index + 1}`)}
      <button type="button" class="link-button" data-review-needs-clear="${index}" title="Clear after reviewing this packet">Mark reviewed</button></span>`
    ).join(" · ");
    summary.insertAdjacentHTML("afterbegin", `<div class="review-banner warn"><strong>Packets needing review:</strong> ${names}. Recheck conflicts introduced by recent replacements.</div>`);
  }
  if (state.reviewPacket >= packets.length) state.reviewPacket = 0;
  const packetIndex = state.reviewPacket;
  const packet = packets[packetIndex];
  const review = state.payload.draft.packet_reviews[packetIndex];
  if (!REVIEW_TABS.includes(state.reviewTab)) state.reviewTab = "distribution";
  host.innerHTML = `
    <label class="packet-picker">Packet
      <select id="review-packet" data-review-packet aria-label="Packet to review">
        ${packets.map((item, index) => {
          const flagged = openMarkCount(index);
          return `<option value="${index}"${index === packetIndex ? " selected" : ""}>${escapeHtml(item.name)}${flagged ? ` (⚑ ${flagged})` : ""}</option>`;
        }).join("")}
      </select>
    </label>
    ${renderLastSwap()}
    <div class="review-tabs" role="tablist" aria-label="Review sections">
      <button type="button" id="review-tab-distribution" role="tab" data-review-tab="distribution" aria-controls="review-panel-distribution">Distribution Check</button>
      <button type="button" id="review-tab-conflicts" role="tab" data-review-tab="conflicts" aria-controls="review-panel-conflicts">Review potential auto-detected conflicts</button>
      <button type="button" id="review-tab-manual" role="tab" data-review-tab="manual" aria-controls="review-panel-manual">Manual packet ordering and review</button>
    </div>
    <section id="review-panel-distribution" role="tabpanel" aria-labelledby="review-tab-distribution" tabindex="0">
      ${renderDistribution(review)}
    </section>
    <section id="review-panel-conflicts" role="tabpanel" aria-labelledby="review-tab-conflicts" tabindex="0">
      ${renderConcerns(packetIndex, review, questions)}
      <div id="review-notes-slot-conflicts">
        <div id="review-shared-notes">${renderEditorNotes(packetIndex, questions)}${renderSwapPreview(questions)}</div>
      </div>
    </section>
    <section id="review-panel-manual" role="tabpanel" aria-labelledby="review-tab-manual" tabindex="0">
      <div id="review-notes-slot-manual"></div>
      <article class="packet-card">
        <header class="packet-header">
          <strong>${escapeHtml(packet.name)}</strong>
          <span>${state.layouts[packetIndex].tossups.length} tossups · ${state.layouts[packetIndex].bonuses.length} bonuses</span>
          <span class="actions">
            <button type="button" class="button secondary small" data-regenerate-packet ${state.validatingReview || state.applyingSwap ? "disabled" : ""}>Regenerate this packet</button>
            <button type="button" class="button secondary small" data-review-history="undo" ${state.reviewHistory?.length ? "" : "disabled"}>Undo move</button>
            <button type="button" class="button secondary small" data-review-history="redo" ${state.reviewFuture?.length ? "" : "disabled"}>Redo move</button>
            <label>View
              <select data-review-view aria-label="Packet review layout">
                <option value="cards"${state.reviewViewMode === "cards" ? " selected" : ""}>Cards</option>
                <option value="table"${state.reviewViewMode === "table" ? " selected" : ""}>Table</option>
              </select>
            </label>
          </span>
        </header>
        <p class="small muted-text">Regeneration reorders this packet's current questions; it cannot separate questions into different packets.</p>
        <div class="packet-body">
          ${state.reviewViewMode === "table"
            ? renderPacketTable(state.layouts[packetIndex], packetIndex, questions)
            : renderPacketRows(state.layouts[packetIndex], packetIndex, questions)}
        </div>
      </article>
    </section>`;
  setReviewTab(state.reviewTab);
}

const REVIEW_TABS = ["distribution", "conflicts", "manual"];

const TAG_SESSION_KEY = "qtpp-review-tags-v1";

function startReviewTags(restoreSession = false) {
  state.tagRequest = (state.tagRequest || 0) + 1;
  state.tagEditor = null;
  state.reviewTags = { status: "loading", vocabulary: null, questions: {}, overrides: {} };
  if (!restoreSession) {
    try { sessionStorage.removeItem(TAG_SESSION_KEY); }
    catch (error) {
      state.reviewTags.storageError = `Could not clear previous session tags: ${error.message}`;
      setNotice(state.reviewTags.storageError, "error");
    }
  }
  requestReviewTags(restoreSession);
}

async function requestReviewTags(restoreSession = false) {
  const request = ++state.tagRequest;
  const previous = state.reviewTags;
  state.reviewTags = { ...previous, status: "loading", error: null };
  refreshReviewTags();
  try {
    const result = await api("/api/review-tags", {});
    if (request !== state.tagRequest) return;
    let overrides = state.reviewTags.pool_key === result.pool_key ? state.reviewTags.overrides : {};
    if (restoreSession) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(TAG_SESSION_KEY) || "null");
        if (saved?.pool_key === result.pool_key) {
          if (!saved.overrides || typeof saved.overrides !== "object" || Array.isArray(saved.overrides) ||
              !Object.values(saved.overrides).every((value) =>
                value && ["eras", "regions"].every((key) => Array.isArray(value[key]) &&
                  value[key].every((label) => result.vocabulary[key].includes(label))))) {
            throw new Error("Stored tag corrections are invalid.");
          }
          overrides = saved.overrides;
        }
      } catch (error) {
        state.reviewTags.storageError = `Could not restore session tags: ${error.message}`;
        setNotice(state.reviewTags.storageError, "error");
      }
    }
    state.reviewTags = { ...result, overrides, storageError: state.reviewTags.storageError };
  } catch (error) {
    if (request !== state.tagRequest) return;
    state.reviewTags = { ...state.reviewTags, status: "unavailable", error: error.message };
  }
  refreshReviewTags();
}

function refreshReviewTags() {
  if (state.view !== "review" || !state.payload) return;
  const status = byId("review-tag-status");
  if (status) status.innerHTML = renderTagStatus();
  const questions = Object.fromEntries(state.payload.draft.questions.map((question) => [question.id, question]));
  document.querySelectorAll("[data-question-tags]").forEach((element) => {
    const id = element.dataset.questionTags;
    if (questions[id] && state.tagEditor !== id) element.innerHTML = renderTagContents(questions[id]);
  });
}

function renderTagStatus() {
  const tags = state.reviewTags;
  if (!tags) return "";
  const storageWarning = tags.storageError ? `<div class="review-banner warn" role="alert">${escapeHtml(tags.storageError)}</div>` : "";
  if (tags.status === "loading") return storageWarning + '<div class="review-banner" role="status">Loading experimental era and region suggestions locally…</div>';
  if (tags.status === "unavailable") {
    return storageWarning + `<div class="review-banner warn" role="status"><strong>Era and region suggestions unavailable.</strong> ${escapeHtml(tags.error || "Try again after setting up the local model.")}
      <button type="button" class="button secondary small" data-tag-retry>Retry</button></div>`;
  }
  return storageWarning + '<div class="review-banner">Era and region labels are experimental suggestions for History, Literature and Fine Arts. Edit them per question; changes last only in this browser tab and do not affect scoring.</div>';
}

function setReviewTab(tab, focus = false) {
  if (!REVIEW_TABS.includes(tab)) return;
  state.reviewTab = tab;
  for (const name of REVIEW_TABS) {
    const active = name === tab;
    const button = byId(`review-tab-${name}`);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
    byId(`review-panel-${name}`).hidden = !active;
  }
  if (tab !== "distribution") {
    byId(`review-notes-slot-${tab}`).appendChild(byId("review-shared-notes"));
  }
  if (focus) byId(`review-tab-${tab}`).focus();
}

function rememberReviewPlacement() {
  state.reviewHistory = state.reviewHistory || [];
  state.reviewFuture = [];
  state.reviewHistory.push(JSON.stringify(state.layouts));
  if (state.reviewHistory.length > 50) state.reviewHistory.shift();
}

function markPacketsForReview(packetIndexes) {
  state.reviewNeeds = [...new Set([...(state.reviewNeeds || []), ...packetIndexes])]
    .filter((index) => Number.isInteger(index) && index >= 0);
}

let reviewDragId = null;
let reviewDragType = null;
let reviewDragFrom = null;

byId("packet-list").addEventListener("dragstart", (event) => {
  if (state.validatingReview || state.applyingSwap) { event.preventDefault(); return; }
  const cell = event.target.closest("[data-drag-id]");
  if (!cell) return;
  reviewDragId = cell.dataset.dragId;
  reviewDragType = cell.dataset.dragType;
  reviewDragFrom = Number(cell.dataset.dragFrom);
  event.dataTransfer?.setData("text/plain", reviewDragId);
});

byId("packet-list").addEventListener("dragover", (event) => {
  if (event.target.closest("[data-drag-id]")) event.preventDefault();
});

byId("packet-list").addEventListener("drop", (event) => {
  if (state.validatingReview || state.applyingSwap) return;
  const target = event.target.closest("[data-drag-id]");
  if (!target || !reviewDragId || !state.layouts) return;
  event.preventDefault();
  const destination = Number(target.dataset.dragFrom);
  const destinationType = target.dataset.dragType;
  if (reviewDragType !== destinationType) return;
  const sourceItems = state.layouts[reviewDragFrom][reviewDragType];
  const sourceIndex = sourceItems.indexOf(reviewDragId);
  if (sourceIndex < 0) return;
  rememberReviewPlacement();
  sourceItems.splice(sourceIndex, 1);
  const destinationItems = state.layouts[destination][destinationType];
  const targetIndex = destinationItems.indexOf(target.dataset.dragId);
  destinationItems.splice(targetIndex < 0 ? destinationItems.length : targetIndex, 0, reviewDragId);
  state.dirty = true;
  markPacketsForReview([reviewDragFrom, destination]);
  reviewDragId = null;
  reviewDragType = null;
  reviewDragFrom = null;
  renderReview();
});

byId("packet-list").addEventListener("click", (event) => {
  const tab = event.target.closest("[data-review-tab]");
  if (tab) setReviewTab(tab.dataset.reviewTab);
  const reference = event.target.closest("[data-distribution-reference]");
  if (reference) {
    event.preventDefault();
    setReviewTab("distribution");
    const target = byId(reference.dataset.distributionReference);
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center" });
    }
  }
});

byId("packet-list").addEventListener("keydown", (event) => {
  const tab = event.target.closest("[data-review-tab]");
  if (!tab) return;
  const index = REVIEW_TABS.indexOf(tab.dataset.reviewTab);
  let next;
  if (event.key === "ArrowRight") next = (index + 1) % REVIEW_TABS.length;
  else if (event.key === "ArrowLeft") next = (index + REVIEW_TABS.length - 1) % REVIEW_TABS.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = REVIEW_TABS.length - 1;
  else return;
  event.preventDefault();
  setReviewTab(REVIEW_TABS[next], true);
});

function isUnreviewedSubcategorySuggestion(item) {
  return item.kind === "subcategory" && (!item.status || item.status === "unreviewed");
}

function concernItem(id) {
  return state.concerns[id]
    || state.payload.draft.packet_reviews[state.reviewPacket].suggestions.find((candidate) => candidate.id === id);
}

function groupStatus(items) {
  const statuses = items.map((item) => item.status || "unreviewed");
  return ["confirmed", "unreviewed", "resolved", "dismissed"].find((status) => statuses.includes(status));
}

// Repeated suggestions for the same question pair become one card; the underlying ids stay separate for saved state.
function groupConcernItems(items) {
  const groups = new Map();
  for (const item of items) {
    const ids = item.question_ids || [];
    const key = item.kind !== "note" && ids.length === 2 ? `pair:${[...ids].sort().join("|")}` : `id:${item.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()].map((members) => ({
    ...members[0],
    ids: members.map((item) => item.id),
    members,
    status: groupStatus(members),
    note: members.map((item) => item.note).find(Boolean) || "",
    preference: members.some((item) => item.preference),
    reasons: [...new Set(members.map((item) => item.reason).filter(Boolean))],
  }));
}

function questionTextExpanded() {
  return state.showQuestionText !== false;
}

function renderConcernsOverview() {
  const items = groupConcernItems(Object.values(state.concerns).filter((item) => !isUnreviewedSubcategorySuggestion(item)));
  if (!items.length) return "";
  const packets = state.payload.draft.packets;
  const questions = Object.fromEntries(state.payload.draft.questions.map((question) => [question.id, question]));
  const active = items.filter((item) => !["dismissed", "resolved"].includes(item.status));
  const history = items.filter((item) => ["dismissed", "resolved"].includes(item.status));
  const describe = (item) => item.note || item.reasons.join(" ") || (item.kind === "note" ? "Editor note" : "Suggested concern");
  return `<div class="review-banner concern-overview"><strong>Recorded concerns across packets: ${active.length} active${history.length ? ` · ${history.length} in history` : ""}</strong>
    ${active.length ? `<ul>${active.map((item) => `<li><button type="button" class="link-button" data-concern-packet="${item.packet}" data-concern-tab="${item.kind === "note" ? "manual" : "conflicts"}">${escapeHtml(packets[item.packet]?.name || `Packet ${item.packet + 1}`)}</button>
      · ${escapeHtml(concernStatusLabel(item.status))} — ${escapeHtml(describe(item))}
      ${(item.question_ids || []).map((id) => renderQuestionContext(id, questions)).join("")}</li>`).join("")}</ul>` : '<p>No recorded concerns are active.</p>'}
    ${history.length ? `<details><summary>Resolved and dismissed history (${history.length})</summary><ul>
      ${history.map((item) => `<li data-concern-id="${escapeHtml(item.id)}" data-concern-ids="${escapeHtml(item.ids.join(","))}">
        <button type="button" class="link-button" data-concern-packet="${item.packet}" data-concern-tab="${item.kind === "note" ? "manual" : "conflicts"}">${escapeHtml(packets[item.packet]?.name || `Packet ${item.packet + 1}`)}</button>
        · ${escapeHtml(concernStatusLabel(item.status))} — ${escapeHtml(describe(item))}
        <button type="button" class="button secondary small" data-concern-restore="${escapeHtml(item.id)}" data-concern-ids="${escapeHtml(item.ids.join(","))}">${item.status === "dismissed" ? "Restore" : "Reopen"}</button>
        ${(item.question_ids || []).map((id) => renderQuestionContext(id, questions)).join("")}
        ${item.status === "resolved" ? pairSeverityControl(item, item.ids.join(","), true) : ""}
      </li>`).join("")}
    </ul></details>` : ""}</div>`;
}

function concernStatusLabel(status) {
  return ({
    unreviewed: "Not reviewed",
    confirmed: "Kept as a concern · open",
    dismissed: "Dismissed",
    resolved: "Resolved",
  })[status] || "Not reviewed";
}

function concernSeverity(item) {
  if (item.severity === "none" || item.severity === "soft" || item.severity === "hard") return item.severity;
  return item.preference ? "soft" : "none";
}

function pairSeverityControl(item, ids, history = false) {
  if ((item.question_ids || []).length !== 2) return "";
  const severity = concernSeverity(item);
  const idPrefix = history ? "data-history-severity" : "data-concern-severity";
  return `<label class="inline-check">Pair choice
    <select ${idPrefix}="${escapeHtml(ids)}">
      <option value="none"${severity === "none" ? " selected" : ""}>Not a conflict</option>
      <option value="soft"${severity === "soft" ? " selected" : ""}>Soft conflict — prefer separation</option>
      <option value="hard"${severity === "hard" ? " selected" : ""}>Hard conflict — keep apart</option>
    </select>
  </label>
  <p class="small muted-text">Soft pairs may share a packet; hard pairs are prevented from sharing in future reruns. Hard infeasibility is reported instead of silently ignored.</p>`;
}

function renderMarksSummary() {
  const open = state.marks.filter((mark) => mark.status === "open");
  const resolved = state.marks.filter((mark) => mark.status === "resolved");
  if (!open.length && !resolved.length) return "";
  const row = (mark) => `<li class="${mark.status}">
    <button type="button" class="link-button" data-mark-jump="${escapeHtml(mark.question_id)}">${escapeHtml(locationLabel(mark.question_id))}</button>
    ${mark.other_id ? ` ↔ <button type="button" class="link-button" data-mark-jump="${escapeHtml(mark.other_id)}">${escapeHtml(locationLabel(mark.other_id))}</button>` : ""}
    ${mark.note ? `<span class="mark-note-text">— ${escapeHtml(mark.note)}</span>` : ""}
    ${mark.status === "resolved" ? '<em class="small muted-text">resolved</em>' : ""}
  </li>`;
  return `<div class="review-banner mark-summary"><strong>Your ⚑ editor marks: ${open.length} open${resolved.length ? ` · ${resolved.length} resolved` : ""}</strong>
    <p>These are your own follow-up notes, separate from generated suggestions. They do not affect scores or hard-rule validation.</p>
    <ul>${[...open, ...resolved].map(row).join("")}</ul></div>`;
}

function renderDistribution(review) {
  const quotas = review.quotas.map((quota) => {
    const target = quota.maximum == null ? `at least ${quota.minimum}`
      : quota.minimum === quota.maximum ? `exactly ${quota.minimum}`
      : `${quota.minimum}–${quota.maximum}`;
    return `<li>${escapeHtml(quota.type)} · ${escapeHtml(quota.category)}${quota.subcategory ? ` / ${escapeHtml(quota.subcategory)}` : ""}: ${quota.actual} (required ${target})</li>`;
  }).join("");
  const composition = review.composition.map((row) =>
    `<li>${escapeHtml(row.category)} / ${escapeHtml(row.subcategory)}: ${row.tossups} tossups, ${row.bonuses} bonuses</li>`).join("");
  const patterns = state.payload.draft.distribution_patterns.map((rule) =>
    `<li>${escapeHtml(isSimpleRule(rule) ? ruleSentence(rule) : describeOtherRule(rule))}</li>`).join("");
  const referenceByError = new Map((review.separation_references || []).map((item) => [item.error, item]));
  const errors = review.errors.map((error) => {
    const reference = referenceByError.get(error);
    const anchor = reference ? ` id="${escapeHtml(reference.anchor)}" tabindex="-1"` : "";
    return `<li${anchor}>${escapeHtml(error)}</li>`;
  }).join("");
  return `<article class="card"><h3>Distribution Check</h3>
    <p>${review.tossups.actual} / ${review.tossups.required} tossups · ${review.bonuses.actual} / ${review.bonuses.required} bonuses</p>
    ${state.dirty ? '<p class="review-banner warn">Placements have changed. Recalculate to update this check and the potential conflicts.</p>' : ""}
    ${review.errors.length ? `<ul>${errors}</ul>` : '<p>Packet-level hard rules pass.</p>'}
    ${quotas ? `<details><summary>Category requirements and counts</summary><ul>${quotas}</ul></details>` : ""}
    ${patterns ? `<details><summary>Additional distribution requirements</summary><ul>${patterns}</ul></details>` : ""}
    ${composition ? `<details><summary>All category and subcategory counts</summary><ul>${composition}</ul></details>` : ""}
    <p class="small muted-text">Set-wide rules and leftovers are reported above. Editorial suggestions are not hard-rule violations.</p></article>`;
}

function renderConcerns(packetIndex, review, questions) {
  const statusFilter = state.conflictStatusFilter || "all";
  const pairFilter = state.conflictPairFilter || "all";
  const categoryFilter = state.conflictCategoryFilter || "all";
  const conflictLimit = state.conflictLimit || 20;
  const recorded = Object.values(state.concerns).filter((item) =>
    item.packet === packetIndex && item.kind !== "note" && !isUnreviewedSubcategorySuggestion(item)
  );
  const suggestions = review.suggestions.map((item) => ({
    ...item, packet: packetIndex, status: "unreviewed", note: "", ...state.concerns[item.id],
  })).filter((item) => !isUnreviewedSubcategorySuggestion(item));
  const suggestedIds = new Set(suggestions.map((item) => item.id));
  const groups = groupConcernItems([...suggestions, ...recorded.filter((item) => !suggestedIds.has(item.id))]);
  const activeItems = groups.filter((item) => !["dismissed", "resolved"].includes(item.status));
  const dismissedItems = groups.filter((item) => item.status === "dismissed");
  const labels = { subcategory: "Earlier subcategory concern", alternate: "Alternate subcategory", theme: "Possible theme", arrangement: "Category clustering", pairing: "Corresponding tossup and bonus" };
  const titleOf = (item) => item.members.length > 1
    ? `Question pair · ${item.members.length} reasons`
    : labels[item.kind] || "Suggested concern";
  const reasonsOf = (item) => item.members.length > 1
    ? `<ul class="concern-reasons">${item.members.map((member) => `<li><b>${escapeHtml(labels[member.kind] || "Suggested concern")}:</b> ${escapeHtml(member.reason || "")}</li>`).join("")}</ul>`
    : `<p>${escapeHtml(item.reason || "")}</p>`;
  const renderItem = (item) => {
    const stale = !item.ids.some((id) => suggestedIds.has(id));
    const status = item.status || "unreviewed";
    const actions = status === "confirmed"
      ? `<button type="button" class="button secondary small" data-concern-status="resolved" title="You addressed this concern; it moves to history.">Resolved: I fixed this</button>
         <button type="button" class="button secondary small" data-concern-status="dismissed" title="Hide this from the active list; you can restore it later.">Dismiss</button>`
      : `<button type="button" class="button secondary small" data-concern-status="confirmed" title="You agree this is a real concern; it stays open until resolved.">Keep as a concern</button>
         <button type="button" class="button secondary small" data-concern-status="dismissed" title="Hide this from the active list; you can restore it later.">Dismiss</button>`;
    return `<li class="concern-item" data-concern-id="${escapeHtml(item.id)}" data-concern-ids="${escapeHtml(item.ids.join(","))}">
      <div class="concern-title"><strong>${escapeHtml(titleOf(item))}</strong><span class="concern-status">${escapeHtml(concernStatusLabel(status))}</span>${stale ? '<span class="concern-status">No longer suggested</span>' : ""}</div>
      ${reasonsOf(item)}
      ${(item.question_ids || []).map((id) => renderQuestionContext(id, questions)).join("")}
      <label>Editor note <input class="concern-note" maxlength="500" value="${escapeHtml(item.note || "")}"></label>
      ${(item.question_ids || []).length === 2 && status === "confirmed" ? pairSeverityControl(item, item.ids.join(",")) : ""}
      <div class="actions">${actions}
        <button type="button" class="button secondary small" data-concern-save>Save note</button>
        ${(item.question_ids || []).length === 2 ? `<button type="button" class="button secondary small" data-concern-suggest ${state.dirty ? "disabled" : ""}>Suggest swaps</button>` : ""}
      </div>${renderSwapPreview(questions, pairKey(item.question_ids))}</li>`;
  };
  const categories = [...new Set(activeItems.flatMap((item) =>
    (item.question_ids || []).map((id) => questions[id]?.category).filter(Boolean)
  ))].sort();
  const filteredItems = activeItems.filter((item) => {
    const statusMatches = statusFilter === "all" ||
      item.status === statusFilter ||
      (statusFilter === "active" && ["unreviewed", "confirmed"].includes(item.status));
    const pairMatches = pairFilter === "all" ||
      (pairFilter === "pair" && (item.question_ids || []).length === 2) ||
      (pairFilter === "single" && (item.question_ids || []).length !== 2);
    const categoryMatches = categoryFilter === "all" ||
      (item.question_ids || []).some((id) => questions[id]?.category === categoryFilter);
    return statusMatches && pairMatches && categoryMatches;
  });
  const visibleItems = filteredItems.slice(0, conflictLimit);
  const filters = `<div class="field-grid three conflict-filters">
    <label>Status
      <select data-conflict-filter="status">
        <option value="all"${statusFilter === "all" ? " selected" : ""}>All</option>
        <option value="active"${statusFilter === "active" ? " selected" : ""}>Active</option>
        <option value="unreviewed"${statusFilter === "unreviewed" ? " selected" : ""}>Not reviewed</option>
        <option value="confirmed"${statusFilter === "confirmed" ? " selected" : ""}>Kept</option>
      </select>
    </label>
    <label>Pair type
      <select data-conflict-filter="pair">
        <option value="all"${pairFilter === "all" ? " selected" : ""}>All pairs</option>
        <option value="pair"${pairFilter === "pair" ? " selected" : ""}>Question pairs</option>
        <option value="single"${pairFilter === "single" ? " selected" : ""}>Single-question notes</option>
      </select>
    </label>
    <label>Category
      <select data-conflict-filter="category">
        <option value="all"${categoryFilter === "all" ? " selected" : ""}>All categories</option>
        ${categories.map((category) => `<option value="${escapeHtml(category)}"${categoryFilter === category ? " selected" : ""}>${escapeHtml(category)}</option>`).join("")}
      </select>
    </label>
  </div>`;
  const loadMore = filteredItems.length > visibleItems.length
    ? `<button type="button" class="button secondary small" data-conflict-more>Show ${Math.min(20, filteredItems.length - visibleItems.length)} more (${filteredItems.length - visibleItems.length} remaining)</button>`
    : "";
  const rows = visibleItems.map(renderItem).join("");
  const dismissed = dismissedItems.length
    ? `<details class="concern-history"><summary>Dismissed suggestions (${dismissedItems.length})</summary><ul>
        ${dismissedItems.map((item) => `<li class="concern-item" data-concern-id="${escapeHtml(item.id)}" data-concern-ids="${escapeHtml(item.ids.join(","))}">
          <strong>${escapeHtml(titleOf(item))}</strong> · Dismissed
          ${reasonsOf(item)}
          ${(item.question_ids || []).map((id) => renderQuestionContext(id, questions)).join("")}
          <button type="button" class="button secondary small" data-concern-restore="${escapeHtml(item.id)}" data-concern-ids="${escapeHtml(item.ids.join(","))}">Restore to review</button>
        </li>`).join("")}
      </ul></details>` : "";
  const references = (review.separation_references || []).map((item) =>
    `<li class="concern-item rule-reference">
      <div class="concern-title"><strong>Repeated subcategory · hard-rule reference</strong><span class="concern-status">Not a separate concern</span></div>
      <p>${escapeHtml(item.reason)} This pair also violates an enabled tossup–bonus separation rule.</p>
      ${(item.question_ids || []).map((id) => renderQuestionContext(id, questions)).join("")}
      <a class="link-button" href="#${escapeHtml(item.anchor)}" data-distribution-reference="${escapeHtml(item.anchor)}">See the authoritative error in Distribution Check</a>
    </li>`).join("");
  return `<article class="card"><h3>Review potential auto-detected conflicts</h3>
    <p class="small muted-text">These generated prompts are not proof of an editorial problem. Each question pair appears once, with every reason listed; your choice applies to the whole pair.</p>
    <ul class="small muted-text concern-explainer">
      <li><b>Not reviewed:</b> nothing decided yet.</li>
      <li><b>Keep as a concern:</b> you agree it is a real problem; it stays open.</li>
      <li><b>Dismiss:</b> not a problem; moved to the dismissed list, where you can restore it.</li>
      <li><b>Resolved: I fixed this:</b> you addressed a kept concern; it moves to history.</li>
    </ul>
    <label class="inline-check"><input type="checkbox" data-question-text-toggle ${questionTextExpanded() ? "checked" : ""}> Show question text</label>
    ${filters}
    ${references ? `<h4>Hard-rule references</h4><ul class="concern-list">${references}</ul>` : ""}
    ${rows ? `<ul class="concern-list">${rows}</ul>${loadMore}` : '<p>No active suggestions match these filters. Hard-rule violations, if any, remain listed under Distribution Check.</p>'}
    ${dismissed}</article>`;
}

function renderEditorNotes(packetIndex, questions) {
  const notes = Object.values(state.concerns)
    .filter((item) => item.packet === packetIndex && item.kind === "note" && !["dismissed", "resolved"].includes(item.status));
  const rows = notes.map((item) => `<li class="concern-item editor-note" data-concern-id="${escapeHtml(item.id)}">
    <div class="concern-title"><strong>Editor note</strong><span class="concern-status">${escapeHtml(concernStatusLabel(item.status))}</span></div>
    ${(item.question_ids || []).map((id) => renderQuestionContext(id, questions)).join("")}
    <label>Observation <input class="concern-note" maxlength="500" value="${escapeHtml(item.note || "")}"></label>
    ${(item.question_ids || []).length === 2 && item.status === "confirmed" ? pairSeverityControl(item, item.id) : ""}
    <div class="actions"><button type="button" class="button secondary small" data-concern-status="resolved">Resolved: I fixed this</button>
      <button type="button" class="button secondary small" data-concern-save>Save note</button>
      ${(item.question_ids || []).length === 2 ? `<button type="button" class="button secondary small" data-concern-suggest ${state.dirty ? "disabled" : ""}>Suggest swaps</button>` : ""}</div>
    ${renderSwapPreview(questions, pairKey(item.question_ids))}
  </li>`).join("");
  const choices = [...state.layouts[packetIndex].tossups, ...state.layouts[packetIndex].bonuses]
    .map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(`${locationLabel(id)} · ${answerPreview(questions[id])}`)}</option>`).join("");
  const markEditor = state.markEditor ? renderMarkEditor(state.markEditor.questionId, questions) : "";
  return `<article class="card editor-notes-card"><h3>Editor notes and question marks</h3>
    <p class="small muted-text">Use an editor note for your own observation, or use ⚑ on a question to flag it for follow-up. Pair choices do not become constraints until you use the Soft or Hard conflict setting.</p>
    <label>Question to mark <select id="mark-question"><option value="">Choose a question</option>${choices}</select></label>
    <button type="button" class="button secondary small" data-mark-select-open>Add or edit question mark</button>
    ${markEditor}
    ${rows ? `<ul class="concern-list">${rows}</ul>` : '<p>No editor notes for this packet yet.</p>'}
    <div class="field-grid two">
      <label>First question (optional) <select id="concern-first"><option value="">Packet-level note</option>${choices}</select></label>
      <label>Second question (optional) <select id="concern-second"><option value="">None</option>${choices}</select></label>
    </div>
    <label>Observation <input id="concern-new-note" maxlength="500" placeholder="What should be reviewed?"></label>
    <label>Pair choice (when two questions are selected)
      <select id="concern-new-severity">
        <option value="none">Not a conflict</option>
        <option value="soft">Soft conflict — prefer separation</option>
        <option value="hard">Hard conflict — keep apart</option>
      </select>
    </label>
    <button type="button" class="button secondary small" id="concern-add">Add editor note</button>
    <button type="button" class="button secondary small danger" data-reset-notes>Reset all notes and concerns…</button>
  </article>`;
}

function renderQuestionContext(id, questions) {
  const question = questions[id];
  if (!question) return "";
  return `<details class="concern-question"${questionTextExpanded() || state.tagEditor === id || state.tagFocusId === id ? " open" : ""}>
    <summary>${escapeHtml(locationLabel(id))} · ${escapeHtml(answerPreview(question))}</summary>
    <div class="question-context"><span class="topic-tag">${escapeHtml(question.category)} / ${escapeHtml(question.subcategory)}</span>${renderQuestionTags(question)}${renderQuestionText(question)}</div>
  </details>`;
}

function renderQuestionTags(question) {
  const tags = state.reviewTags;
  if (!tags || !["history", "literature", "fine arts"].includes(String(question.category).trim().toLowerCase())) return "";
  return `<div class="question-tags" data-question-tags="${escapeHtml(question.id)}">${renderTagContents(question)}</div>`;
}

function renderTagContents(question) {
  const tags = state.reviewTags;
  const override = Object.hasOwn(tags.overrides || {}, question.id) ? tags.overrides[question.id] : null;
  const suggested = Object.hasOwn(tags.questions || {}, question.id) ? tags.questions[question.id] : null;
  const selected = override || suggested || { eras: [], regions: [] };
  const labels = [["eras", "Era"], ["regions", "Region"]].flatMap(([key, name]) =>
    (selected[key] || []).map((value) => ` <span class="topic-tag">${name}: ${escapeHtml(value)} <span class="tag-origin">(${override ? "edited" : "suggested"})</span></span>`)).join("");
  const empty = !labels && tags.status === "ready" ? ` <span class="small muted-text">${override ? "No tags (edited)" : "No suggested tags"}</span>` : "";
  if (!tags.vocabulary) return labels + empty;
  const editing = state.tagEditor === question.id;
  const button = ` <button type="button" class="link-button tag-edit-button" data-tag-edit="${escapeHtml(question.id)}" aria-expanded="${editing}">${editing ? "Close tags" : "Edit tags"}</button>`;
  if (!editing) return labels + empty + button;
  const fields = [["eras", "Eras"], ["regions", "Regions"]].map(([key, name]) =>
    `<fieldset><legend>${name}</legend>${tags.vocabulary[key].map((value) =>
      `<label><input type="checkbox" data-tag-kind="${key}" value="${escapeHtml(value)}"${(selected[key] || []).includes(value) ? " checked" : ""}> ${escapeHtml(value)}</label>`).join("")}</fieldset>`).join("");
  return `${labels}${empty}${button}<div class="tag-editor" data-tag-editor="${escapeHtml(question.id)}">${fields}<button type="button" class="button secondary small" data-tag-save>Save tags</button> <span class="small muted-text">Saved only in this browser tab.</span></div>`;
}

function handleTagClick(event) {
  if (event.target.closest("[data-tag-retry]")) {
    requestReviewTags();
    return;
  }
  const edit = event.target.closest("[data-tag-edit]");
  if (edit) {
    const id = edit.dataset.tagEdit;
    state.tagEditor = state.tagEditor === id ? null : id;
    state.tagFocusId = id;
    renderReview();
    state.tagFocusId = null;
    const selector = state.tagEditor ? "[data-tag-editor]" : "[data-tag-edit]";
    const target = [...document.querySelectorAll(selector)].find((item) =>
      (item.dataset.tagEditor || item.dataset.tagEdit) === id && !item.closest("[hidden], details:not([open])"));
    if (state.tagEditor) target?.querySelector("input")?.focus(); else target?.focus();
    return;
  }
  const save = event.target.closest("[data-tag-save]");
  if (!save) return;
  const editor = save.closest("[data-tag-editor]");
  const id = editor.dataset.tagEditor;
  const selected = { eras: [], regions: [] };
  editor.querySelectorAll("input[data-tag-kind]:checked").forEach((input) => {
    if (selected[input.dataset.tagKind]) selected[input.dataset.tagKind].push(input.value);
  });
  const overrides = { ...state.reviewTags.overrides, [id]: selected };
  try {
    sessionStorage.setItem(TAG_SESSION_KEY, JSON.stringify({ pool_key: state.reviewTags.pool_key, overrides }));
  } catch (error) {
    setNotice(`Could not save session tags: ${error.message}`, "error");
    return;
  }
  state.reviewTags.overrides = overrides;
  state.tagEditor = null;
  state.tagFocusId = id;
  renderReview();
  state.tagFocusId = null;
  [...document.querySelectorAll("[data-tag-edit]")].find((item) =>
    item.dataset.tagEdit === id && !item.closest("[hidden], details:not([open])"))?.focus();
  setNotice("Tags saved for this browser tab.", "success");
}

function renderQuestionText(question) {
  return question.type === "tossup"
    ? `<p class="question-text">${formatText(question.question)}</p><p class="answer-text"><b>ANSWER:</b> ${formatText(question.answer)}</p>`
    : `<p class="question-text">${formatText(question.leadin)}</p>${question.parts.map((part, partIndex) => `<p class="question-text"><b>[${partIndex + 1}]</b> ${formatText(part.question)}</p><p class="answer-text"><b>ANSWER:</b> ${formatText(part.answer)}</p>`).join("")}`;
}

function pairKey(ids) {
  return [...(ids || [])].sort().join("|");
}

// Preview shown directly under the pair it was requested for; the page-level call renders it only when no card for that pair is visible.
function renderSwapPreview(questions, key = null) {
  if (!state.swapPreview) return "";
  const shown = state.swapPreview.pair === key;
  if (key !== null ? !shown : state.swapPreviewPlaced) return "";
  if (key !== null) state.swapPreviewPlaced = true;
  const { suggestions, total = suggestions.length, manual_candidates: manual = [] } = state.swapPreview;
  const packetName = (number) => state.payload.draft.packets[number - 1]?.name || `Packet ${number}`;
  const mean = selectedScoreBaseline();
  const scoreText = (change) => {
    const index = scoreIndex(change, mean);
    if (index === null) return "Penalty index change unavailable: random baseline is zero or missing.";
    return `Penalty index change ${index > 0 ? "+" : ""}${index.toFixed(2)} (${index < 0 ? "lower is better" : index > 0 ? "higher is worse" : "unchanged"})`;
  };
  const manualRows = manual.map((entry) => entry.candidates.length ? `<li>Instead of ${escapeHtml(locationLabel(entry.moving))}, consider swapping it by hand with:
    <ul>${entry.candidates.map((item) => `<li>${item.packet ? escapeHtml(locationLabel(item.id)) : "Unassigned"} · ${escapeHtml(answerPreview(questions[item.id]))} <span class="muted-text">(${escapeHtml(item.reason)})</span></li>`).join("")}</ul>
    ${entry.total > entry.candidates.length ? `<span class="small muted-text">${entry.total - entry.candidates.length} more not shown.</span>` : ""}</li>` : "").join("");
  const more = total > suggestions.length && suggestions.length < 20
    ? `<button type="button" class="button secondary small" data-swap-more>Show more (${Math.min(total, 20) - suggestions.length} more)</button>` : "";
  return `<div class="review-banner"><strong>Suggested swaps</strong>
    ${suggestions.length ? "<p>These pass the current hard rules, best penalty first. The estimated index change includes current soft pair preferences; the recalculated index after applying may differ. Review the affected packets for new concerns; nothing changes until you apply a swap.</p>" : ""}
    ${suggestions.length ? `<ul>${suggestions.map((item, index) => `<li>
      Swap ${escapeHtml(locationLabel(item.moving))} (${escapeHtml(answerPreview(questions[item.moving]))})
      with ${escapeHtml(locationLabel(item.replacement))} (${escapeHtml(answerPreview(questions[item.replacement]))}).
      <span class="small muted-text">${item.from_packet === item.to_packet ? `Within ${escapeHtml(packetName(item.from_packet))}` : `Moves between ${escapeHtml(packetName(item.from_packet))} and ${escapeHtml(packetName(item.to_packet))}`}.</span>
      <strong class="swap-delta">${scoreText(item.score_change)}</strong>
      ${item.impact.map((impact) => {
        const name = packetName(impact.packet);
        const recorded = Object.values(state.concerns).filter((concern) => concern.packet === impact.packet - 1 && ["confirmed", "unreviewed"].includes(concern.status));
        return `<p><strong>${escapeHtml(name)}:</strong> ${recorded.length} recorded open concern(s); ${impact.new_suggestions.length} newly suggested concern(s).
          ${recorded.slice(0, 3).map((concern) => `<br>Recorded: ${escapeHtml(concern.note || concern.reason || "Concern")}`).join("")}
          ${impact.new_suggestions.slice(0, 3).map((concern) => `<br>New prompt: ${escapeHtml(concern.reason)}`).join("")}</p>`;
      }).join("")}
      <button type="button" class="button secondary small" data-apply-swap="${index}">Apply this swap</button></li>`).join("")}</ul>${more}`
      : `<p>No valid automatic swap was found for this pair.${manualRows ? " These other questions are only candidates for moving by hand; they are not checked against the hard rules, so recalculate after any move." : ""}</p>${manualRows ? `<ul>${manualRows}</ul>` : ""}`}</div>`;
}

function renderLastSwap() {
  const swap = state.lastSwap;
  if (!swap || state.dirty || swap.after !== JSON.stringify(state.layouts)) return "";
  const now = Number(state.payload.draft.report.score.total);
  const mean = selectedScoreBaseline();
  const change = scoreIndex(now - swap.beforeScore, mean);
  const score = change === null
    ? "Penalty index unavailable: random baseline is zero or missing."
    : `Penalty index ${formatScoreIndex(swap.beforeScore, mean)} → ${formatScoreIndex(now, mean)} (${change > 0 ? "+" : ""}${change.toFixed(2)}; lower is better).`;
  return `<div class="review-banner good last-swap"><strong>Swap applied.</strong>
    ${score} Recheck the affected packets for new concerns.
    <button type="button" class="button secondary small" data-undo-swap>Undo swap</button></div>`;
}

// Escape everything, then restore only the <b>, <i> and <u> tags used in question text.
function formatText(value) {
  return escapeHtml(value).replace(/&lt;(\/?)(b|i|u)&gt;/gi, "<$1$2>");
}

function renderPacketTable(layout, packetIndex, questions) {
  const rows = [];
  const max = Math.max(layout.tossups.length, layout.bonuses.length);
  for (let index = 0; index < max; index += 1) {
    for (const [type, id] of [["TU", layout.tossups[index]], ["B", layout.bonuses[index]]]) {
      if (!id) continue;
      const question = questions[id];
      const answer = question.type === "tossup"
        ? question.answer
        : (question.parts || []).map((part) => part.answer).join(" / ");
      const questionText = question.type === "tossup"
        ? question.question
        : [question.leadin, ...(question.parts || []).map((part) => part.question)].filter(Boolean).join(" ");
      rows.push(`<tr data-qid="${escapeHtml(id)}" tabindex="-1">
        <td>${type} ${index + 1}</td>
        <td>${escapeHtml(question.category)} / ${escapeHtml(question.subcategory)}</td>
        <td>${renderQuestionTags(question) || "—"}</td>
        <td>${escapeHtml(questionText)}</td>
        <td>${escapeHtml(answer)}</td>
        <td>${marksTouching(id).length ? "⚑ Marked" : "—"}</td>
      </tr>`);
    }
  }
  return `<table class="review-table">
    <thead><tr><th scope="col">Question</th><th scope="col">Category</th><th scope="col">Era / region</th><th scope="col">Question</th><th scope="col">Answer</th><th scope="col">Status</th></tr></thead>
    <tbody>${rows.join("")}</tbody>
  </table>`;
}

// Tossup N and bonus N share a grid row so numbered pairs line up.
function renderPacketRows(layout, packetIndex, questions) {
  const rows = Math.max(layout.tossups.length, layout.bonuses.length);
  let html = `<h4 class="column-head">tossups · ${layout.tossups.length}</h4><h4 class="column-head">bonuses · ${layout.bonuses.length}</h4>`;
  for (let index = 0; index < rows; index += 1) {
    html += renderQuestionCell(layout.tossups[index], index, "tossups", packetIndex, questions);
    html += renderQuestionCell(layout.bonuses[index], index, "bonuses", packetIndex, questions);
  }
  return html;
}

function renderQuestionCell(id, index, type, packetIndex, questions) {
  const question = id === undefined ? null : questions[id];
  if (!question) return '<div class="question-cell empty"></div>';
  const body = renderQuestionText(question);
  const touching = marksTouching(id);
  const editing = state.markEditor?.questionId === id;
  const badge = touching.length
    ? `<span class="mark-badge" title="${escapeHtml(touching.map((mark) => mark.note).filter(Boolean).join(" · ") || "Marked as a possible conflict")}">⚑ Possible conflict</span>`
    : "";
  return `<div class="question-cell${touching.length ? " marked" : ""}" data-qid="${escapeHtml(id)}" data-drag-id="${escapeHtml(id)}" data-drag-type="${type}" data-drag-from="${packetIndex}" draggable="true" tabindex="-1"><div class="question-row">
      <span class="question-number">${String(index + 1).padStart(2, "0")}</span>
      <div class="question-main">
        <span class="topic-tag">${escapeHtml(question.category)} / ${escapeHtml(question.subcategory)}</span>${renderQuestionTags(question)}${badge}
        ${body}
      </div>
      <div class="question-actions">
        <button class="icon-button${touching.length || editing ? " active" : ""}" title="${editing ? "Editor mark form open" : "Add or edit an editor mark"}" aria-label="Add or edit editor mark" aria-expanded="${Boolean(editing)}" data-mark-open="${escapeHtml(id)}"><span aria-hidden="true">⚑</span> <span>Mark</span></button>
        <button class="icon-button" title="Move up" aria-label="Move up" data-order="up" data-packet="${packetIndex}" data-type="${type}" data-id="${escapeHtml(id)}">↑</button>
        <button class="icon-button" title="Move down" aria-label="Move down" data-order="down" data-packet="${packetIndex}" data-type="${type}" data-id="${escapeHtml(id)}">↓</button>
        <select class="move-select" aria-label="Move question to packet" data-move="${escapeHtml(id)}" data-type="${type}" data-from="${packetIndex}">
          <option value="${packetIndex}">Move…</option>
          ${state.payload.draft.packets.map((packet, destination) => destination === packetIndex ? "" : `<option value="${destination}">${escapeHtml(packet.name)}</option>`).join("")}
        </select>
      </div>
    </div></div>`;
}

function questionLocations() {
  const found = {};
  (state.layouts || []).forEach((layout, packet) => {
    layout.tossups.forEach((id, index) => { found[id] = { packet, type: "tossups", index }; });
    layout.bonuses.forEach((id, index) => { found[id] = { packet, type: "bonuses", index }; });
  });
  return found;
}

function locationLabel(id) {
  const place = state.locations[id];
  if (!place) return `${id} (not in a packet)`;
  const names = state.payload ? state.payload.draft.packets : [];
  const packet = names[place.packet] ? names[place.packet].name : `Packet ${place.packet + 1}`;
  return `${packet} · ${place.type === "tossups" ? "TU" : "B"} ${place.index + 1}`;
}

function plainText(value) {
  return String(value || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

function fullAnswer(question) {
  if (!question) return "";
  const answers = question.type === "tossup" ? [question.answer] : (question.parts || []).map((part) => part.answer);
  return answers.map(plainText).filter(Boolean).join(" / ");
}

function answerPreview(question, limit = 80) {
  const text = fullAnswer(question);
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

function marksTouching(id) {
  return state.marks.filter((mark) => mark.status === "open" && (mark.question_id === id || mark.other_id === id));
}

function openMarkCount(packetIndex) {
  const ids = new Set();
  state.marks.filter((mark) => mark.status === "open").forEach((mark) => {
    [mark.question_id, mark.other_id].forEach((id) => {
      if (id && state.locations[id] && state.locations[id].packet === packetIndex) ids.add(id);
    });
  });
  return ids.size;
}

async function refreshMarks() {
  try {
    state.marks = (await api("/api/marks", {})).marks;
  } catch (error) {
    setNotice(`Could not load review marks: ${error.message}`, "error");
    return;
  }
  if (state.view === "review") renderReview();
}

function renderMarkEditor(id, questions) {
  const existing = state.marks.find((mark) => mark.question_id === id && mark.status !== "removed");
  const partner = existing ? existing.other_id : "";
  const existingPair = partner ? Object.values(state.concerns).find((item) =>
    item.question_ids?.length === 2 &&
    item.question_ids.includes(id) &&
    item.question_ids.includes(partner)
  ) : null;
  const existingSeverity = existingPair ? concernSeverity(existingPair) : "none";
  const options = Object.keys(state.locations).filter((other) => other !== id).map((other) =>
    `<option value="${escapeHtml(other)}"${other === partner ? " selected" : ""} title="${escapeHtml(fullAnswer(questions[other]))}">${escapeHtml([
      locationLabel(other),
      questions[other] ? `${questions[other].category} / ${questions[other].subcategory}` : "",
      answerPreview(questions[other]),
    ].filter(Boolean).join(" — "))}</option>`).join("");
  return `<div class="mark-editor" data-mark-editor="${escapeHtml(id)}" data-mark-id="${escapeHtml(existing ? existing.mark_id : "")}">
    <p><strong>Editor mark:</strong> your own follow-up note, separate from generated suggestions. It does not affect scores or hard-rule validation.</p>
    <label>Possible conflict with <select class="mark-other"><option value="">(no specific question)</option>${options}</select></label>
    <label>Note <textarea class="mark-note" maxlength="500" rows="2" placeholder="Optional: what overlaps or why this worries you">${escapeHtml(existing ? existing.note : "")}</textarea></label>
    <label>Pair choice <select class="mark-severity">
      <option value="none"${existingSeverity === "none" ? " selected" : ""}>Not a conflict</option>
      <option value="soft"${existingSeverity === "soft" ? " selected" : ""}>Soft conflict — prefer separation</option>
      <option value="hard"${existingSeverity === "hard" ? " selected" : ""}>Hard conflict — keep apart</option>
    </select></label>
    <div class="mark-buttons">
      <button type="button" class="button small primary" data-mark-save>Save mark</button>
      ${existing ? `<button type="button" class="button small secondary" data-mark-status="${existing.status === "open" ? "resolved" : "open"}" data-mark-target="${escapeHtml(existing.mark_id)}">${existing.status === "open" ? "Mark resolved" : "Reopen"}</button>
      <button type="button" class="button small secondary" data-mark-status="removed" data-mark-target="${escapeHtml(existing.mark_id)}">Remove</button>` : ""}
      <button type="button" class="button small secondary" data-mark-cancel>Close</button>
      <span class="small muted-text" aria-live="polite" data-mark-status-text></span>
    </div>
  </div>`;
}

async function saveMark(editor, status) {
  const note = editor.querySelector(".mark-note");
  const other = editor.querySelector(".mark-other");
  const severity = editor.querySelector(".mark-severity")?.value || "none";
  const body = { note: note.value, other_id: other.value || null };
  if (editor.dataset.markId) body.mark_id = editor.dataset.markId; else body.question_id = editor.dataset.markEditor;
  if (status) body.status = status;
  if (severity === "hard" && other.value) body.also_label = "similar";
  try {
    state.marks = (await api("/api/mark", body)).marks;
    if (other.value) {
      const first = editor.dataset.markEditor;
      const ids = [first, other.value].sort();
      const id = `note:${ids.join("|")}`;
      state.concerns[id] = {
        id, packet: state.reviewPacket, kind: "note", reason: "",
        note: note.value, question_ids: [first, other.value],
        status: status === "resolved" ? "resolved" : "confirmed",
        severity, preference: severity === "soft",
      };
    }
    state.markEditor = null;
    renderReview();
    scheduleAutosave();
    setNotice(
      status === "resolved" ? "Editor mark resolved." :
      status === "removed" ? "Editor mark removed." :
      status === "open" ? "Editor mark reopened." :
      "Editor mark saved.",
      "success",
    );
  } catch (error) { setNotice(error.message, "error"); }
}

// Clears every concern status, editor note and ⚑ mark so nothing returns after a reload.
async function resetReviewNotes(button) {
  const marks = state.marks.filter((mark) => mark.status !== "removed");
  const count = Object.keys(state.concerns).length;
  if (!window.confirm(`Permanently reset ${count} recorded concern(s) and note(s) and remove ${marks.length} ⚑ mark(s) in all packets? This cannot be undone and nothing will be restored when you reload.`)) return;
  setBusy(button, true, "Resetting…");
  try {
    for (const mark of marks) state.marks = (await api("/api/mark", { mark_id: mark.mark_id, status: "removed" })).marks;
    state.concerns = {};
    state.markEditor = null;
    renderReview();
    await flushAutosave();
    setNotice("All notes, concerns and marks were reset.", "success");
  } catch (error) {
    renderReview();
    scheduleAutosave();
    setNotice(`Could not finish resetting: ${error.message}. Changes may not survive a reload; try resetting again.`, "error");
  } finally { setBusy(button, false); }
}

function requestSwaps(button, request, pair) {
  const before = JSON.stringify(state.layouts);
  setBusy(button, true, "Finding swaps…");
  api("/api/suggest-swaps", request).then((result) => {
    if (before !== JSON.stringify(state.layouts)) throw new Error("Placements changed; request suggestions again.");
    state.swapPreview = { ...result, before, pair, request };
    renderReview();
  }).catch((error) => setNotice(error.message, "error"))
    .finally(() => setBusy(button, false));
}

function restoreConcern(ids) {
  const items = ids.filter((id) => state.concerns[id]);
  if (!items.length) return;
  state.reviewPacket = state.concerns[items[0]].packet;
  state.reviewTab = state.concerns[items[0]].kind === "note" ? "manual" : "conflicts";
  for (const id of items) {
    const item = state.concerns[id];
    state.concerns[id] = {
      ...item,
      status: item.status === "resolved" || item.kind === "note" ? "confirmed" : "unreviewed",
      severity: item.status === "resolved" ? concernSeverity(item) : "none",
      preference: item.status === "resolved" && concernSeverity(item) === "soft",
    };
  }
  renderReview();
}

function handleMarkClick(event) {
  const open = event.target.closest("[data-mark-open]");
  const selectOpen = event.target.closest("[data-mark-select-open]");
  if (open || selectOpen) {
    const questionId = open ? open.dataset.markOpen : byId("mark-question").value;
    if (!questionId) {
      setNotice("Choose a question to mark.", "error");
      return;
    }
    state.markEditor = state.markEditor && state.markEditor.questionId === questionId ? null : { questionId };
    renderReview();
    const editor = document.querySelector("[data-mark-editor]");
    if (editor) editor.scrollIntoView({ block: "nearest" });
    return;
  }
  const jump = event.target.closest("[data-mark-jump]");
  if (jump) {
    const place = state.locations[jump.dataset.markJump];
    if (!place) return;
    state.reviewPacket = place.packet;
    state.reviewTab = "manual";
    renderReview();
    const cell = [...document.querySelectorAll("[data-qid]")].find((item) => item.dataset.qid === jump.dataset.markJump);
    if (cell) {
      cell.focus({ preventScroll: true });
      cell.scrollIntoView({ block: "center" });
      cell.classList.add("mark-flash");
    }
    return;
  }
  const editor = event.target.closest("[data-mark-editor]");
  if (!editor) return;
  if (event.target.closest("[data-mark-cancel]")) {
    state.markEditor = null;
    renderReview();
  } else if (event.target.closest("[data-mark-save]")) {
    saveMark(editor, null);
  } else {
    const change = event.target.closest("[data-mark-status]");
    if (change) saveMark(editor, change.dataset.markStatus);
  }
}
byId("packet-list").addEventListener("click", handleMarkClick);
byId("review-summary").addEventListener("click", handleMarkClick);
byId("packet-list").addEventListener("click", handleTagClick);
byId("review-summary").addEventListener("click", handleTagClick);
byId("review-summary").addEventListener("click", (event) => {
  const reviewed = event.target.closest("[data-review-needs-clear]");
  if (reviewed) {
    const index = Number(reviewed.dataset.reviewNeedsClear);
    state.reviewNeeds = (state.reviewNeeds || []).filter((packet) => packet !== index);
    renderReview();
    scheduleAutosave();
    setNotice("Packet review completed.", "success");
    return;
  }
  const restore = event.target.closest("[data-concern-restore]");
  if (restore) {
    restoreConcern((restore.dataset.concernIds || restore.dataset.concernRestore).split(","));
    return;
  }
  const button = event.target.closest("[data-concern-packet]");
  if (!button) return;
  const packet = Number(button.dataset.concernPacket);
  if (packet < 0 || packet >= state.layouts.length) return;
  state.reviewPacket = packet;
  state.reviewTab = button.dataset.concernTab || "conflicts";
  renderReview();
});
byId("review-summary").addEventListener("change", (event) => {
  const severity = event.target.closest("[data-history-severity]");
  if (!severity) return;
  for (const id of severity.dataset.historySeverity.split(",")) {
    const item = state.concerns[id];
    if (item && item.status === "resolved") {
      item.severity = severity.value;
      item.preference = severity.value === "soft";
    }
  }
});
byId("packet-list").addEventListener("change", (event) => {
  const view = event.target.closest("[data-review-view]");
  if (view?.dataset?.reviewView !== undefined) {
    state.reviewViewMode = view.value === "table" ? "table" : "cards";
    renderReview();
    scheduleAutosave();
    return;
  }
  const filter = event.target.closest("[data-conflict-filter]");
  if (filter?.dataset?.conflictFilter) {
    if (filter.dataset.conflictFilter === "status") state.conflictStatusFilter = filter.value;
    if (filter.dataset.conflictFilter === "pair") state.conflictPairFilter = filter.value;
    if (filter.dataset.conflictFilter === "category") state.conflictCategoryFilter = filter.value;
    state.conflictLimit = 20;
    renderReview();
    return;
  }
  const severity = event.target.closest("[data-concern-severity]");
  if (severity?.dataset?.concernSeverity) {
    for (const id of severity.dataset.concernSeverity.split(",")) {
      const item = state.concerns[id];
      if (item) {
        item.severity = severity.value;
        item.preference = severity.value === "soft";
        state.concerns[id] = item;
      }
    }
  }
  const toggle = event.target.closest("[data-question-text-toggle]");
  if (!toggle) return;
  state.showQuestionText = toggle.checked;
  renderReview();
});
byId("packet-list").addEventListener("click", (event) => {
  const regenerate = event.target.closest("[data-regenerate-packet]");
  if (regenerate) {
    if (!state.layouts || state.validatingReview || state.applyingSwap) return;
    const packet = state.reviewPacket;
    const before = JSON.stringify(state.layouts);
    state.validatingReview = true;
    setBusy(regenerate, true, "Regenerating…");
    api("/api/regenerate-packet", { packet_index: packet, packets: JSON.parse(before) })
      .then((payload) => {
        rememberReviewPlacement();
        markPacketsForReview([packet]);
        updateRunState(payload, true);
        setNotice("Packet reordered and draft recalculated. Recheck its conflicts and distribution.", "success");
      })
      .catch((error) => setNotice(error.message, "error"))
      .finally(() => { state.validatingReview = false; setBusy(regenerate, false); renderReview(); });
    return;
  }
  const historyButton = event.target.closest("[data-review-history]");
  if (historyButton) {
    if (state.validatingReview || state.applyingSwap) return;
    const action = historyButton.dataset.reviewHistory;
    if (action === "undo" && state.reviewHistory?.length) {
      state.reviewFuture = state.reviewFuture || [];
      state.reviewFuture.push(JSON.stringify(state.layouts));
      state.layouts = JSON.parse(state.reviewHistory.pop());
      state.dirty = true;
      markPacketsForReview(state.layouts.map((_layout, index) => index));
      renderReview();
    } else if (action === "redo" && state.reviewFuture?.length) {
      state.reviewHistory = state.reviewHistory || [];
      state.reviewHistory.push(JSON.stringify(state.layouts));
      state.layouts = JSON.parse(state.reviewFuture.pop());
      state.dirty = true;
      markPacketsForReview(state.layouts.map((_layout, index) => index));
      renderReview();
    }
    return;
  }
  const conflictMore = event.target.closest("[data-conflict-more]");
  if (conflictMore) {
    state.conflictLimit += 20;
    renderReview();
    return;
  }
  const restore = event.target.closest("[data-concern-restore]");
  if (restore) {
    restoreConcern((restore.dataset.concernIds || restore.dataset.concernRestore).split(","));
    return;
  }
  const suggest = event.target.closest("[data-concern-suggest]");
  if (suggest) {
    const row = suggest.closest("[data-concern-id]");
    const members = (row.dataset.concernIds || row.dataset.concernId).split(",").map(concernItem).filter(Boolean);
    const item = members.find((member) => member.kind === "alternate") || members[0];
    if (!item || state.dirty) return;
    requestSwaps(suggest, {
      first_id: item.question_ids[0], second_id: item.question_ids[1], kind: item.kind,
      preferred_pairs: Object.values(state.concerns).filter((entry) => concernSeverity(entry) === "soft" && entry.question_ids?.length === 2).map((entry) => entry.question_ids),
      hard_pairs: Object.values(state.concerns).filter((entry) => concernSeverity(entry) === "hard" && entry.question_ids?.length === 2).map((entry) => entry.question_ids),
      limit: 3,
    }, pairKey(item.question_ids));
    return;
  }
  const more = event.target.closest("[data-swap-more]");
  if (more && state.swapPreview && !state.dirty) {
    const { request, pair } = state.swapPreview;
    requestSwaps(more, { ...request, limit: Math.min(20, request.limit + 5) }, pair);
    return;
  }
  const reset = event.target.closest("[data-reset-notes]");
  if (reset) { resetReviewNotes(reset); return; }
  const undo = event.target.closest("[data-undo-swap]");
  if (undo && state.lastSwap) {
    if (state.validatingReview || state.applyingSwap) return;
    const swap = state.lastSwap;
    state.applyingSwap = true;
    setBusy(undo, true, "Undoing…");
    api("/api/review", { packets: swap.beforeLayouts }).then((payload) => {
      state.lastSwap = null;
      state.reviewNeeds = [];
      updateRunState(payload, true);
      setNotice("Swap undone and distribution revalidated.", "success");
    }).catch((error) => setNotice(error.message, "error"))
      .finally(() => { state.applyingSwap = false; setBusy(undo, false); renderReview(); });
    return;
  }
  const apply = event.target.closest("[data-apply-swap]");
  if (apply) {
    if (state.validatingReview || state.applyingSwap) return;
    const preview = state.swapPreview;
    const candidate = preview?.suggestions[Number(apply.dataset.applySwap)];
    if (!candidate || preview.before !== JSON.stringify(state.layouts)) {
      setNotice("Placements changed; request suggestions again.", "error");
      return;
    }
    if (!window.confirm("Apply this swap and revalidate the draft? Review the affected packets for new concerns.")) return;
    state.applyingSwap = true;
    setBusy(apply, true, "Applying…");
    const beforeLayouts = JSON.parse(preview.before);
    const beforeScore = Number(state.payload.draft.report.score.total);
    api("/api/review", { packets: candidate.layouts }).then((payload) => {
      updateRunState(payload, true);
      state.reviewNeeds = candidate.layouts
        .map((layout, index) => {
          const before = beforeLayouts[index];
          const beforeIds = new Set([...(before.tossups || []), ...(before.bonuses || [])]);
          const afterIds = new Set([...(layout.tossups || []), ...(layout.bonuses || [])]);
          const changed = [...beforeIds].some((id) => !afterIds.has(id)) ||
            [...afterIds].some((id) => !beforeIds.has(id));
          return changed ? index : null;
        })
        .filter((index) => index !== null);
      state.lastSwap = { beforeLayouts, beforeScore, after: JSON.stringify(state.layouts) };
      renderReview();
      setNotice("Swap applied and distribution revalidated. Recheck the affected packets.", "success");
    }).catch((error) => setNotice(error.message, "error"))
      .finally(() => { state.applyingSwap = false; setBusy(apply, false); });
    return;
  }
  const button = event.target.closest("[data-concern-status], [data-concern-save]");
  if (button) {
    const row = button.closest("[data-concern-id]");
    const members = (row.dataset.concernIds || row.dataset.concernId).split(",").map(concernItem).filter(Boolean);
    if (!members.length) return;
    const item = members[0];
    const current = groupStatus(members);
    const status = button.dataset.concernStatus || current || "unreviewed";
    const severityControl = row.querySelector("[data-concern-severity]");
    const severity = severityControl?.value || concernSeverity(item);
    let preference = severity === "soft";
    if (status === "dismissed" || status === "unreviewed") {
      preference = false;
    }
    const note = row.querySelector(".concern-note")?.value ?? item.note ?? "";
    for (const member of members) {
      state.concerns[member.id] = { ...member, packet: state.reviewPacket, status,
        severity: status === "dismissed" || status === "unreviewed" ? "none" : severity,
        preference, note };
    }
    renderReview();
    return;
  }
  if (event.target.id !== "concern-add") return;
  const note = byId("concern-new-note").value.trim();
  const first = byId("concern-first").value;
  const second = byId("concern-second").value;
  if (!note) { setNotice("Enter an observation before adding it.", "error"); return; }
  if (second && (!first || first === second)) { setNotice("Choose two different questions, or leave the second question blank.", "error"); return; }
  const id = `note:${crypto.randomUUID()}`;
  const severity = second ? (byId("concern-new-severity")?.value || "none") : "none";
  state.concerns[id] = {
    id, packet: state.reviewPacket, kind: "note", reason: "", note,
    question_ids: [first, second].filter(Boolean), status: "confirmed",
    severity, preference: severity === "soft",
  };
  renderReview();
});
byId("packet-list").addEventListener("input", (event) => {
  const row = event.target.closest("[data-concern-id]");
  if (!row || !event.target.matches(".concern-note")) return;
  const members = (row.dataset.concernIds || row.dataset.concernId).split(",").map(concernItem).filter(Boolean);
  const status = groupStatus(members);
  for (const item of members) {
    state.concerns[item.id] = {
      ...item, packet: state.reviewPacket, status: status || "unreviewed",
      note: row.querySelector(".concern-note").value,
      severity: concernSeverity(item),
      preference: concernSeverity(item) === "soft",
    };
  }
});

function percent(value) { return `${(Number(value) * 100).toFixed(1)}%`; }

function updateDemoGuide() {
  const guide = byId("demo-guide");
  if (!state.demo || state.demoStage >= demoStages.length) {
    guide.hidden = true;
    return;
  }
  const [view, instruction] = demoStages[state.demoStage];
  guide.hidden = false;
  guide.innerHTML = `<div><strong>Guided demo · Step ${state.demoStage + 2} of ${demoStages.length + 1} · ${escapeHtml(titles[view])}</strong>${escapeHtml(instruction)}</div>
    <button id="demo-next">Next step →</button>`;
  byId("demo-next").addEventListener("click", () => {
    state.demoStage = Math.min(state.demoStage + 1, demoStages.length);
    if (state.demoStage < demoStages.length) showView(demoStages[state.demoStage][0]);
    updateDemoGuide();
  });
}

async function initialize() {
  try {
    [state.options, state.templates] = await Promise.all([
      api("/api/options"),
      api("/api/templates").then((result) => result.templates),
    ]);
    renderOptions();
    const select = byId("template-select");
    select.innerHTML = `<option value="" hidden>Custom (your edits)</option>
      <optgroup label="Pre-built templates">${state.templates.map((entry, index) =>
        `<option value="${index}">${escapeHtml(entry.name)}</option>`).join("")}</optgroup>
      <optgroup label="Generate from your imported pool">
        <option value="${START_MIRROR}">Suggest: mirror the pool's category mix</option>
        <option value="${START_CATEGORIES}">Suggest: build by category and subcategory</option>
      </optgroup>
      <optgroup label="Build your own"><option value="${START_SCRATCH}">Start from scratch</option></optgroup>`;
    if (state.templates.length) {
      const winterIndex = state.templates.findIndex((entry) => entry.id === "acf-winter-final.json");
      const initialIndex = winterIndex >= 0 ? winterIndex : 0;
      select.value = String(initialIndex);
      loadTemplateForm(state.templates[initialIndex].template);
      byId("packet-count").value = defaultPacketCount(state.templates[initialIndex].id);
    }
  } catch (error) {
    setNotice(error.message, "error");
  }
}

document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.view));
});
document.querySelectorAll("[data-go]").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.go));
});

function selectImportFile(file) {
  state.selectedFile = file || null;
  byId("import-csv").disabled = !state.selectedFile;
  byId("selected-file").textContent = file
    ? `Selected: ${file.name} (${(file.size / 1024).toFixed(file.size < 10240 ? 1 : 0)} KB). Press “Map fields & import”.`
    : "or drag and drop a CSV or JSON file here";
}
byId("csv-file").addEventListener("change", (event) => selectImportFile(event.target.files[0]));
const dropZone = document.querySelector(".hero-card");
["dragenter", "dragover"].forEach((name) => dropZone.addEventListener(name, (event) => {
  event.preventDefault();
  dropZone.classList.add("dragging");
}));
["dragleave", "drop"].forEach((name) => dropZone.addEventListener(name, (event) => {
  event.preventDefault();
  if (name === "dragleave" && dropZone.contains(event.relatedTarget)) return;
  dropZone.classList.remove("dragging");
}));
dropZone.addEventListener("drop", (event) => {
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  if (!/\.(csv|json)$/i.test(file.name)) {
    setNotice(`“${file.name}” is not a CSV or JSON file.`, "error");
    return;
  }
  selectImportFile(file);
  showView("import", { focus: false });
});
const NONE_OPTION = "";
let mappingState = null;

function mappingOptions(columns, selected) {
  return `<option value="${NONE_OPTION}">(none)</option>` + columns
    .map((column) => `<option value="${escapeHtml(column)}"${column === selected ? " selected" : ""}>${escapeHtml(column)}</option>`)
    .join("");
}

function renderMapping() {
  const { inspection, mapping, confidence, filename } = mappingState;
  const { columns, fields } = inspection;
  let group = "";
  const rows = fields.map((field) => {
    const heading = field.group !== group ? `<p class="mapping-group">${escapeHtml(field.group)}</p>` : "";
    group = field.group;
    const tag = field.required
      ? '<span class="mapping-tag required">required</span>'
      : confidence[field.key] ? `<span class="mapping-tag suggested">${confidence[field.key] === "exact" ? "matched" : "suggested"}</span>` : "";
    return `${heading}<div class="field-row"><label for="map-${field.key}">${escapeHtml(field.label)}${tag}</label>
      <select id="map-${field.key}" data-map="${field.key}">${mappingOptions(columns, mapping[field.key])}</select></div>`;
  }).join("");
  const pairs = mapping.bonus_parts.map((pair, index) => `<div class="part-pair"><span class="small">Part ${index + 1}</span>
      <select data-pair="${index}" data-side="question" aria-label="Part ${index + 1} question">${mappingOptions(columns, pair.question)}</select>
      <select data-pair="${index}" data-side="answer" aria-label="Part ${index + 1} answer">${mappingOptions(columns, pair.answer)}</select></div>`).join("");
  const header = columns.map((column) => `<th>${escapeHtml(column)}</th>`).join("");
  const body = inspection.sample.map((row) => `<tr>${columns.map((column) => `<td>${escapeHtml(row[column] ?? "")}</td>`).join("")}</tr>`).join("");
  const panel = byId("mapping-panel");
  panel.hidden = false;
  panel.innerHTML = `
    <p class="eyebrow">MATCH YOUR FILE</p>
    <h3>Map fields from ${escapeHtml(filename)}</h3>
    <p class="small muted-text">${inspection.row_count.toLocaleString()} rows found. Choose which ${inspection.kind === "json" ? "key" : "column"} holds each field; matched and suggested choices are pre-filled. Fields that are not in your file can stay “(none)”.</p>
    <div class="mapping-grid">${rows}</div>
    <p class="mapping-group">Bonus parts: one question/answer ${inspection.kind === "json" ? "key" : "column"} pair per part (or use the list/JSON fields above)</p>
    <div class="mapping-parts">${pairs}</div>
    <button type="button" class="button secondary small" id="mapping-add-part">Add bonus part</button>
    <details class="mapping-preview" open><summary class="small">Preview of your file</summary><table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></details>
    <div class="actions" style="margin-top:14px">
      <button type="button" class="button primary" id="mapping-import">Import with this mapping</button>
      <button type="button" class="button secondary" id="mapping-cancel">Cancel</button>
    </div>`;
  panel.querySelectorAll("[data-map]").forEach((select) => select.addEventListener("change", () => {
    mapping[select.dataset.map] = select.value || null;
    delete confidence[select.dataset.map];
  }));
  panel.querySelectorAll("[data-pair]").forEach((select) => select.addEventListener("change", () => {
    mapping.bonus_parts[Number(select.dataset.pair)][select.dataset.side] = select.value || null;
  }));
  byId("mapping-add-part").addEventListener("click", () => {
    mapping.bonus_parts.push({ question: null, answer: null });
    renderMapping();
  });
  byId("mapping-cancel").addEventListener("click", () => { panel.hidden = true; mappingState = null; });
  byId("mapping-import").addEventListener("click", importWithMapping);
}

async function importWithMapping(event) {
  const button = event.currentTarget;
  const { content, filename, isJson, mapping } = mappingState;
  if (state.pool && !window.confirm("Importing a new pool replaces the current workspace. Continue?")) return;
  setBusy(button, true, "Importing…");
  try {
    const pool = isJson
      ? await api("/api/import-json", { json: content, filename, mapping })
      : await api("/api/import", { csv: content, filename, mapping });
    byId("mapping-panel").hidden = true;
    mappingState = null;
    poolLoaded(pool, filename);
    state.payload = null;
    state.layouts = null;
    state.dirty = false;
    state.marks = [];
    state.concerns = {};
    scheduleAutosave();
    const authors = pool.author_count ? ` Authors found for ${pool.author_count} questions.` : "";
    setNotice(`Imported ${pool.tossup_count} tossups and ${pool.bonus_count} bonuses.${authors}`, "success");
  } catch (error) { setNotice(error.message, "error"); }
  finally { setBusy(button, false); }
}

byId("import-csv").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (!state.selectedFile) return;
  setBusy(button, true, "Reading file…");
  try {
    const filename = state.selectedFile.name;
    const content = await state.selectedFile.text();
    const isJson = /\.json$/i.test(filename);
    const inspection = await api("/api/inspect-import", { content, filename, kind: isJson ? "json" : "csv" });
    mappingState = {
      inspection, content, filename, isJson,
      mapping: structuredClone(inspection.suggestion.mapping),
      confidence: { ...inspection.suggestion.confidence },
    };
    renderMapping();
    byId("mapping-panel").scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (error) { setNotice(error.message, "error"); }
  finally { setBusy(button, false); }
});

byId("load-demo").addEventListener("click", async () => {
  const button = byId("load-demo");
  if (state.pool && !window.confirm("Loading the sample replaces the current workspace. Continue?")) return;
  setBusy(button, true, "Loading sample…");
  try {
    const pool = await api("/api/demo", {});
    poolLoaded(pool, "Sample: 2025 ACF Winter");
    state.payload = null;
    state.layouts = null;
    state.dirty = false;
    state.marks = [];
    state.concerns = {};
    scheduleAutosave();
    state.demo = true;
    state.demoStage = 0;
    showView("configure");
    updateDemoGuide();
    setNotice("Sample pool loaded. Follow the guided steps to generate and review a draft.", "success");
  } catch (error) { setNotice(error.message, "error"); }
  finally { setBusy(button, false); }
});

const START_MIRROR = "start:mirror";
const START_CATEGORIES = "start:categories";
const START_SCRATCH = "start:scratch";

function showWizard(mode) {
  const categories = mode === "categories";
  byId("wizard").hidden = !mode;
  byId("wizard-mirror").hidden = categories;
  byId("wizard-categories").hidden = !categories;
  if (categories && !document.querySelector(".cat-row")) prefillCategoryRows();
}

byId("template-select").addEventListener("change", (event) => {
  const value = event.target.value;
  if (state.templateDirty && value !== "" && !window.confirm("Discard your unsaved template edits and switch starting point?")) {
    event.target.value = state.startValue ?? "";
    return;
  }
  state.startValue = value;
  showWizard(value === START_MIRROR ? "mirror" : value === START_CATEGORIES ? "categories" : "");
  if (value === START_SCRATCH) {
    byId("template-name").value = "My packet template";
    byId("tossup-capacity").value = 20;
    byId("bonus-capacity").value = 20;
    byId("tossup-quota-list").innerHTML = "";
    byId("bonus-quota-list").innerHTML = "";
    setPatterns([]);
    byId("leftover-tu").value = "";
    byId("leftover-bonus").value = "";
    return;
  }
  const entry = state.templates[Number(value)];
  if (value !== "" && entry) {
    loadTemplateForm(entry.template);
    byId("packet-count").value = defaultPacketCount(entry.id);
  }
});
byId("feasibility").addEventListener("click", (event) => {
  if (event.target.id === "use-max-packets") {
    byId("packet-count").value = event.target.dataset.count;
    scheduleFeasibility();
  }
});
byId("view-configure").addEventListener("input", (event) => {
  if (event.target.closest(".configure-grid > article") && event.target.id !== "template-select") state.templateDirty = true;
  scheduleFeasibility();
  updateChrome();
});
byId("view-configure").addEventListener("click", (event) => {
  if (event.target.closest("#add-tossup-quota, #add-bonus-quota, .remove-row")) scheduleFeasibility();
  if (event.target.closest(".configure-grid > article button") && !event.target.closest("#reset-template, #save-template, #template-select, #wizard-run")) {
    state.templateDirty = true;
  }
  window.setTimeout(updateChrome, 0);
});
byId("template-select").addEventListener("change", scheduleFeasibility);
byId("template-file").addEventListener("change", () => window.setTimeout(scheduleFeasibility, 0));
byId("cat-add").addEventListener("click", () => {
  byId("cat-rows").insertAdjacentHTML("beforeend", catRow());
  updateCategorySummary();
});
byId("cat-apply").addEventListener("click", applyCategoryRows);
byId("cat-rows").addEventListener("input", updateCategorySummary);
byId("cat-rows").addEventListener("click", (event) => {
  const target = event.target;
  if (target.classList.contains("cat-add-sub")) target.closest(".cat-row").querySelector(".cat-subs").insertAdjacentHTML("beforeend", subRow());
  else if (target.classList.contains("sub-remove")) target.closest(".sub-row").remove();
  else if (target.classList.contains("cat-remove")) target.closest(".cat-row").remove();
  else return;
  updateCategorySummary();
});
byId("wizard-run").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  setBusy(button, true, "Suggesting…");
  try {
    const result = await api("/api/suggest-template", {
      name: byId("template-name").value.trim() || "Suggested template",
      packet_count: Number(byId("packet-count").value),
      tossup_capacity: Number(byId("wizard-tossups").value),
      bonus_capacity: Number(byId("wizard-bonuses").value),
      tolerance: Number(byId("wizard-tolerance").value),
    });
    loadTemplateForm(result.template);
    byId("template-select").value = "";
    scheduleFeasibility();
    setNotice("Suggested quotas filled in. Review and adjust them before continuing.", "success");
  } catch (error) { setNotice(error.message, "error"); }
  finally { setBusy(button, false); }
});
byId("duplicate-template").addEventListener("click", () => {
  try {
    const template = currentTemplateFromForm();
    template.name = `${template.name} (copy)`;
    loadTemplateForm(template);
    byId("template-select").value = "";
    setNotice("Template duplicated. Rename it and edit freely.", "success");
  } catch (error) { setNotice(error.message, "error"); }
});
byId("reset-template").addEventListener("click", () => {
  const value = byId("template-select").value;
  const entry = /^\d+$/.test(value) ? state.templates[Number(value)] : null;
  if (!entry) { setNotice("Choose a pre-built template as your starting point to reset to.", "error"); return; }
  loadTemplateForm(entry.template);
  scheduleFeasibility();
  setNotice(`Reset to “${entry.template.name}”.`, "success");
});
for (const type of ["tossup", "bonus"]) {
  byId(`add-${type}-quota`).addEventListener("click", () => {
    byId(`${type}-quota-list`).insertAdjacentHTML("beforeend", quotaRow());
  });
  byId(`${type}-quota-list`).addEventListener("click", (event) => {
    if (event.target.classList.contains("remove-row")) event.target.closest(".quota-row").remove();
  });
}
byId("add-pattern").addEventListener("click", () => {
  state.patterns.push({ name: `Category mix ${state.patterns.length + 1}`, categories: [], counts: { tossup: 1, bonus: 1 }, distinct_categories: false });
  renderPatterns();
  byId("pattern-list").lastElementChild.querySelector(".pattern-name").focus();
});
byId("pattern-list").addEventListener("input", (event) => {
  const card = event.target.closest(".pattern-card");
  if (card && !event.target.classList.contains("pattern-custom")) updatePatternFromCard(card);
});
byId("pattern-list").addEventListener("click", (event) => {
  const card = event.target.closest(".pattern-card");
  if (!card) return;
  const index = Number(card.dataset.index);
  if (event.target.classList.contains("pattern-remove")) {
    state.patterns.splice(index, 1);
    renderPatterns();
    scheduleFeasibility();
  } else if (event.target.classList.contains("pattern-add-cat")) {
    const input = card.querySelector(".pattern-custom");
    const name = input.value.trim();
    const rule = state.patterns[index];
    if (name && isSimpleRule(rule) && !rule.categories.includes(name)) {
      rule.categories.push(name);
      renderPatterns();
      scheduleFeasibility();
    }
  }
});
byId("apply-patterns-json").addEventListener("click", () => {
  const box = byId("patterns-json-error");
  try {
    const parsed = JSON.parse(byId("patterns-json").value || "[]");
    if (!Array.isArray(parsed) || parsed.some((rule) => !rule || typeof rule !== "object" || Array.isArray(rule))) {
      throw new Error("Rules must be a JSON array of objects.");
    }
    setPatterns(parsed);
    scheduleFeasibility();
    setNotice("Distribution patterns updated from JSON.", "success");
  } catch (error) {
    box.hidden = false;
    box.textContent = `Not applied: ${error.message}`;
  }
});
byId("template-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const template = JSON.parse(await file.text());
    if (template.schema_version !== 1) throw new Error("Unsupported template schema_version.");
    loadTemplateForm(template);
    byId("template-select").value = "";
    setNotice(`Loaded template “${template.name}”.`, "success");
  } catch (error) { setNotice(`Could not import template: ${error.message}`, "error"); }
  event.target.value = "";
});
byId("save-template").addEventListener("click", () => {
  try {
    const template = currentTemplateFromForm();
    const selectedValue = byId("template-select").value;
    const selectedPreset = /^\d+$/.test(selectedValue) ? state.templates[Number(selectedValue)] : null;
    if (selectedPreset && slug(template.name) === slug(selectedPreset.template.name)) {
      throw new Error(`Choose a different template name before downloading; “${selectedPreset.template.name}” is a pre-built template filename.`);
    }
    const blob = new Blob([`${JSON.stringify(template, null, 2)}\n`], { type: "application/json" });
    download(blob, `${slug(template.name)}.json`);
    state.templateDirty = false;
    setNotice("Template JSON downloaded.", "success");
  } catch (error) { setNotice(error.message, "error"); }
});

byId("copy-tossup-quotas").addEventListener("click", () => {
  const tossupRows = [...byId("tossup-quota-list").querySelectorAll(".quota-row")];
  const bonusList = byId("bonus-quota-list");
  if (!tossupRows.length) {
    setNotice("Add at least one tossup quota before reusing its distribution for bonuses.", "error");
    return;
  }
  if (tossupRows.some((row) => !row.querySelector(".quota-category").value.trim())) {
    setNotice("Complete every tossup category before copying its distribution to bonuses.", "error");
    return;
  }
  if (bonusList.querySelector(".quota-row") && !window.confirm("Replace all current bonus quotas with copies of the tossup categories, subcategories, minimums, and maximums?")) {
    return;
  }
  const quotas = tossupRows.map((row) => ({
    selector: {
      question_type: "bonus",
      category: row.querySelector(".quota-category").value.trim(),
      subcategory: row.querySelector(".quota-subcategory").value.trim() || null,
    },
    minimum: Number(row.querySelector(".quota-min").value || 0),
    maximum: row.querySelector(".quota-max").value === "" ? null : Number(row.querySelector(".quota-max").value),
  }));
  bonusList.innerHTML = quotas.map(quotaRow).join("");
  scheduleFeasibility();
  setNotice("Bonus quotas now match the tossup categories, subcategories, minimums, and maximums.", "success");
});

byId("run-build").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (state.payload && !window.confirm("Generating a new draft replaces the current draft. Continue?")) return;
  setBusy(button, true, "Generating…");
  let progressTimer;
  state.building = true;
  try {
    const template = currentTemplateFromForm();
    const solvers = [...document.querySelectorAll('input[name="solver"]:checked')].map((input) => input.value);
    const similarities = [...document.querySelectorAll('input[name="similarity"]:checked')].map((input) => input.value);
    progressTimer = startProgress("Building packets", solvers.flatMap((solver) =>
      similarities.map((similarity) => `${optionLabel("solvers", solver)} · ${optionLabel("similarities", similarity)}`)));
    const result = await api("/api/generate", {
      template,
      packet_count: Number(byId("packet-count").value),
      seed: Number(byId("seed").value),
      solvers,
      similarities,
      baseline_samples: Number(byId("baseline-samples").value),
      topic_penalties: {
        family_penalty: Number(byId("penalty-family").value),
        theme_penalty: Number(byId("penalty-theme").value),
        classify_missing: byId("classify-missing").checked,
      },
      preferred_pairs: Object.values(state.concerns)
        .filter((item) => concernSeverity(item) === "soft" && item.question_ids?.length === 2)
        .map((item) => item.question_ids),
      hard_pairs: Object.values(state.concerns)
        .filter((item) => concernSeverity(item) === "hard" && item.question_ids?.length === 2)
        .map((item) => item.question_ids),
      soft_weights: {
        adjacent_category: Number(byId("weight-adjacent").value),
        same_packet: Number(byId("weight-packet").value),
        nearby: Number(byId("weight-nearby").value),
        window: Number(byId("weight-window").value),
      },
    });
    state.templateDirty = false;
    state.yardstick = null;
    state.reviewTab = "distribution";
    updateRunState(result);
    showView(result.runs.length === 1 ? "review" : "compare");
    setNotice(`Generated ${result.runs.length} comparable build${result.runs.length === 1 ? "" : "s"}.`, "success");
  } catch (error) { setNotice(error.message, "error"); }
  finally { state.building = false; stopProgress(progressTimer); setBusy(button, false); updateChrome(); }
});

byId("comparison-explainer").addEventListener("change", (event) => {
  if (event.target.id !== "yardstick") return;
  state.yardstick = event.target.value;
  renderComparison();
});
byId("comparison-results").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-select-run]");
  if (!button) return;
  if (state.payload && !window.confirm("Switching results replaces the current draft and its placement edits. Continue?")) return;
  try {
    const payload = await api("/api/select-run", { run_index: Number(button.dataset.selectRun) });
    updateRunState(payload);
    showView("review");
  } catch (error) { setNotice(error.message, "error"); }
});

byId("packet-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-order]");
  if (!button || !state.layouts || state.applyingSwap || state.validatingReview) return;
  const packet = Number(button.dataset.packet);
  const sequence = state.layouts[packet][button.dataset.type];
  const index = sequence.indexOf(button.dataset.id);
  const target = button.dataset.order === "up" ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= sequence.length) return;
  rememberReviewPlacement();
  [sequence[index], sequence[target]] = [sequence[target], sequence[index]];
  state.dirty = true;
  markPacketsForReview([packet]);
  renderReview();
});
byId("packet-list").addEventListener("change", (event) => {
  const picker = event.target.closest("[data-review-packet]");
  if (picker) {
    state.reviewPacket = Number(picker.value);
    state.reviewTab = "distribution";
    renderReview();
    return;
  }
  const select = event.target.closest("[data-move]");
  if (!select || !state.layouts || state.applyingSwap || state.validatingReview) return;
  const source = Number(select.dataset.from);
  const destination = Number(select.value);
  const type = select.dataset.type;
  if (source === destination || !state.layouts[destination]) return;
  const sourceQuestions = state.layouts[source][type];
  const index = sourceQuestions.indexOf(select.dataset.move);
  if (index < 0) return;
  rememberReviewPlacement();
  const [questionId] = sourceQuestions.splice(index, 1);
  state.layouts[destination][type].push(questionId);
  state.dirty = true;
  markPacketsForReview([source, destination]);
  renderReview();
});
byId("apply-review").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (!state.layouts || state.validatingReview || state.applyingSwap) return;
  state.validatingReview = true;
  setBusy(button, true, "Validating…");
  const timer = startProgress("Recalculating placements", ["Checking hard rules and soft scores"]);
  try {
    const payload = await api("/api/review", { packets: state.layouts });
    updateRunState(payload, true);
    state.dirty = false;
    renderReview();
    setNotice("Placements renumbered and recalculated against hard rules and soft scores.", "success");
  } catch (error) { setNotice(error.message, "error"); }
  finally { state.validatingReview = false; stopProgress(timer); setBusy(button, false); updateChrome(); }
});

const termNames = { adjacent_category: "Adjacent category", same_packet: "Same packet", nearby: "Nearby" };

function renderSweep(result, mean) {
  const number = (value, digits = 2) => Number(value).toFixed(digits);
  const scale = result.scale.map((item) => `<tr><td>${termNames[item.term]}</td><td>${number(item.weight)}</td><td>${number(item.raw, 3)}</td><td>${formatScoreIndex(item.contribution, mean)}</td><td>${percent(item.share)}</td></tr>`).join("");
  const rows = result.rows.map((row) => `<tr>
    <td>${termNames[row.term]}</td><td>×${number(row.factor, 1)}</td><td>${number(row.weight)}</td>
    <td>${number(row.raw.adjacent_category, 1)}</td><td>${number(row.raw.same_packet, 3)}</td><td>${number(row.raw.nearby, 3)}</td>
    <td>${formatScoreIndex(row.weighted_total, mean)}</td><td>${percent(row.membership_change)}</td><td>${percent(row.order_change)}</td></tr>`).join("");
  const quiet = result.insensitive.length
    ? `<div class="review-banner good"><strong>No visible effect:</strong> ${result.insensitive.map((term) => termNames[term]).join(", ")} — changing ${result.insensitive.length === 1 ? "this weight" : "these weights"} did not change the packets, so tuning ${result.insensitive.length === 1 ? "it" : "them"} is not worth the effort for this pool.</div>`
    : "";
  byId("sweep-results").innerHTML = `${quiet}
    <h4>Size of each term at your current weights (${escapeHtml(result.similarity)}) ${helpTip("The value at weight 1 is the raw term divided by its random-layout mean. Index contribution uses the current weighted random baseline. Share is that contribution's portion of the total penalty.")}</h4>
    <div class="audit-table-wrap"><table class="audit-table"><thead><tr><th>Term</th><th>Weight</th><th>Value at weight 1</th><th>Index contribution</th><th>Share of penalty</th></tr></thead><tbody>${scale}</tbody></table></div>
    <h4>Each weight varied alone ${helpTip("The solver changes one coefficient by the listed multiplier while keeping the other settings and seed fixed. The index column re-scores the alternative layout using your actual weights.")}</h4>
    <div class="audit-table-wrap"><table class="audit-table"><thead><tr><th>Weight varied</th><th>Multiplier</th><th>New value</th><th>Adjacent at 1</th><th>Same packet at 1</th><th>Nearby at 1</th><th>Penalty index at your weights</th><th>Pairings changed</th><th>Slots changed</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="small muted-text">Term values at weight 1 are normalized by their random-layout means. The penalty index uses the current weights and random baseline (100 = random); it is unavailable when that baseline is zero or missing. “Pairings changed” is the share of same-packet pairs from your current build that are no longer together; “Slots changed” is the share of positions holding a different question.</p>`;
}

byId("run-sweep").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  state.sweeping = true;
  setBusy(button, true, "Analyzing…");
  const timer = startProgress("Analyzing weight sensitivity", ["Re-running the baseline solver with varied weights"]);
  try {
    const mean = selectedScoreBaseline();
    renderSweep(await api("/api/weight-sweep", {}), mean);
  } catch (error) { setNotice(error.message, "error"); }
  finally { state.sweeping = false; stopProgress(timer); setBusy(button, false); updateChrome(); }
});

function weightLine(weights) {
  return `adjacent ${Number(weights.adjacent_category).toFixed(2)} · same packet ${Number(weights.same_packet).toFixed(2)} · nearby ${Number(weights.nearby).toFixed(2)}`;
}

function renderTune(result) {
  const verdict = result.improved
    ? `<div class="review-banner good"><strong>Better weights found:</strong> ${weightLine(result.best.weights)}.
        On ${plural(result.held_out_seeds, "held-out seed")} they scored ${percent(result.best.held_out)} against ${percent(result.current.held_out)} for your weights (+${percent(result.gain)} ± ${percent(result.gain_error)}).
        <div class="rerun-panel"><button type="button" class="button primary" id="apply-tuned" data-adjacent="${result.best.weights.adjacent_category}" data-packet="${result.best.weights.same_packet}" data-nearby="${result.best.weights.nearby}">Use these weights and re-run all builds</button></div></div>`
    : `<div class="review-banner warn"><strong>Keep your weights.</strong> ${result.notes.map(escapeHtml).join(" ")}</div>`;
  const partial = result.truncated ? `<div class="review-banner warn">${escapeHtml(result.notes[0])}</div>` : "";
  const scorers = result.scorers.map((item) => `<li>${escapeHtml(item.name)} — started from the ${escapeHtml(item.starting_solver)} build (${percent(item.improvement)} better than random)</li>`).join("");
  const rows = result.top.map((item, index) => `<tr><td>${index + 1}</td><td>${Number(item.weights.adjacent_category).toFixed(2)}</td><td>${Number(item.weights.same_packet).toFixed(2)}</td><td>${Number(item.weights.nearby).toFixed(2)}</td><td>${percent(item.quality)}</td><td>${percent(item.spread)}</td></tr>`).join("");
  byId("tune-results").innerHTML = `${partial}${verdict}
    <p class="small muted-text">${plural(result.evaluated_candidates, "candidate")} tried, ${plural(result.builds, "build")} in ${Number(result.seconds).toFixed(1)}s. Quality${helpTip("Average improvement over random layouts using every soft-score term at weight 1, so the search cannot improve its result merely by lowering a weight.")} is the average improvement over random layouts with every term at weight 1; it never rewards lowering a weight.</p>
    <h4>Starting builds</h4><ul class="small">${scorers}</ul>
    <h4>Top candidates ${helpTip("Quality is average held-out improvement over random, scored with all terms at weight 1. Spread across seeds shows variation in quality; lower spread means more consistent results.")}</h4>
    <div class="audit-table-wrap"><table class="audit-table"><thead><tr><th>#</th><th>Adjacent</th><th>Same packet</th><th>Nearby</th><th>Quality</th><th>Spread across seeds</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

byId("run-tune").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  state.tuning = true;
  setBusy(button, true, "Searching…");
  const timer = startProgress("Searching for better weights", ["Building at many weight combinations", "Checking the winner on held-out seeds"]);
  try {
    renderTune(await api("/api/tune-weights", {
      seeds: Number(byId("tune-seeds").value),
      holdout: Number(byId("tune-holdout").value),
      time_limit: Number(byId("tune-time").value),
    }));
  } catch (error) { setNotice(error.message, "error"); }
  finally { state.tuning = false; stopProgress(timer); setBusy(button, false); updateChrome(); }
});

byId("tune-results").addEventListener("click", (event) => {
  const button = event.target.closest("#apply-tuned");
  if (!button) return;
  byId("weight-adjacent").value = button.dataset.adjacent;
  byId("weight-packet").value = button.dataset.packet;
  byId("weight-nearby").value = button.dataset.nearby;
  byId("run-build").click();
});

byId("export-packets").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  setBusy(button, true, "Preparing files…");
  const timer = startProgress("Preparing export", ["Validating and rendering packet files"]);
  try {
    const formats = [...document.querySelectorAll('input[name="export-format"]:checked')]
      .map((input) => input.value);
    if (!formats.length) throw new Error("Select at least one file format.");
    if (state.dirty) {
      const payload = await api("/api/review", { packets: state.layouts });
      updateRunState(payload);
      state.dirty = false;
    }
    const selection = {
      text_form: document.querySelector('input[name="export-text-form"]:checked').value,
      include_answers: byId("export-answers").checked,
      bonus_values: byId("export-bonus-values").checked,
      bonus_modifiers: byId("export-bonus-modifiers").checked,
      category_subcategory: byId("export-category").checked,
      alternate_subcategory: byId("export-alternate").checked,
      difficulty: byId("export-difficulty").checked,
      source_question_id: byId("export-question-id").checked,
      author: byId("export-author").checked,
      front_set_name: byId("export-set-name").checked,
      front_packet_name: byId("export-packet-name").checked,
      front_authors: byId("export-front-authors").checked,
    };
    const hardPairs = Object.values(state.concerns)
      .filter((item) => concernSeverity(item) === "hard" && item.question_ids?.length === 2)
      .map((item) => item.question_ids);
    const result = await api("/api/export", {
      formats,
      selection,
      authors: state.authors,
      zip: true,
      strict_hard_pairs: byId("export-strict-hard-pairs").checked,
      hard_pairs: hardPairs,
    });
    result.files.forEach((file, index) => {
      window.setTimeout(() => {
        const content = file.content_base64
          ? base64ToBytes(file.content_base64)
          : file.content;
        download(new Blob([content], { type: file.mime_type }), file.filename);
      }, index * 180);
    });
    const count = result.packet_file_count ?? result.files.length;
    setNotice(`Downloaded a zip with ${count} packet file${count === 1 ? "" : "s"} (${formats.join(", ")}).`, "success");
  } catch (error) { setNotice(error.message, "error"); }
  finally { stopProgress(timer); setBusy(button, false); updateChrome(); }
});

byId("authors-file").addEventListener("change", async (event) => {
  const file = event.currentTarget.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const authors = parsed?.authors;
    if (!authors || typeof authors !== "object" || Array.isArray(authors)
      || Object.entries(authors).some(([key, value]) => !key || typeof value !== "string")) {
      throw new Error('Expected a JSON object shaped like {"authors":{"question-id":"name"}}.');
    }
    state.authors = authors;
    byId("authors-status").textContent = `${Object.keys(authors).length} author mapping${Object.keys(authors).length === 1 ? "" : "s"} loaded from ${file.name}.`;
    byId("clear-authors").disabled = false;
    setNotice("Author map loaded for document export.", "success");
  } catch (error) {
    state.authors = {};
    byId("authors-file").value = "";
    byId("authors-status").textContent = "No author map loaded.";
    byId("clear-authors").disabled = true;
    setNotice(error.message, "error");
  }
});

byId("clear-authors").addEventListener("click", () => {
  state.authors = {};
  byId("authors-file").value = "";
  byId("authors-status").textContent = "No author map loaded.";
  byId("clear-authors").disabled = true;
});


function optionLabel(group, id) {
  return state.options?.[group]?.find((item) => item.id === id)?.label || id;
}

let progressClock;
function startProgress(title, items) {
  const panel = byId("progress");
  const started = Date.now();
  const render = () => {
    const seconds = Math.floor((Date.now() - started) / 1000);
    panel.innerHTML = `<div class="progress-head"><strong>${escapeHtml(title)}…</strong><span>${seconds}s elapsed</span></div>
      <div class="progress-bar" aria-hidden="true"><span></span></div>
      <ul>${items.map((item) => `<li>${escapeHtml(item)} <em>running</em></li>`).join("")}</ul>
      <p class="small muted-text">Larger pools and exact solvers can take a while. Results appear here when every run finishes.</p>`;
  };
  render();
  panel.hidden = false;
  window.clearInterval(progressClock);
  progressClock = window.setInterval(render, 1000);
  return progressClock;
}
function stopProgress() {
  window.clearInterval(progressClock);
  byId("progress").hidden = true;
}

function wholeNumber(value, minimum) {
  return value !== "" && Number.isInteger(Number(value)) && Number(value) >= minimum;
}

function validateTemplateForm() {
  document.querySelectorAll('[aria-invalid="true"]').forEach((element) => {
    element.removeAttribute("aria-invalid");
    element.removeAttribute("aria-describedby");
  });
  const issues = [];
  const flag = (element, message) => {
    element.setAttribute("aria-invalid", "true");
    element.setAttribute("aria-describedby", "form-issues");
    issues.push(message);
  };
  const checks = [
    ["packet-count", "Number of packets", 1], ["tossup-capacity", "Tossups per packet", 0],
    ["bonus-capacity", "Bonuses per packet", 0], ["weight-window", "Nearby window", 1], ["baseline-samples", "Random baseline samples", 1],
  ];
  for (const [id, label, minimum] of checks) {
    if (!wholeNumber(byId(id).value, minimum)) flag(byId(id), `${label} must be a whole number of ${minimum} or more.`);
  }
  for (const id of ["weight-adjacent", "weight-packet", "weight-nearby"]) {
    const value = byId(id).value;
    if (value === "" || !(Number(value) >= 0)) flag(byId(id), "Soft scoring weights must be 0 or more.");
  }
  for (const id of ["leftover-tu", "leftover-bonus"]) {
    if (byId(id).value !== "" && !wholeNumber(byId(id).value, 0)) flag(byId(id), "Allowed leftovers must be blank or a whole number of 0 or more.");
  }
  for (const type of ["tossup", "bonus"]) {
    const name = type === "tossup" ? "Tossup" : "Bonus";
    const seen = new Set();
    let minimumTotal = 0;
    document.querySelectorAll(`#${type}-quota-list .quota-row`).forEach((row, index) => {
      const category = row.querySelector(".quota-category");
      const subcategory = row.querySelector(".quota-subcategory");
      const min = row.querySelector(".quota-min");
      const max = row.querySelector(".quota-max");
      const label = `${name} quota ${index + 1}`;
      if (!category.value.trim()) flag(category, `${label} needs a category.`);
      if (!wholeNumber(min.value, 0)) flag(min, `${label}: minimum must be a whole number of 0 or more.`);
      if (max.value !== "" && !wholeNumber(max.value, 0)) flag(max, `${label}: maximum must be blank or a whole number of 0 or more.`);
      else if (max.value !== "" && wholeNumber(min.value, 0) && Number(max.value) < Number(min.value)) flag(max, `${label}: maximum is below the minimum.`);
      const key = `${category.value.trim().toLowerCase()}|${subcategory.value.trim().toLowerCase()}`;
      if (category.value.trim() && seen.has(key)) flag(category, `${label} repeats an earlier quota for the same category/subcategory.`);
      seen.add(key);
      if (!subcategory.value.trim() && wholeNumber(min.value, 0)) minimumTotal += Number(min.value);
    });
    const capacity = Number(byId(`${type}-capacity`).value);
    if (Number.isFinite(capacity) && minimumTotal > capacity) {
      flag(byId(`${type}-capacity`), `${name} category minimums add up to ${minimumTotal}, more than ${capacity} per packet.`);
    }
  }
  state.patterns.forEach((rule, index) => {
    if (isSimpleRule(rule)) {
      const problem = simpleRuleProblem(rule);
      if (problem) issues.push(`Distribution pattern ${index + 1}: ${problem}`);
    }
  });
  const box = byId("form-issues");
  box.hidden = !issues.length;
  box.innerHTML = issues.length
    ? `<strong>${plural(issues.length, "thing")} to fix</strong><ul>${issues.slice(0, 8).map((issue) => `<li>${escapeHtml(issue)}</li>`).join("")}</ul>${issues.length > 8 ? `<p class="small">…and ${issues.length - 8} more.</p>` : ""}`
    : "";
  return issues;
}

function currentSelections() {
  const pick = (name) => [...document.querySelectorAll(`input[name="${name}"]:checked`)].map((input) => input.value);
  return { solvers: pick("solver"), similarities: pick("similarity") };
}

function summaryRow(label, value) {
  return `<div><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`;
}

function renderSummary(issues) {
  const pool = state.pool;
  const dash = '<span class="dim">—</span>';
  const subcategories = pool ? Object.values(pool.categories).reduce((sum, subs) => sum + subs.length, 0) : 0;
  const poolRows = pool
    ? [
      summaryRow("Set", escapeHtml(pool.metadata.name || "Question pool")),
      summaryRow("Year", escapeHtml(pool.metadata.year ?? "unknown")),
      state.poolSource ? summaryRow("Source", escapeHtml(state.poolSource)) : "",
      summaryRow("Tossups", pool.tossup_count.toLocaleString()),
      summaryRow("Bonuses", pool.bonus_count.toLocaleString()),
      summaryRow("Categories", Object.keys(pool.categories).length),
      summaryRow("Subcategories", subcategories),
    ].join("")
    : summaryRow("Pool", dash);
  const quotaCount = document.querySelectorAll(".quota-row").length;
  const feasibility = !pool ? dash
    : !state.feasibility ? "checking…"
    : state.feasibility.feasible ? '<span class="ok">fits pool</span>' : `<span class="bad">short (max ${state.feasibility.max})</span>`;
  const templateRows = [
    summaryRow("Name", escapeHtml(byId("template-name").value || "—")),
    summaryRow("Packets", escapeHtml(byId("packet-count").value || "—")),
    summaryRow("Per packet", `${escapeHtml(byId("tossup-capacity").value || 0)} TU · ${escapeHtml(byId("bonus-capacity").value || 0)} B`),
    summaryRow("Quotas / rules", `${quotaCount} / ${state.patterns.length}`),
    summaryRow("Feasibility", feasibility),
    issues.length ? summaryRow("Form", `<span class="bad">${plural(issues.length, "issue")}</span>`) : "",
    state.templateDirty ? summaryRow("Status", '<span class="warn">edited, not saved</span>') : "",
  ].join("");
  const { solvers, similarities } = currentSelections();
  let buildRows = summaryRow("Solvers", escapeHtml(solvers.map((id) => optionLabel("solvers", id)).join(", ") || "none selected"))
    + summaryRow("Scorers", escapeHtml(similarities.map((id) => optionLabel("similarities", id)).join(", ") || "none selected"));
  if (state.payload) {
    const run = state.payload.runs.find((item) => item.index === state.payload.selected_run);
    const report = state.payload.draft.report;
    buildRows += summaryRow("Reviewing", run ? escapeHtml(`${optionLabel("solvers", run.solver)} · seed ${run.seed}`) : dash)
      + summaryRow("Hard rules", report.hard_errors.length ? `<span class="bad">${report.hard_errors.length} violation${report.hard_errors.length === 1 ? "" : "s"}</span>` : '<span class="ok">pass</span>')
      + summaryRow("Leftovers", report.leftover_ids.length)
      + (state.dirty ? summaryRow("Placements", '<span class="warn">unsaved edits</span>') : "");
  }
  const section = (title, view, rows) =>
    `<section><h4><button type="button" class="summary-link" data-go="${view}">${title}</button></h4><dl>${rows}</dl></section>`;
  byId("summary-body").innerHTML = section("Pool", "import", poolRows)
    + section("Template", "configure", templateRows)
    + section("Build", state.payload ? "review" : "compare", buildRows);
}

function setNavState(view, status, hint) {
  const button = document.querySelector(`.nav-item[data-view="${view}"]`);
  button.dataset.state = status;
  byId(`hint-${view}`).textContent = hint;
}

function renderExportSummary() {
  const summary = byId("export-summary");
  if (!summary) return;
  if (!state.payload) {
    summary.innerHTML = `<h3>Validated packet export</h3><p>Generate a build before exporting.</p>`;
    return;
  }
  const report = state.payload.draft.report;
  const openMarks = (state.marks || []).filter((mark) => mark.status === "open").length;
  const openConcerns = Object.values(state.concerns).filter((item) =>
    ["confirmed", "unreviewed"].includes(item.status) && item.kind !== "note"
  ).length;
  const hardPairs = Object.values(state.concerns).filter((item) =>
    concernSeverity(item) === "hard" && item.question_ids?.length === 2
  );
  const pairCount = hardPairs.length;
  summary.innerHTML = `<h3>Validated packet export</h3>
    <p>${state.payload.draft.packets.length} packets · ${openMarks} open mark${openMarks === 1 ? "" : "s"} · ${openConcerns} open concern${openConcerns === 1 ? "" : "s"} · ${pairCount} hard conflict pair${pairCount === 1 ? "" : "s"}</p>
    ${report.hard_errors.length ? `<div class="review-banner error">Hard-rule violations block export.</div>` : '<p>Hard-rule checks pass.</p>'}
    ${state.reviewNeeds?.length ? `<p class="review-banner warn">${state.reviewNeeds.length} packet${state.reviewNeeds.length === 1 ? "" : "s"} still flagged for review.</p>` : ""}
    <p class="small muted-text">Hard pairs can optionally block export. DOCX and PDF preserve source emphasis and the selected fields above.</p>`;
}

function updateChrome() {
  if (!state.options) return;
  const hasPool = Boolean(state.pool);
  const hasBuild = Boolean(state.payload);
  const issues = validateTemplateForm();
  const hardErrors = hasBuild ? state.payload.draft.report.hard_errors.length : 0;
  const { solvers, similarities } = currentSelections();

  setNavState("import", hasPool ? "done" : "ready", hasPool ? `${state.pool.tossup_count + state.pool.bonus_count} questions` : "Start here");
  setNavState("configure", !hasPool ? "locked" : issues.length ? "attention" : state.feasibility && !state.feasibility.feasible ? "attention" : "done",
    !hasPool ? "Needs a pool" : issues.length ? plural(issues.length, "issue") : state.feasibility?.feasible === false ? "Pool is short" : "Rules valid");
  setNavState("compare", !hasPool ? "locked" : hasBuild ? "done" : "ready", !hasPool ? "Needs a pool" : hasBuild ? plural(state.payload.runs.length, "result") : "Ready to run");
  setNavState("review", !hasBuild ? "locked" : state.dirty || hardErrors ? "attention" : "done",
    !hasBuild ? "Run a build first" : state.dirty ? "Unsaved edits" : hardErrors ? `${plural(hardErrors, "violation")}` : "Rules pass");
  setNavState("export", !hasBuild ? "locked" : hardErrors ? "attention" : "ready", !hasBuild ? "Run a build first" : hardErrors ? "Fix violations" : "Ready");

  const messages = {
    configure: ["No pool loaded yet.", "You can edit rules now, but suggestions and the feasibility check need a pool.", "Import a pool", "import"],
    compare: ["Import a question pool to build packets.", "Builds draw questions from the imported pool.", "Import a pool", "import"],
    review: ["No draft to review yet.", hasPool ? "Run a build in Compare to create packet drafts." : "Import a pool, then run a build.", hasPool ? "Go to Compare" : "Import a pool", hasPool ? "compare" : "import"],
    export: ["Nothing to export yet.", hasPool ? "Run a build in Compare first." : "Import a pool, then run a build.", hasPool ? "Go to Compare" : "Import a pool", hasPool ? "compare" : "import"],
  };
  const needs = { configure: hasPool, compare: hasPool, review: hasBuild, export: hasBuild };
  for (const [view, [title, text, cta, target]] of Object.entries(messages)) {
    const box = byId(`empty-${view}`);
    box.hidden = needs[view];
    if (!needs[view] && box.dataset.target !== `${target}|${text}`) {
      box.dataset.target = `${target}|${text}`;
      box.innerHTML = `<div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(text)}</span></div><button type="button" class="button secondary small" data-go="${target}">${escapeHtml(cta)}</button>`;
    }
  }
  byId("apply-review").disabled = !hasBuild;
  byId("sweep-card").hidden = !hasBuild;
  if (!state.sweeping) byId("run-sweep").disabled = !hasBuild;
  if (!state.tuning) byId("run-tune").disabled = !hasBuild;
  byId("export-packets").disabled = !hasBuild;

  const gate = !hasPool ? "Import a pool to run a build."
    : issues.length ? `Fix ${plural(issues.length, "issue")} on the Configure page before building.`
    : !solvers.length ? "Select at least one solver."
    : !similarities.length ? "Select at least one similarity scorer."
    : "";
  const run = byId("run-build");
  if (!state.building) run.disabled = Boolean(gate);
  byId("build-gate").hidden = !gate;
  byId("build-gate").textContent = gate;

  document.querySelectorAll(".page-nav").forEach((nav) => {
    const hints = [];
    nav.querySelectorAll("[data-requires]").forEach((button) => {
      const missing = button.dataset.requires === "pool" ? !hasPool : !hasBuild;
      button.disabled = missing;
      if (missing) hints.push(button.dataset.requires === "pool" ? "Import a pool to continue." : "Run a build to continue.");
    });
    nav.querySelector(".page-nav-hint").textContent = hints[0] || "";
  });
  renderSummary(issues);
  renderExportSummary();
}

document.addEventListener("click", (event) => {
  const tip = event.target.closest(".tip");
  if (tip) {
    // Do not let an info click activate a surrounding form label.
    event.preventDefault();
    tip.focus({ preventScroll: true });
  }
  const link = event.target.closest(".summary-link, .empty-state [data-go]");
  if (link) showView(link.dataset.go);
});
byId("notice-close").addEventListener("click", () => { byId("notice").hidden = true; });
byId("view-compare").addEventListener("change", updateChrome);
byId("view-compare").addEventListener("input", updateChrome);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (document.activeElement?.classList.contains("tip")) document.activeElement.blur();
  if (!byId("notice").hidden) byId("notice").hidden = true;
});

function download(blob, filename) {
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(blob);
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
}

function base64ToBytes(value) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
function slug(value) {
  return String(value).normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "template";
}
function defaultPacketCount(templateId) {
  if (templateId === "acf-fall-final.json") return 8;
  if (templateId === "acf-winter-final.json" || templateId === "acf-winter-submitted.json") return 16;
  return 1;
}

function projectUi() {
  const controls = {};
  document.querySelectorAll("#view-configure input[id], #view-configure select[id], #view-compare input[id]").forEach((input) => {
    if (input.type === "file") return;
    controls[input.id] = input.type === "checkbox" ? input.checked : input.value;
  });
  const quotas = {};
  for (const type of ["tossup", "bonus"]) {
    quotas[type] = [...document.querySelectorAll(`#${type}-quota-list .quota-row`)].map((row) => ({
      selector: { category: row.querySelector(".quota-category").value, subcategory: row.querySelector(".quota-subcategory").value },
      minimum: row.querySelector(".quota-min").value,
      maximum: row.querySelector(".quota-max").value,
    }));
  }
  return {
    controls, quotas, patterns: state.patterns, concerns: state.concerns,
    layouts: state.layouts, dirty: state.dirty, reviewPacket: state.reviewPacket,
    reviewNeeds: state.reviewNeeds || [],
    reviewHistory: state.reviewHistory || [],
    reviewFuture: state.reviewFuture || [],
    reviewViewMode: state.reviewViewMode || "cards",
    templateDirty: state.templateDirty, source: state.poolSource || "", authors: state.authors,
    selections: currentSelections(),
  };
}

async function projectSnapshot() {
  const revision = autosaveRevision;
  const workspace = await api("/api/project", {});
  if (revision !== autosaveRevision) throw new SnapshotChangedError("The workspace changed while saving; please retry.");
  return { format: "qtpp-project", version: 1, workspace, ui: projectUi() };
}

class SnapshotChangedError extends Error {}

function openProjectStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("qtpp-projects", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("projects");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function projectStore(mode, value) {
  const db = await openProjectStore();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("projects", mode);
    const store = transaction.objectStore("projects");
    const request = mode === "readonly" ? store.get("autosave") : store.put(value, "autosave");
    transaction.oncomplete = () => { db.close(); resolve(request.result); };
    transaction.onerror = () => { db.close(); reject(transaction.error); };
    transaction.onabort = () => { db.close(); reject(transaction.error || new Error("Project save was aborted.")); };
  });
}

let autosaveTimer;
let autosaveInFlight = null;
let autosavePending = false;
let autosaveRevision = 0;
let autosaveSavedRevision = 0;
function scheduleAutosave() {
  if (!state.autosaveReady || !state.pool) return;
  autosaveRevision += 1;
  window.clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(saveAutosave, 500);
}

function saveAutosave() {
  if (autosaveInFlight) { autosavePending = true; return autosaveInFlight; }
  autosaveInFlight = (async () => {
    try {
      const revision = autosaveRevision;
      await projectStore("readwrite", await projectSnapshot());
      autosaveSavedRevision = revision;
      return { error: null };
    } catch (error) {
      if (error instanceof SnapshotChangedError) autosavePending = true;
      else setNotice(`Could not save this project locally: ${error.message}`, "error");
      return { error };
    } finally {
      autosaveInFlight = null;
      if (autosavePending) { autosavePending = false; scheduleAutosave(); }
    }
  })();
  return autosaveInFlight;
}

async function flushAutosave() {
  if (!state.autosaveReady || !state.pool) throw new Error("Local project saving is not ready");
  scheduleAutosave();
  const revision = autosaveRevision;
  window.clearTimeout(autosaveTimer);
  while (autosaveSavedRevision < revision) {
    const result = await saveAutosave();
    if (result.error && !(result.error instanceof SnapshotChangedError)) throw result.error;
  }
}

async function restoreProject(project, { restoreTagSession = false } = {}) {
  if (!project || project.format !== "qtpp-project" || project.version !== 1 ||
      !project.ui || typeof project.ui !== "object" || !project.ui.controls ||
      typeof project.ui.controls !== "object" || Array.isArray(project.ui.controls) ||
      !project.ui.quotas || !Array.isArray(project.ui.patterns) ||
      project.ui.patterns.some((rule) => !rule || typeof rule !== "object" || Array.isArray(rule)) ||
      !project.ui.concerns || typeof project.ui.concerns !== "object" || Array.isArray(project.ui.concerns) ||
      !project.workspace || !project.workspace.pool || !Array.isArray(project.workspace.runs)) {
    throw new Error("This is not a supported QTPP project file.");
  }
  for (const type of ["tossup", "bonus"]) {
    if (!Array.isArray(project.ui.quotas[type]) || project.ui.quotas[type].some((quota) => !quota || !quota.selector || typeof quota.selector !== "object")) {
      throw new Error("Project quotas are invalid.");
    }
  }
  const pool = project.workspace.pool;
  if (!Array.isArray(pool.tossups) || !Array.isArray(pool.bonuses)) throw new Error("Project pool is invalid.");
  const ids = {
    tossups: new Set(pool.tossups.map((question) => question.metadata?.id)),
    bonuses: new Set(pool.bonuses.map((question) => question.metadata?.id)),
  };
  if (project.ui.dirty) {
    if (!Array.isArray(project.ui.layouts) || project.ui.layouts.length !== project.workspace.draft_packets?.length) throw new Error("Project placements are invalid.");
    const seen = new Set();
    for (const layout of project.ui.layouts) {
      for (const type of ["tossups", "bonuses"]) {
        if (!Array.isArray(layout?.[type])) throw new Error("Project placements are invalid.");
        for (const id of layout[type]) {
          if (!ids[type].has(id) || seen.has(id)) throw new Error("Project placements contain unknown or duplicate questions.");
          seen.add(id);
        }
      }
    }
  }
  for (const [id, concern] of Object.entries(project.ui.concerns)) {
    if (!concern || concern.id !== id || !Number.isInteger(concern.packet) || concern.packet < 0 ||
        !Array.isArray(concern.question_ids) || concern.question_ids.length > 2 ||
        concern.question_ids.some((qid) => !ids.tossups.has(qid) && !ids.bonuses.has(qid)) ||
        !["unreviewed", "confirmed", "dismissed", "resolved"].includes(concern.status) ||
        typeof concern.note !== "string" || concern.note.length > 500 ||
        typeof concern.kind !== "string" ||
        (concern.preference !== undefined && typeof concern.preference !== "boolean") ||
        (concern.severity !== undefined && !["none", "soft", "hard"].includes(concern.severity))) {
      throw new Error("Project contains an invalid review concern.");
    }
  }
  const result = await api("/api/restore-project", { project: project.workspace });
  state.payload = null;
  state.layouts = null;
  poolLoaded(result.pool, project.ui.source || "Restored project", { restoreTagSession });
  if (project.workspace.template) loadTemplateForm(project.workspace.template);
  for (const type of ["tossup", "bonus"]) {
    byId(`${type}-quota-list`).innerHTML = project.ui.quotas[type].map(quotaRow).join("");
  }
  setPatterns(project.ui.patterns);
  for (const [id, value] of Object.entries(project.ui.controls)) {
    const input = byId(id);
    if (!input || input.type === "file") continue;
    if (input.type === "checkbox") input.checked = Boolean(value); else input.value = value;
  }
  for (const [name, values] of Object.entries(project.ui.selections || {})) {
    if (!["solvers", "similarities"].includes(name) || !Array.isArray(values)) continue;
    const inputName = name === "solvers" ? "solver" : "similarity";
    document.querySelectorAll(`input[name="${inputName}"]`).forEach((input) => { input.checked = values.includes(input.value); });
  }
  state.concerns = project.ui.concerns;
  state.reviewNeeds = Array.isArray(project.ui.reviewNeeds)
    ? project.ui.reviewNeeds.filter((index) => Number.isInteger(index) && index >= 0)
    : [];
  state.reviewHistory = Array.isArray(project.ui.reviewHistory) ? project.ui.reviewHistory : [];
  state.reviewFuture = Array.isArray(project.ui.reviewFuture) ? project.ui.reviewFuture : [];
  state.reviewViewMode = project.ui.reviewViewMode === "table" ? "table" : "cards";
  state.authors = project.ui.authors || {};
  state.reviewPacket = Number(project.ui.reviewPacket) || 0;
  state.templateDirty = Boolean(project.ui.templateDirty);
  if (result.payload) {
    updateRunState(result.payload);
    if (project.ui.dirty && Array.isArray(project.ui.layouts)) {
      state.layouts = project.ui.layouts;
      state.dirty = true;
    }
    showView("review");
  } else showView("configure");
  renderReview();
  scheduleFeasibility();
}

byId("save-project").addEventListener("click", async () => {
  try {
    const project = await projectSnapshot();
    download(new Blob([JSON.stringify(project, null, 2)], { type: "application/json" }), "qtpp-project.json");
  } catch (error) { setNotice(`Could not download project: ${error.message}`, "error"); }
});
byId("open-project").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (state.pool && !window.confirm("Opening this project replaces the current workspace. Continue?")) {
    event.target.value = "";
    return;
  }
  state.autosaveReady = false;
  window.clearTimeout(autosaveTimer);
  if (autosaveInFlight) await autosaveInFlight;
  try {
    await restoreProject(JSON.parse(await file.text()));
    setNotice("Project opened.", "success");
  } catch (error) { setNotice(`Could not open project: ${error.message}`, "error"); }
  state.autosaveReady = true;
  scheduleAutosave();
  event.target.value = "";
});
for (const name of ["input", "change", "click"]) {
  document.addEventListener(name, (event) => {
    if (name === "click" && event.target.closest("#save-project")) return;
    scheduleAutosave();
  });
}

initialize().then(async () => {
  state.startValue = byId("template-select").value;
  state.initialized = true;
  updateChrome();
  try {
    const saved = await projectStore("readonly");
    if (saved && window.confirm("Restore the locally saved QTPP project?")) await restoreProject(saved, { restoreTagSession: true });
  } catch (error) {
    setNotice(`Could not restore the locally saved project: ${error.message}`, "error");
  }
  state.autosaveReady = true;
});

window.addEventListener("beforeunload", (event) => {
  if (!state.dirty && !state.templateDirty && autosaveSavedRevision >= autosaveRevision) return;
  event.preventDefault();
  event.returnValue = "";
});

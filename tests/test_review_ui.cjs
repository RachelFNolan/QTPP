const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function reviewHarness() {
  const elements = {};
  const byId = (id) => {
    if (!elements[id]) {
      elements[id] = {
        innerHTML: "",
        handlers: {},
        attributes: {},
        hidden: false,
        appendChild(child) { this.child = child; },
        setAttribute(name, value) { this.attributes[name] = value; },
        focus() { this.focused = true; },
        scrollIntoView() { this.scrolled = true; },
        addEventListener(type, handler) {
          (this.handlers[type] ||= []).push(handler);
        },
        insertAdjacentHTML(_position, html) { this.innerHTML = html + this.innerHTML; },
      };
    }
    return elements[id];
  };
  const questions = [
    { id: "tu-1", type: "tossup", category: "History", subcategory: "World", question: "Synthetic tossup", answer: "Tossup answer" },
    { id: "b-1", type: "bonus", category: "History", subcategory: "World", leadin: "Synthetic lead", parts: [{ question: "Synthetic part", answer: "Bonus answer" }] },
  ];
  const suggestion = { id: "s1", kind: "theme", reason: "Possible connection", question_ids: ["tu-1", "b-1"] };
  const state = {
    layouts: [{ tossups: ["tu-1"], bonuses: ["b-1"] }],
    reviewPacket: 0,
    concerns: {},
    reviewNeeds: [],
    marks: [],
    markEditor: null,
    locations: {},
    dirty: false,
    payload: {
      selected_run: 0,
      runs: [{ index: 0, similarity_id: "balanced" }],
      baseline: { balanced: { mean: 5 } },
      draft: {
        packets: [{ name: "Packet 1" }],
        questions,
        packet_reviews: [{
          tossups: { actual: 1, required: 1 },
          bonuses: { actual: 1, required: 1 },
          quotas: [], composition: [], errors: [], suggestions: [suggestion],
        }],
        distribution_patterns: [],
      },
    },
  };
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const source = fs.readFileSync(path.join(__dirname, "../qtpp/web/app.js"), "utf8");
  const start = source.indexOf("function renderReview() {");
  const end = source.indexOf("function percent(", start);
  assert.ok(start >= 0 && end > start);
  const storage = new Map();
  const sessionStorage = {
    getItem(key) { return storage.get(key) ?? null; },
    setItem(key, value) { storage.set(key, value); },
    removeItem(key) { storage.delete(key); },
  };
  const context = vm.createContext({
    state, byId, escapeHtml,
    sessionStorage,
    document: { querySelector() { return null; }, querySelectorAll() { return []; } },
    updateChrome() {},
    reviewMessage() { return ""; },
    window: { confirm() { throw new Error("Unexpected confirmation"); } },
  });
  const scoreHelpers = source.slice(source.indexOf("function scoreIndex("), source.indexOf("function comparisonScore("));
  vm.runInContext(scoreHelpers + source.slice(start, end), context);
  context.api = async () => { throw new Error("Unexpected API call"); };
  context.setBusy = () => {};
  context.setNotice = (message, kind) => { context.lastNotice = { message, kind }; };
  context.flushAutosave = async () => { context.saved = (context.saved || 0) + 1; };
  context.scheduleAutosave = () => {};
  const click = (id, selector, target) => {
    const event = { target: { closest(query) { return query === selector ? target : null; } } };
    for (const handler of byId(id).handlers.click) handler(event);
  };
  return { state, suggestion, elements, context, click, byId, storage };
}

test("comparison displays index and percentage for the appropriate scorer", () => {
  const source = fs.readFileSync(path.join(__dirname, "../qtpp/web/app.js"), "utf8");
  const elements = {};
  const ownScore = { total: 1.5, adjacent_category: 0.5, same_packet: 0.5, nearby: 0.5 };
  const crossScore = { total: 3, adjacent_category: 1, same_packet: 1, nearby: 1 };
  const state = {
    yardstick: "referee",
    payload: {
      selected_run: 0,
      baseline: { balanced: { mean: 5, samples: 30 }, other: { mean: 2, samples: 30 } },
      yardsticks: [{ id: "balanced", name: "Balanced" }, { id: "other", name: "Other" }],
      draft: { report: { score: ownScore } },
      runs: [{
        index: 0, similarity_id: "balanced", similarity: "Balanced", solver: "baseline",
        score: ownScore, cross_scores: { balanced: ownScore, other: crossScore },
        normalized: { referee: 0.1, improvement: { balanced: 0.7, other: -0.5 } },
        seconds: 1, seed: 0, leftover_count: 0,
      }],
    },
  };
  const context = vm.createContext({
    state, byId(id) { return elements[id] ||= {}; },
    escapeHtml(value) { return String(value); }, helpTip() { return ""; },
    optionLabel(_kind, id) { return id; },
  });
  vm.runInContext(source.slice(source.indexOf("function scoreIndex("), source.indexOf("function reviewMessage()")), context);

  context.renderComparison();
  assert.match(elements["comparison-results"].innerHTML, /10\.0%/);
  assert.match(elements["comparison-results"].innerHTML, /30\.00/);
  assert.match(elements["comparison-results"].innerHTML, /70\.0% improvement on this scorer/);
  state.yardstick = "other";
  context.renderComparison();
  assert.match(elements["comparison-results"].innerHTML, /−50\.0%/);
  assert.match(elements["comparison-results"].innerHTML, /150\.00/);
  state.yardstick = "own";
  context.renderComparison();
  assert.match(elements["comparison-results"].innerHTML, /70\.0%/);
  assert.match(elements["comparison-results"].innerHTML, /30\.00/);

  state.payload.runs.push({
    index: 1, similarity_id: "other", similarity: "Other", solver: "baseline",
    score: { total: 1.4, adjacent_category: 0.4, same_packet: 0.5, nearby: 0.5 },
    normalized: { referee: 0, improvement: { balanced: 0, other: 0.3 } },
    seconds: 1, seed: 0, leftover_count: 0,
  });
  context.renderComparison();
  assert.match(elements["comparison-results"].innerHTML, /Best: baseline · Balanced<\/strong> with penalty index 30\.00/);
  assert.match(elements["comparison-results"].innerHTML, /70\.00/);

  state.payload.baseline.balanced.mean = 0;
  context.renderComparison();
  assert.match(elements["comparison-results"].innerHTML, /Ranking unavailable/);
  assert.match(elements["comparison-results"].innerHTML, /Random baseline is zero or missing/);
  assert.doesNotMatch(elements["comparison-results"].innerHTML, /NaN|Infinity|70\.0%/);
  state.yardstick = "referee";
  context.renderComparison();
  assert.match(elements["comparison-results"].innerHTML, /Ranking unavailable/);
});

test("weight sensitivity displays index values using the selected scorer baseline", () => {
  const source = fs.readFileSync(path.join(__dirname, "../qtpp/web/app.js"), "utf8");
  const host = {};
  const context = vm.createContext({
    byId() { return host; }, escapeHtml(value) { return value; }, helpTip() { return ""; },
    percent(value) { return `${(value * 100).toFixed(1)}%`; },
  });
  const helpers = source.slice(source.indexOf("function scoreIndex("), source.indexOf("function selectedScoreBaseline("));
  const sweep = source.slice(source.indexOf("const termNames ="), source.indexOf('byId("run-sweep").addEventListener'));
  vm.runInContext(helpers + sweep, context);
  const data = {
    similarity: "Balanced", insensitive: [],
    scale: [{ term: "adjacent_category", weight: 1, raw: 0.5, contribution: 0.5, share: 1 }],
    rows: [{ term: "adjacent_category", factor: 1, weight: 1,
      raw: { adjacent_category: 0.5, same_packet: 0, nearby: 0 },
      weighted_total: 1.5, membership_change: 0, order_change: 0 }],
  };
  context.renderSweep(data, 5);
  assert.match(host.innerHTML, /Index contribution/);
  assert.match(host.innerHTML, /<td>10\.00<\/td>/);
  assert.match(host.innerHTML, /<td>30\.00<\/td>/);
  context.renderSweep(data, 0);
  assert.match(host.innerHTML, /<td>Unavailable<\/td>/);
});

test("review and export navigation skips the removed audit page", () => {
  const html = fs.readFileSync(path.join(__dirname, "../qtpp/web/index.html"), "utf8");
  assert.doesNotMatch(html, /(?:id="view-audit"|data-(?:view|go)="audit")/);
  const review = html.slice(html.indexOf('id="view-review"'), html.indexOf('id="view-export"'));
  const exportPage = html.slice(html.indexOf('id="view-export"'));
  assert.match(review, /data-go="export"[^>]*>Next: Export/);
  assert.match(exportPage, /data-go="review"[^>]*>← Back: Review/);
  assert.match(html, /nav-num">05<\/span><span class="nav-text"><b>Export/);
});

test("guided sample moves directly from review to export with five steps", () => {
  const source = fs.readFileSync(path.join(__dirname, "../qtpp/web/app.js"), "utf8");
  const constants = source.slice(source.indexOf("const titles ="), source.indexOf("const byId ="));
  const guide = source.slice(source.indexOf("function updateDemoGuide()"), source.indexOf("async function initialize()"));
  const state = { demo: true, demoStage: 0 };
  const card = { hidden: false, innerHTML: "" };
  const next = { addEventListener(_type, handler) { this.click = handler; } };
  const visited = [];
  const context = vm.createContext({
    state, byId(id) { return id === "demo-guide" ? card : next; },
    escapeHtml(value) { return value; },
    showView(view) { visited.push(view); },
  });
  vm.runInContext(constants + guide, context);
  context.updateDemoGuide();
  assert.match(card.innerHTML, /Step 2 of 5/);
  next.click();
  next.click();
  assert.match(card.innerHTML, /Step 4 of 5/);
  next.click();
  assert.equal(visited.at(-1), "export");
  assert.match(card.innerHTML, /Step 5 of 5/);
  next.click();
  assert.equal(card.hidden, true);
  assert.deepEqual(visited, ["compare", "review", "export"]);
});

test("a successful new draft starts on Distribution Check without resetting on failure", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../qtpp/web/app.js"), "utf8");
  const start = source.indexOf('byId("run-build").addEventListener');
  const end = source.indexOf('byId("comparison-explainer").addEventListener', start);
  assert.ok(start >= 0 && end > start);
  const state = { payload: null, concerns: {}, reviewTab: "manual" };
  let handler;
  const context = vm.createContext({
    state,
    byId(id) {
      if (id === "run-build") return { addEventListener(_type, callback) { handler = callback; } };
      return { value: "1", checked: false };
    },
    document: { querySelectorAll() { return []; } },
    setBusy() {}, startProgress() {}, stopProgress() {}, updateChrome() {},
    currentTemplateFromForm() { return {}; },
    api: async () => ({ runs: [{}] }),
    updateRunState() { assert.equal(state.reviewTab, "distribution"); },
    showView() {}, setNotice() {},
  });
  vm.runInContext(source.slice(start, end), context);
  await handler({ currentTarget: {} });
  assert.equal(state.reviewTab, "distribution");
  state.reviewTab = "manual";
  context.api = async () => { throw new Error("Generation failed"); };
  await handler({ currentTarget: {} });
  assert.equal(state.reviewTab, "manual");
});

test("manual review can switch to a compact table", () => {
  const h = reviewHarness();
  h.state.reviewViewMode = "table";
  h.context.renderReview();
  h.context.setReviewTab("manual");
  const html = h.byId("packet-list").innerHTML;
  assert.match(html, /<table class="review-table">/);
  assert.match(html, /data-review-view/);
  assert.match(html, /Era \/ region/);
  assert.match(html, /data-regenerate-packet/);
});

test("regenerate uses current placements and supports undo without discarding notes", async () => {
  const h = reviewHarness();
  h.state.dirty = true;
  h.state.concerns.note = { note: "Keep this" };
  h.state.reviewHistory = [];
  h.state.reviewFuture = [];
  let request;
  h.context.api = async (route, body) => {
    request = { route, body };
    return { draft: { packets: [{ tossups: ["tu-1"], bonuses: ["b-1"] }] } };
  };
  h.context.updateRunState = (payload) => {
    h.state.layouts = payload.draft.packets;
    h.state.dirty = false;
  };
  h.click("packet-list", "[data-regenerate-packet]", {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(request.route, "/api/regenerate-packet");
  assert.deepEqual(JSON.parse(JSON.stringify(request.body)), {
    packet_index: 0, packets: [{ tossups: ["tu-1"], bonuses: ["b-1"] }],
  });
  assert.equal(h.state.reviewHistory.length, 1);
  assert.equal(h.state.concerns.note.note, "Keep this");
  assert.deepEqual(Array.from(h.state.reviewNeeds), [0]);
  assert.equal(h.state.dirty, false);
  h.click("packet-list", "[data-review-history]", { dataset: { reviewHistory: "undo" } });
  assert.equal(h.state.dirty, true);
  assert.equal(h.state.reviewFuture.length, 1);
});

test("failed packet regeneration leaves current edits and history intact", async () => {
  const h = reviewHarness();
  h.state.dirty = true;
  h.state.reviewHistory = [];
  h.context.api = async () => { throw new Error("Cannot regenerate"); };
  h.click("packet-list", "[data-regenerate-packet]", {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.state.dirty, true);
  assert.equal(h.state.reviewHistory.length, 0);
  assert.equal(h.context.lastNotice.message, "Cannot regenerate");
});

test("era and region tags belong to individual questions in Review", () => {
  const h = reviewHarness();
  const [tossup, bonus] = h.state.payload.draft.questions;
  h.state.reviewTags = {
    status: "ready", pool_key: "pool",
    vocabulary: { eras: ["Early & modern"], regions: ["Europe <West>", "East Asia"] },
    questions: { [tossup.id]: { eras: ["Early & modern"], regions: ["Europe <West>"] }, [bonus.id]: { eras: [], regions: ["East Asia"] } },
    overrides: {},
  };
  const questions = { [tossup.id]: tossup, [bonus.id]: bonus };
  h.context.renderReview();
  assert.doesNotMatch(h.byId("packet-list").innerHTML, /packet-tag-summary/);

  const tossupCard = h.context.renderQuestionCell(tossup.id, 0, "tossups", 0, questions);
  const bonusCard = h.context.renderQuestionCell(bonus.id, 0, "bonuses", 0, questions);
  assert.match(tossupCard, /Era: Early &amp; modern/);
  assert.match(tossupCard, /Region: Europe &lt;West&gt;/);
  assert.doesNotMatch(tossupCard, /East Asia/);
  assert.match(bonusCard, /Region: East Asia/);
  assert.doesNotMatch(bonusCard, /Era:|Early &amp; modern/);

  const context = h.context.renderQuestionContext(tossup.id, questions);
  assert.match(context, /Era: Early &amp; modern/);
  assert.match(context, /Region: Europe &lt;West&gt;/);
  h.state.showQuestionText = false;
  h.state.tagEditor = tossup.id;
  assert.match(h.context.renderQuestionContext(tossup.id, questions), /<details class="concern-question" open>/);
  h.state.tagEditor = null;
  const table = h.context.renderPacketTable(h.state.layouts[0], 0, questions);
  assert.match(table, /Era: Early &amp; modern/);
  assert.match(table, /Region: East Asia/);
  h.state.reviewTags.questions[bonus.id].regions = [];
  assert.doesNotMatch(h.context.renderQuestionCell(bonus.id, 0, "bonuses", 0, questions), /Era:|Region:/);
  assert.match(h.context.renderQuestionCell(bonus.id, 0, "bonuses", 0, questions), /No suggested tags/);
});

test("tag corrections replace suggestions and are kept only in session storage", () => {
  const h = reviewHarness();
  h.state.reviewTags = {
    status: "ready", pool_key: "pool-a",
    vocabulary: { eras: ["Ancient", "Medieval"], regions: ["France"] },
    questions: { "tu-1": { eras: ["Ancient"], regions: [] } }, overrides: {},
  };
  h.click("packet-list", "[data-tag-edit]", { dataset: { tagEdit: "tu-1" } });
  assert.match(h.byId("packet-list").innerHTML, /data-tag-editor="tu-1"/);
  assert.match(h.byId("packet-list").innerHTML, /value="Ancient" checked/);
  assert.match(h.byId("packet-list").innerHTML, /value="Medieval">/);
  const editor = {
    dataset: { tagEditor: "tu-1" },
    querySelectorAll() { return [{ dataset: { tagKind: "regions" }, value: "France" }]; },
  };
  h.click("packet-list", "[data-tag-save]", { closest() { return editor; } });
  assert.deepEqual(JSON.parse(h.storage.get("qtpp-review-tags-v1")), {
    pool_key: "pool-a", overrides: { "tu-1": { eras: [], regions: ["France"] } },
  });
  const html = h.context.renderQuestionTags(h.state.payload.draft.questions[0]);
  assert.doesNotMatch(html, /Ancient/);
  assert.match(html, /Region: France.*edited/);
});

test("tag suggestions restore only for the matching pool and ignore stale requests", async () => {
  const h = reviewHarness();
  h.storage.set("qtpp-review-tags-v1", JSON.stringify({
    pool_key: "pool-a", overrides: { "tu-1": { eras: [], regions: [] } },
  }));
  const result = (pool_key) => ({
    pool_key, status: "ready", vocabulary: { eras: ["Ancient"], regions: [] },
    questions: { "tu-1": { eras: ["Ancient"], regions: [] } }, error: null,
  });
  let resolveFirst;
  h.context.api = () => new Promise((resolve) => { resolveFirst = resolve; });
  h.state.tagRequest = 0;
  const first = h.context.requestReviewTags(true);
  h.context.api = async () => result("pool-b");
  await h.context.requestReviewTags(true);
  resolveFirst(result("pool-a"));
  await first;
  assert.equal(h.state.reviewTags.pool_key, "pool-b");
  assert.equal(Object.keys(h.state.reviewTags.overrides).length, 0);
  h.context.api = async () => result("pool-a");
  await h.context.requestReviewTags(true);
  assert.equal(h.state.reviewTags.overrides["tu-1"].eras.length, 0);
  assert.match(h.context.renderQuestionTags(h.state.payload.draft.questions[0]), /No tags \(edited\)/);
});

test("unavailable suggestions still allow editing and storage errors are visible", () => {
  const h = reviewHarness();
  h.state.reviewTags = {
    status: "unavailable", error: "Install the local model", pool_key: "pool",
    vocabulary: { eras: ["Ancient"], regions: ["France"] }, questions: {}, overrides: {},
  };
  h.context.renderReview();
  assert.match(h.byId("review-summary").innerHTML, /Install the local model/);
  assert.match(h.context.renderQuestionTags(h.state.payload.draft.questions[0]), /Edit tags/);
  assert.equal(h.context.renderQuestionTags({ id: "x", category: "Science" }), "");
  h.context.sessionStorage.setItem = () => { throw new Error("storage disabled"); };
  const editor = { dataset: { tagEditor: "tu-1" }, querySelectorAll() { return []; } };
  h.click("packet-list", "[data-tag-save]", { closest() { return editor; } });
  assert.match(h.context.lastNotice.message, /Could not save session tags: storage disabled/);
  assert.equal(h.state.reviewTags.overrides["tu-1"], undefined);
});

test("replacing a pool clears tab-only tag corrections", async () => {
  const h = reviewHarness();
  h.storage.set("qtpp-review-tags-v1", JSON.stringify({ pool_key: "old", overrides: {} }));
  h.state.tagRequest = 0;
  h.context.api = async () => ({
    pool_key: "new", status: "ready", vocabulary: { eras: [], regions: [] }, questions: {}, error: null,
  });
  h.context.startReviewTags(false);
  assert.equal(h.storage.has("qtpp-review-tags-v1"), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.state.reviewTags.pool_key, "new");
});

test("failure to clear old session tags remains visible after loading", async () => {
  const h = reviewHarness();
  h.state.tagRequest = 0;
  h.context.sessionStorage.removeItem = () => { throw new Error("storage disabled"); };
  h.context.api = async () => ({
    pool_key: "new", status: "ready", vocabulary: { eras: [], regions: [] }, questions: {}, error: null,
  });
  h.context.startReviewTags(false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(h.context.renderTagStatus(), /Could not clear previous session tags: storage disabled/);
});

test("invalid saved tag corrections are reported instead of silently discarded", async () => {
  const h = reviewHarness();
  h.state.tagRequest = 0;
  h.state.reviewTags = { status: "loading", overrides: {} };
  h.storage.set("qtpp-review-tags-v1", JSON.stringify({
    pool_key: "pool", overrides: { "tu-1": { eras: ["Unknown"], regions: [] } },
  }));
  h.context.api = async () => ({
    pool_key: "pool", status: "ready", vocabulary: { eras: ["Ancient"], regions: [] },
    questions: {}, error: null,
  });
  await h.context.requestReviewTags(true);
  assert.match(h.context.renderTagStatus(), /Stored tag corrections are invalid/);
});

test("edits made during a failed retry remain intact", async () => {
  const h = reviewHarness();
  h.state.tagRequest = 0;
  h.state.reviewTags = {
    status: "unavailable", pool_key: "pool",
    vocabulary: { eras: ["Ancient"], regions: [] }, questions: {}, overrides: {},
  };
  let reject;
  h.context.api = () => new Promise((_resolve, fail) => { reject = fail; });
  const pending = h.context.requestReviewTags();
  h.state.reviewTags.overrides = { "tu-1": { eras: ["Ancient"], regions: [] } };
  reject(new Error("network error"));
  await pending;
  assert.equal(h.state.reviewTags.overrides["tu-1"].eras[0], "Ancient");
  assert.equal(h.state.reviewTags.status, "unavailable");
});

test("asynchronous tags update only tag elements without rerendering review forms", async () => {
  const h = reviewHarness();
  h.state.view = "review";
  h.state.tagRequest = 0;
  h.state.reviewTags = { status: "loading", overrides: {} };
  const element = { dataset: { questionTags: "tu-1" }, innerHTML: "" };
  h.context.document.querySelectorAll = (selector) => selector === "[data-question-tags]" ? [element] : [];
  h.context.renderReview = () => { throw new Error("Review form was rerendered"); };
  h.context.api = async () => ({
    pool_key: "pool", status: "ready", vocabulary: { eras: ["Ancient"], regions: [] },
    questions: { "tu-1": { eras: ["Ancient"], regions: [] } }, error: null,
  });
  await h.context.requestReviewTags();
  assert.match(element.innerHTML, /Era: Ancient/);
  assert.match(h.byId("review-tag-status").innerHTML, /experimental suggestions/);
});

test("affected packets persist and can be marked reviewed", () => {
  const h = reviewHarness();
  h.state.reviewNeeds = [0];
  h.context.renderReview();
  assert.match(h.byId("review-summary").innerHTML, /Packets needing review/);
  assert.match(h.byId("review-summary").innerHTML, /data-review-needs-clear="0"/);
  h.click("review-summary", "[data-review-needs-clear]", { dataset: { reviewNeedsClear: "0" } });
  assert.deepEqual(h.state.reviewNeeds, []);
  assert.doesNotMatch(h.byId("review-summary").innerHTML, /Packets needing review/);
});

test("conflict review exposes filters and bounded pagination", () => {
  const h = reviewHarness();
  const review = h.state.payload.draft.packet_reviews[0];
  for (let index = 0; index < 21; index += 1) {
    review.suggestions.push({
      id: `extra-${index}`, kind: "theme", reason: `Extra concern ${index}`,
      question_ids: ["tu-1"],
    });
  }
  h.context.renderReview();
  const html = h.byId("packet-list").innerHTML;
  assert.match(html, /data-conflict-filter="status"/);
  assert.match(html, /data-conflict-filter="pair"/);
  assert.match(html, /data-conflict-filter="category"/);
  assert.match(html, /data-conflict-more/);
});

test("review tabs select one panel without rerendering or discarding shared input", () => {
  const h = reviewHarness();
  h.context.renderReview();
  assert.equal(h.state.reviewTab, "distribution");
  assert.equal(h.byId("review-panel-distribution").hidden, false);
  assert.equal(h.byId("review-panel-conflicts").hidden, true);
  assert.equal(h.byId("review-panel-manual").hidden, true);
  assert.equal(h.byId("review-tab-distribution").attributes["aria-selected"], "true");
  const html = h.byId("packet-list").innerHTML;
  assert.match(html, /role="tablist"/);
  assert.match(html, /Distribution Check/);
  assert.match(html, /Review potential auto-detected conflicts/);
  assert.match(html, /Manual packet ordering and review/);
  assert.equal((html.match(/id="concern-new-note"/g) || []).length, 1);
  assert.match(html, /data-mark-select-open/);

  const notes = h.byId("review-shared-notes");
  notes.unfinishedInput = "unfinished note";
  h.click("packet-list", "[data-review-tab]", { dataset: { reviewTab: "conflicts" } });
  assert.equal(h.state.reviewTab, "conflicts");
  assert.equal(h.byId("review-panel-conflicts").hidden, false);
  assert.equal(h.byId("review-notes-slot-conflicts").child, notes);
  h.click("packet-list", "[data-review-tab]", { dataset: { reviewTab: "manual" } });
  assert.equal(h.byId("review-panel-conflicts").hidden, true);
  assert.equal(h.byId("review-panel-manual").hidden, false);
  assert.equal(h.byId("review-notes-slot-manual").child.unfinishedInput, "unfinished note");
  assert.equal(h.byId("packet-list").innerHTML, html);
  h.context.renderReview();
  assert.equal(h.state.reviewTab, "manual");
  assert.equal(h.byId("review-panel-manual").hidden, false);
});

test("choosing another packet returns to Distribution Check", () => {
  const h = reviewHarness();
  h.state.payload.draft.packets.push({ name: "Packet 2" });
  h.state.payload.draft.packet_reviews.push({
    tossups: { actual: 0, required: 1 }, bonuses: { actual: 0, required: 1 },
    quotas: [], composition: [], errors: [], suggestions: [],
  });
  h.state.layouts.push({ tossups: [], bonuses: [] });
  const source = fs.readFileSync(path.join(__dirname, "../qtpp/web/app.js"), "utf8");
  const start = source.indexOf('byId("packet-list").addEventListener("change", (event) => {\n  const picker =');
  const end = source.indexOf("\n});", start) + "\n});".length;
  assert.ok(start >= 0 && end > start);
  vm.runInContext(source.slice(start, end), h.context);

  h.context.renderReview();
  for (const [tab, packet] of [["conflicts", "1"], ["manual", "0"]]) {
    h.context.setReviewTab(tab);
    const picker = { value: packet };
    const event = { target: { closest(selector) { return selector === "[data-review-packet]" ? picker : null; } } };
    for (const handler of h.byId("packet-list").handlers.change) handler(event);
    assert.equal(h.state.reviewPacket, Number(packet));
    assert.equal(h.state.reviewTab, "distribution");
    assert.equal(h.byId("review-panel-distribution").hidden, false);
    assert.equal(h.byId(`review-panel-${tab}`).hidden, true);
    assert.equal(h.byId("review-tab-distribution").attributes["aria-selected"], "true");
  }
});

test("review tabs support arrow keys, Home and End", () => {
  const h = reviewHarness();
  h.context.renderReview();
  const handler = h.byId("packet-list").handlers.keydown[0];
  const press = (tab, key) => {
    let prevented = false;
    handler({
      key,
      target: { closest() { return { dataset: { reviewTab: tab } }; } },
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true);
  };
  press("distribution", "ArrowLeft");
  assert.equal(h.state.reviewTab, "manual");
  assert.equal(h.byId("review-tab-manual").focused, true);
  assert.equal(h.byId("review-tab-manual").tabIndex, 0);
  assert.equal(h.byId("review-tab-distribution").tabIndex, -1);
  press("manual", "Home");
  assert.equal(h.state.reviewTab, "distribution");
  press("distribution", "End");
  assert.equal(h.state.reviewTab, "manual");
  press("manual", "ArrowRight");
  assert.equal(h.state.reviewTab, "distribution");
});

test("distribution references open and focus the destination tab", () => {
  const h = reviewHarness();
  h.context.renderReview();
  h.context.setReviewTab("conflicts");
  const link = { dataset: { distributionReference: "distribution-rule-1-1-1" } };
  let prevented = false;
  const event = {
    target: { closest(query) { return query === "[data-distribution-reference]" ? link : null; } },
    preventDefault() { prevented = true; },
  };
  for (const handler of h.byId("packet-list").handlers.click) handler(event);
  assert.equal(prevented, true);
  assert.equal(h.state.reviewTab, "distribution");
  assert.equal(h.byId("distribution-rule-1-1-1").focused, true);
  assert.equal(h.byId("distribution-rule-1-1-1").scrolled, true);
});

test("summary links open the relevant conflict or manual tab", () => {
  const h = reviewHarness();
  h.state.concerns.s1 = { ...h.suggestion, packet: 0, status: "confirmed" };
  h.context.renderReview();
  const conflictLink = { dataset: { concernPacket: "0", concernTab: "conflicts" } };
  h.click("review-summary", "[data-concern-packet]", conflictLink);
  assert.equal(h.state.reviewTab, "conflicts");
  assert.equal(h.byId("review-panel-conflicts").hidden, false);

  const cell = {
    dataset: { qid: "tu-1" },
    focus() { this.focused = true; },
    scrollIntoView() { this.scrolled = true; },
    classList: { add(value) { assert.equal(value, "mark-flash"); } },
  };
  h.context.document.querySelectorAll = () => [cell];
  h.click("review-summary", "[data-mark-jump]", { dataset: { markJump: "tu-1" } });
  assert.equal(h.state.reviewTab, "manual");
  assert.equal(cell.focused, true);
  assert.equal(cell.scrolled, true);
});

test("question marks can be opened from shared notes and remain open when switching tabs", () => {
  const h = reviewHarness();
  h.context.renderReview();
  h.context.setReviewTab("conflicts");
  h.byId("mark-question").value = "tu-1";
  h.click("packet-list", "[data-mark-select-open]", { dataset: {} });
  assert.equal(h.state.markEditor.questionId, "tu-1");
  assert.equal((h.byId("packet-list").innerHTML.match(/data-mark-editor="tu-1"/g) || []).length, 1);
  h.context.setReviewTab("manual");
  assert.equal(h.state.markEditor.questionId, "tu-1");
  assert.equal(h.byId("review-notes-slot-manual").child, h.byId("review-shared-notes"));
});

test("concern cards show expandable full question context and independent rule links", () => {
  const h = reviewHarness();
  const review = h.state.payload.draft.packet_reviews[0];
  review.errors = ["packet 1: separation error"];
  review.separation_references = [{
    anchor: "distribution-rule-1-1-1",
    error: review.errors[0],
    reason: "Repeated subcategory",
    question_ids: ["tu-1", "b-1"],
  }];
  h.context.renderReview();
  const html = h.byId("packet-list").innerHTML;
  assert.match(html, /<details class="concern-question" open>/);
  assert.match(html, /Synthetic tossup/);
  assert.match(html, /Synthetic lead/);
  assert.match(html, /Synthetic part/);
  assert.match(html, /Bonus answer/);
  assert.match(html, /id="distribution-rule-1-1-1"/);
  assert.match(html, /href="#distribution-rule-1-1-1"/);
  assert.match(html, /Not a separate concern/);
});

test("unreviewed subcategory suggestions from older drafts are hidden", () => {
  const h = reviewHarness();
  const oldSuggestion = {
    id: "legacy-subcategory",
    kind: "subcategory",
    reason: "Both are in Science / Physics.",
    question_ids: ["tu-1", "b-1"],
  };
  h.state.payload.draft.packet_reviews[0].suggestions.push(oldSuggestion);
  h.state.concerns.legacy = { ...oldSuggestion, id: "legacy", packet: 0 };

  h.context.renderReview();

  assert.doesNotMatch(h.byId("packet-list").innerHTML, /Earlier subcategory concern|Science \/ Physics/);
  assert.doesNotMatch(h.byId("review-summary").innerHTML, /Science \/ Physics/);

  h.state.concerns.confirmed = {
    ...oldSuggestion, id: "confirmed-subcategory", packet: 0, status: "confirmed",
  };
  h.context.renderReview();
  assert.match(h.byId("packet-list").innerHTML, /Kept as a concern · open/);
  assert.match(h.byId("review-summary").innerHTML, /Science \/ Physics/);
});

test("pair severity choices unify soft and hard conflict persistence", () => {
  const h = reviewHarness();
  h.state.concerns.s1 = { ...h.suggestion, packet: 0, status: "confirmed", severity: "none", preference: false };
  h.context.renderReview();
  const html = h.byId("packet-list").innerHTML;
  assert.match(html, /Pair choice/);
  assert.match(html, /Soft conflict — prefer separation/);
  assert.match(html, /Hard conflict — keep apart/);

  const select = { dataset: { concernSeverity: "s1" }, value: "hard" };
  h.byId("packet-list").handlers.change[0]({
    target: { closest() { return select; } },
  });
  assert.equal(h.state.concerns.s1.severity, "hard");
  assert.equal(h.state.concerns.s1.preference, false);

  select.value = "soft";
  h.byId("packet-list").handlers.change[0]({
    target: { closest() { return select; } },
  });
  assert.equal(h.state.concerns.s1.severity, "soft");
  assert.equal(h.state.concerns.s1.preference, true);
});

test("dismissed suggestions can be restored; resolved pair preferences remain editable", () => {
  const h = reviewHarness();
  h.state.concerns.s1 = { ...h.suggestion, packet: 0, status: "confirmed", preference: true, note: "Check" };
  h.context.renderReview();
  const row = {
    dataset: { concernId: "s1" },
    querySelector(selector) {
      if (selector === ".concern-note") return { value: "Check" };
      if (selector === "[data-concern-preference]") return { checked: true };
      return null;
    },
  };
  const button = { dataset: { concernStatus: "resolved" }, closest() { return row; } };
  h.click("packet-list", "[data-concern-status], [data-concern-save]", button);
  assert.equal(h.state.concerns.s1.status, "resolved");
  assert.equal(h.state.concerns.s1.preference, true);
  assert.match(h.byId("review-summary").innerHTML, /data-history-severity="s1"/);
  assert.doesNotMatch(h.byId("packet-list").innerHTML, /data-concern-id="s1"/);

  const severity = { dataset: { historySeverity: "s1" }, value: "none" };
  h.byId("review-summary").handlers.change[0]({
    target: { closest() { return severity; } },
  });
  assert.equal(h.state.concerns.s1.preference, false);
  severity.value = "soft";
  h.byId("review-summary").handlers.change[0]({
    target: { closest() { return severity; } },
  });
  h.click("review-summary", "[data-concern-restore]", { dataset: { concernRestore: "s1" } });
  assert.equal(h.state.concerns.s1.status, "confirmed");
  assert.equal(h.state.concerns.s1.preference, true);

  button.dataset.concernStatus = "dismissed";
  h.click("packet-list", "[data-concern-status], [data-concern-save]", button);
  assert.equal(h.state.concerns.s1.preference, false);
  assert.match(h.byId("packet-list").innerHTML, /Dismissed suggestions \(1\)/);
  h.click("packet-list", "[data-concern-restore]", { dataset: { concernRestore: "s1" } });
  assert.equal(h.state.concerns.s1.status, "unreviewed");
  assert.equal(h.state.concerns.s1.preference, false);
});

test("editor notes keep pair-fix controls and opening a mark provides feedback", () => {
  const h = reviewHarness();
  h.state.concerns.n1 = {
    id: "n1", packet: 0, kind: "note", status: "confirmed", preference: false,
    note: "Check", question_ids: ["tu-1", "b-1"],
  };
  h.context.renderReview();
  const markButton = { dataset: { markOpen: "tu-1" } };
  h.click("packet-list", "[data-mark-open]", markButton);
  assert.equal(h.state.markEditor.questionId, "tu-1");
  const html = h.byId("packet-list").innerHTML;
  assert.match(html, /data-concern-id="n1"[\s\S]*?data-concern-suggest/);
  assert.match(html, /title="Editor mark form open"[^>]*aria-expanded="true"/);
  assert.match(html, /your own follow-up note, separate from generated suggestions/);
});

test("repeated pair reasons merge into one card and actions apply to every id", () => {
  const h = reviewHarness();
  const review = h.state.payload.draft.packet_reviews[0];
  review.suggestions.push({ id: "s2", kind: "alternate", reason: "Both have alternate subcategory Law.", question_ids: ["b-1", "tu-1"] });
  h.context.renderReview();
  let html = h.byId("packet-list").innerHTML;
  assert.equal((html.match(/data-concern-ids="s1,s2"/g) || []).length, 1);
  assert.match(html, /Question pair · 2 reasons/);
  assert.match(html, /Possible connection/);
  assert.match(html, /alternate subcategory Law/);
  assert.match(html, /Keep as a concern/);
  assert.match(html, /Suggest swaps/);

  const row = {
    dataset: { concernId: "s1", concernIds: "s1,s2" },
    querySelector(selector) { return selector === ".concern-note" ? { value: "Pair note" } : null; },
  };
  const confirm = { dataset: { concernStatus: "confirmed" }, closest() { return row; } };
  h.context.window.confirm = () => false;
  h.click("packet-list", "[data-concern-status], [data-concern-save]", confirm);
  assert.deepEqual(["s1", "s2"].map((id) => h.state.concerns[id].status), ["confirmed", "confirmed"]);
  assert.deepEqual(["s1", "s2"].map((id) => h.state.concerns[id].note), ["Pair note", "Pair note"]);

  confirm.dataset.concernStatus = "dismissed";
  h.click("packet-list", "[data-concern-status], [data-concern-save]", confirm);
  html = h.byId("packet-list").innerHTML;
  assert.match(html, /Dismissed suggestions \(1\)/);
  h.click("packet-list", "[data-concern-restore]", { dataset: { concernRestore: "s1", concernIds: "s1,s2" } });
  assert.deepEqual(["s1", "s2"].map((id) => h.state.concerns[id].status), ["unreviewed", "unreviewed"]);
});

test("question text can be collapsed with the page-level toggle", () => {
  const h = reviewHarness();
  h.context.renderReview();
  assert.match(h.byId("packet-list").innerHTML, /data-question-text-toggle checked/);
  h.byId("packet-list").handlers.change[0]({
    target: { closest() { return { checked: false }; } },
  });
  const html = h.byId("packet-list").innerHTML;
  assert.doesNotMatch(html, /<details class="concern-question" open>/);
  assert.doesNotMatch(html, /data-question-text-toggle checked/);
  assert.match(html, /Synthetic tossup/);
});

test("suggested swaps render under the pair they were requested for", () => {
  const h = reviewHarness();
  h.state.payload.draft.packet_reviews[0].suggestions.push(
    { id: "s2", kind: "theme", reason: "Other pair", question_ids: ["tu-1", "tu-2"] },
  );
  h.state.payload.draft.questions.push({ id: "tu-2", type: "tossup", category: "History", subcategory: "World", question: "Second tossup", answer: "Second answer" });
  h.state.layouts[0].tossups.push("tu-2");
  h.state.swapPreview = { pair: "b-1|tu-1", suggestions: [], before: "" };
  h.context.renderReview();
  const html = h.byId("packet-list").innerHTML;
  const preview = html.indexOf("Suggested swaps");
  assert.equal((html.match(/Suggested swaps/g) || []).length, 1);
  assert.ok(preview > html.indexOf('data-concern-id="s1"'));
  assert.ok(preview < html.indexOf('data-concern-id="s2"'));
});

test("swap previews show score change, more results, and manual candidates when none", () => {
  const h = reviewHarness();
  const base = { impact: [], layouts: [], moving: "tu-1", replacement: "b-1", from_packet: 1, to_packet: 1 };
  h.state.swapPreview = {
    pair: "b-1|tu-1", before: "", request: { limit: 3 }, total: 5,
    suggestions: [{ ...base, score_change: -0.5 }, { ...base, score_change: 0.25, to_packet: 2 }],
    manual_candidates: [],
  };
  h.context.renderReview();
  let html = h.byId("packet-list").innerHTML;
  assert.match(html, /Penalty index change -10\.00 \(lower is better\)/);
  assert.match(html, /Penalty index change \+5\.00 \(higher is worse\)/);
  assert.match(html, /Within Packet 1/);
  assert.match(html, /data-swap-more>Show more \(3 more\)/);

  h.state.swapPreview = {
    pair: "b-1|tu-1", before: "", request: { limit: 3 }, total: 0, suggestions: [],
    manual_candidates: [{ moving: "tu-1", total: 1, candidates: [{ id: "b-1", reason: "same subcategory", packet: null }] }],
  };
  h.context.renderReview();
  html = h.byId("packet-list").innerHTML;
  assert.match(html, /No valid automatic swap/);
  assert.match(html, /Unassigned · Bonus answer[\s\S]*same subcategory/);
  assert.doesNotMatch(html, /data-swap-more/);
});

test("a swap that was just applied shows before and after scores and can be undone", async () => {
  const h = reviewHarness();
  h.state.payload.draft.report = { score: { total: 3.5 } };
  h.state.lastSwap = { beforeLayouts: [{ tossups: ["tu-1"], bonuses: ["b-1"] }], beforeScore: 4, after: JSON.stringify(h.state.layouts) };
  h.context.renderReview();
  assert.match(h.byId("packet-list").innerHTML, /80\.00 → 70\.00 \(-10\.00; lower is better\)/);
  assert.match(h.byId("packet-list").innerHTML, /data-undo-swap/);
  h.state.layouts[0].tossups = [];
  h.context.renderReview();
  assert.doesNotMatch(h.byId("packet-list").innerHTML, /data-undo-swap/);
});

test("swap index is explicitly unavailable when the random baseline is zero", () => {
  const h = reviewHarness();
  h.state.payload.baseline.balanced.mean = 0;
  h.state.payload.draft.report = { score: { total: 0 } };
  h.state.lastSwap = { beforeScore: 0, after: JSON.stringify(h.state.layouts) };
  h.state.swapPreview = {
    pair: "b-1|tu-1", suggestions: [{
      impact: [], moving: "tu-1", replacement: "b-1", from_packet: 1, to_packet: 1, score_change: 0,
    }],
  };
  h.context.renderReview();
  const html = h.byId("packet-list").innerHTML;
  assert.match(html, /Penalty index unavailable: random baseline is zero or missing/);
  assert.match(html, /Penalty index change unavailable: random baseline is zero or missing/);
  assert.doesNotMatch(html, /NaN|Infinity/);
});

test("reset removes every concern, note and mark and saves immediately", async () => {
  const h = reviewHarness();
  const calls = [];
  h.context.api = async (route, body) => { calls.push([route, body]); return { marks: [] }; };
  h.context.window.confirm = () => true;
  h.state.concerns.n1 = { id: "n1", packet: 0, kind: "note", status: "confirmed", note: "Mine", question_ids: [] };
  h.state.concerns.s1 = { ...h.suggestion, packet: 0, status: "dismissed" };
  h.state.marks = [{ mark_id: "m1", question_id: "tu-1", status: "open" }, { mark_id: "m2", question_id: "b-1", status: "removed" }];
  h.context.renderReview();
  h.click("packet-list", "[data-reset-notes]", { dataset: {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(Object.keys(h.state.concerns).length, 0);
  assert.equal(JSON.stringify(calls), JSON.stringify([["/api/mark", { mark_id: "m1", status: "removed" }]]));
  assert.equal(h.context.saved, 1);
  assert.doesNotMatch(h.byId("packet-list").innerHTML, /Mine/);
});

function useRealAutosave(h) {
  const source = fs.readFileSync(path.join(__dirname, "../qtpp/web/app.js"), "utf8");
  const start = source.indexOf("async function projectSnapshot()");
  const end = source.indexOf("async function restoreProject(", start);
  assert.ok(start >= 0 && end > start);
  h.state.pool = {};
  h.state.autosaveReady = true;
  h.context.window.setTimeout = setTimeout;
  h.context.window.clearTimeout = clearTimeout;
  h.context.projectUi = () => ({ concerns: JSON.parse(JSON.stringify(h.state.concerns)) });
  vm.runInContext(source.slice(start, end), h.context);
}

test("reset waits for an older in-flight save and persists the cleared state", async () => {
  const h = reviewHarness();
  useRealAutosave(h);
  h.context.window.confirm = () => true;
  h.state.concerns.n1 = { id: "n1", packet: 0, kind: "note", status: "confirmed", note: "Mine", question_ids: [] };
  h.context.api = async () => ({});
  let release;
  let started;
  const firstStarted = new Promise((resolve) => { started = resolve; });
  const firstWrite = new Promise((resolve) => { release = resolve; });
  const writes = [];
  h.context.projectStore = async (_mode, value) => {
    writes.push(value);
    if (writes.length === 1) { started(); await firstWrite; }
  };
  const oldSave = h.context.saveAutosave();
  await firstStarted;
  const reset = h.context.resetReviewNotes({});
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.notEqual(h.context.lastNotice?.kind, "success");
  release();
  await oldSave;
  await reset;
  assert.equal(writes.length, 2);
  assert.equal(writes[0].ui.concerns.n1.note, "Mine");
  assert.equal(Object.keys(writes[1].ui.concerns).length, 0);
  assert.equal(h.context.lastNotice.kind, "success");
  h.context.window.clearTimeout(vm.runInContext("autosaveTimer", h.context));
});

test("failed reset save reports an error and can be retried after notes are cleared", async () => {
  const h = reviewHarness();
  useRealAutosave(h);
  h.context.window.confirm = () => true;
  h.state.concerns.n1 = { id: "n1", packet: 0, kind: "note", status: "confirmed", note: "Mine", question_ids: [] };
  h.context.api = async () => ({});
  let fail = true;
  let saved;
  h.context.projectStore = async (_mode, value) => {
    if (fail) throw new Error("storage unavailable");
    saved = value;
  };
  await h.context.resetReviewNotes({});
  assert.equal(h.context.lastNotice.kind, "error");
  assert.match(h.context.lastNotice.message, /storage unavailable.*may not survive a reload/);
  assert.equal(Object.keys(h.state.concerns).length, 0);
  fail = false;
  await h.context.resetReviewNotes({});
  assert.equal(h.context.lastNotice.kind, "success");
  assert.equal(Object.keys(saved.ui.concerns).length, 0);
  h.context.window.clearTimeout(vm.runInContext("autosaveTimer", h.context));
});

test("a failed mark removal reports a partial reset and preserves remaining concerns", async () => {
  const h = reviewHarness();
  h.context.window.confirm = () => true;
  h.state.concerns.n1 = { id: "n1", packet: 0, kind: "note", status: "confirmed", note: "Mine", question_ids: [] };
  h.state.marks = [{ mark_id: "m1", status: "open" }, { mark_id: "m2", status: "open" }];
  h.context.api = async (_route, body) => {
    if (body.mark_id === "m2") throw new Error("mark write failed");
    return { marks: [{ mark_id: "m2", status: "open" }] };
  };
  await h.context.resetReviewNotes({});
  assert.equal(h.context.lastNotice.kind, "error");
  assert.match(h.context.lastNotice.message, /mark write failed/);
  assert.equal(h.state.concerns.n1.note, "Mine");
  assert.equal(h.state.marks.length, 1);
  assert.equal(h.context.saved, undefined);
});

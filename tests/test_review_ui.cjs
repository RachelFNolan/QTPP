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
    marks: [],
    markEditor: null,
    locations: {},
    dirty: false,
    payload: {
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
  const end = source.indexOf("function renderConflictSide(", start);
  assert.ok(start >= 0 && end > start);
  const context = vm.createContext({
    state, byId, escapeHtml,
    updateChrome() {},
    reviewMessage() { return ""; },
    window: { confirm() { throw new Error("Unexpected confirmation"); } },
  });
  vm.runInContext(source.slice(start, end), context);
  context.api = async () => { throw new Error("Unexpected API call"); };
  context.setBusy = () => {};
  context.setNotice = (message, kind) => { context.lastNotice = { message, kind }; };
  context.flushAutosave = async () => { context.saved = (context.saved || 0) + 1; };
  context.scheduleAutosave = () => {};
  const click = (id, selector, target) => {
    const event = { target: { closest(query) { return query === selector ? target : null; } } };
    for (const handler of byId(id).handlers.click) handler(event);
  };
  return { state, suggestion, elements, context, click, byId };
}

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
  assert.match(h.byId("review-summary").innerHTML, /data-history-preference="s1" checked/);
  assert.doesNotMatch(h.byId("packet-list").innerHTML, /data-concern-id="s1"/);

  const checkbox = { dataset: { historyPreference: "s1" }, checked: false };
  h.byId("review-summary").handlers.change[0]({
    target: { closest() { return checkbox; } },
  });
  assert.equal(h.state.concerns.s1.preference, false);
  checkbox.checked = true;
  h.byId("review-summary").handlers.change[0]({
    target: { closest() { return checkbox; } },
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
  assert.match(html, /Soft score change -0\.50/);
  assert.match(html, /improves the soft score by 0\.50/);
  assert.match(html, /Soft score change \+0\.25/);
  assert.match(html, /worsens the soft score by 0\.25/);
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
  assert.match(h.byId("packet-list").innerHTML, /4\.00 → 3\.50 \(-0\.50; lower is better\)/);
  assert.match(h.byId("packet-list").innerHTML, /data-undo-swap/);
  h.state.layouts[0].tossups = [];
  h.context.renderReview();
  assert.doesNotMatch(h.byId("packet-list").innerHTML, /data-undo-swap/);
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

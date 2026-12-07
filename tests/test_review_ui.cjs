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
  assert.match(html, /<details class="concern-question">/);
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
  assert.match(h.byId("packet-list").innerHTML, /Confirmed · still open/);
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

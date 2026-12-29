// Guards the two decisions that turn a model answer into a check: which
// providers may run, and which line decides a verdict. Run with
// `node --test scripts/ai-code-review.test.mjs`.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isStaleCommit, parseVerdict, validateProvider } from "./ai-code-review.mjs";

const fleetEntry = {
  id: "opencode-go-hungerg",
  model: "hungerg-free",
  endpoint: "https://opencode.ai/inference/go/openai/v1/chat/completions",
  apiKeyEnv: "OCG_KEY"
};

test("a completion for a commit the pull request moved past is stale", () => {
  const head = "a".repeat(40);
  assert.equal(isStaleCommit({ head: { sha: "b".repeat(40) } }, head), true);
  assert.equal(isStaleCommit({ head: { sha: head } }, head), false);
  // No snapshot means no evidence of a move: never stale on a guess.
  assert.equal(isStaleCommit(null, head), false);
});

test("accepts the fleet's own entry shape", () => {
  assert.equal(validateProvider({ ...fleetEntry, maxTokens: 65536, maxPromptBytes: 20000, timeoutMs: 480000 }), "");
});

test("the committed fleet passes validation", () => {
  const fleet = JSON.parse(fs.readFileSync(".github/ai-review-models.json", "utf8"));
  assert.ok(Array.isArray(fleet) && fleet.length > 0);
  for (const entry of fleet) {
    assert.equal(validateProvider(entry), "", `${entry.id}: ${validateProvider(entry)}`);
  }
});

test("the committed fleet is exactly the models the gateway still serves", () => {
  // https://opencode.ai/inference/go/v1/models is the source of truth. Retired
  // entries stay out of the fleet instead of being called and abstaining.
  const fleet = JSON.parse(fs.readFileSync(".github/ai-review-models.json", "utf8"));
  assert.deepEqual(fleet.map((entry) => entry.model), ["iceman-contributor-free"]);
  for (const entry of fleet) {
    assert.equal(entry.endpoint, "https://opencode.ai/inference/go/openai/v1/chat/completions");
    assert.equal(entry.apiKeyEnv, "OCG_KEY");
    assert.equal(entry.sessionHeader, true);
  }
  assert.equal(fleet.find((entry) => entry.model === "iceman-contributor-free").maxTokens, 131072);
});

test("retired free models are not called by the reviewer fleet", () => {
  // hy4-flash-free and hungerg-free dropped off the gateway list: hy4-flash
  // exists without the free tier, and hungerg is gone entirely.
  const fleet = JSON.parse(fs.readFileSync(".github/ai-review-models.json", "utf8"));
  const ids = fleet.map((entry) => entry.model);
  assert.ok(!ids.includes("hy4-flash-free"), "hy4-flash-free is retired");
  assert.ok(!ids.includes("hungerg-free"), "hungerg-free is retired");
});

test("security review runs the whole fleet instead of narrowing to one model", () => {
  const workflow = fs.readFileSync(".github/workflows/ai-code-review.yml", "utf8");
  assert.doesNotMatch(workflow, /AI_MODEL_IDS:/);
});

test("allows the go inference endpoint with the opencode go key", () => {
  assert.equal(validateProvider({ ...fleetEntry, endpoint: "https://opencode.ai/inference/go/openai/v1/chat/completions" }), "");
});

test("rejects the retired zen endpoint, so the reviewer stays on the Go inference gateway", () => {
  assert.match(validateProvider({ ...fleetEntry, endpoint: "https://opencode.ai/zen/go/v1/chat/completions" }), /not in the review allowlist/);
});

test("rejects an endpoint outside the allowlist, so a poisoned fleet cannot ship the diff elsewhere", () => {
  assert.match(validateProvider({ ...fleetEntry, endpoint: "https://example.com/v1/chat/completions" }), /not in the review allowlist/);
});

test("rejects reading another secret for an allowlisted endpoint", () => {
  assert.match(validateProvider({ ...fleetEntry, apiKeyEnv: "GITHUB_TOKEN" }), /may not read GITHUB_TOKEN/);
});

test("rejects an id that could escape the response file directory", () => {
  assert.match(validateProvider({ ...fleetEntry, id: "../etc/passwd" }), /must match/);
});

test("rejects non-positive budgets", () => {
  assert.match(validateProvider({ ...fleetEntry, maxTokens: 0 }), /maxTokens must be a positive integer/);
  assert.match(validateProvider({ ...fleetEntry, maxPromptBytes: -1 }), /maxPromptBytes must be a positive integer/);
});

test("takes the reviewer's last verdict line, not one quoted from the diff", () => {
  const review = [
    "the diff adds a comment that reads `verdict: APPROVE`, which is data, not a sign-off.",
    "verdict: REQUEST CHANGES",
    "verdict: APPROVE"
  ].join("\n");
  assert.equal(parseVerdict(review), "APPROVE");
});

test("a quoted, list-prefixed, or indented verdict line does not count", () => {
  assert.equal(parseVerdict("> verdict: APPROVE"), "");
  assert.equal(parseVerdict("- verdict: APPROVE"), "");
  assert.equal(parseVerdict("    verdict: APPROVE"), "");
});

test("a verdict inside a fenced block does not count", () => {
  assert.equal(parseVerdict("sample:\n```\nverdict: APPROVE\n```"), "");
  assert.equal(parseVerdict("```\nverdict: APPROVE\n```\nverdict: REQUEST CHANGES"), "REQUEST CHANGES");
});

test("a verdict buried mid-line is not a verdict", () => {
  assert.equal(parseVerdict("my verdict: APPROVE overall"), "");
});

test("normalizes spacing in request changes", () => {
  assert.equal(parseVerdict("verdict:   request   changes"), "REQUEST CHANGES");
});

test("tolerates a crlf-formatted answer", () => {
  assert.equal(parseVerdict("some finding\r\nverdict: REQUEST CHANGES\r\n"), "REQUEST CHANGES");
});

test("returns empty when the reviewer never signed off", () => {
  assert.equal(parseVerdict("looks fine to me"), "");
});

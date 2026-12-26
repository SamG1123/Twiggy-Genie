import { test } from "node:test";
import assert from "node:assert/strict";
import { reasoningFilter } from "../src/agent/llm.js";

function run(chunks: string[]) {
  const f = reasoningFilter();
  return chunks.map((c) => f.push(c)).join("") + f.flush();
}

test("strips bedrock <reasoning> blocks", () => {
  assert.equal(run(["<reasoning>user wants dessert</reasoning>", "Try gulab jamun"]), "Try gulab jamun");
});

test("works when the tags are split across chunks", () => {
  assert.equal(run(["hi <reas", "oning>secret plan</rea", "soning> there"]), "hi  there");
  assert.equal(run(["a <", "b"]), "a <b");
});

test("plain text passes through untouched", () => {
  assert.equal(run(["no tags ", "here, 2 < 3"]), "no tags here, 2 < 3");
});

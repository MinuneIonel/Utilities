import assert from "node:assert/strict";
import { test } from "node:test";
import type { Model } from "../src/engine/model.ts";
import { restore, restoreText } from "../src/engine/restore.ts";
import { fold, normalize, tokenize } from "../src/engine/text.ts";

function miniModel(): Model {
  return {
    temperature: 1,
    forms: new Map([
      ["tara", ["țară", "țara"]],
      ["fata", ["fata", "față"]],
      ["si", ["și"]],
      ["fara", ["fără"]],
    ]),
    prior: new Map([
      ["tara", new Float64Array([1000, -1000])],
      ["fata", new Float64Array([1000, -1000])],
    ]),
    own: new Map(),
    shared: new Map(),
    guess: new Map(),
    stats: { words: 4, ambiguous: 2 },
  };
}

test("normalize converts legacy cedillas to comma-below letters", () => {
  assert.equal(normalize("Şi ţa\u015f\u0163"), "Și țașț");
  assert.equal(fold("Și țăran"), "si taran");
});

test("restore preserves casing, sourceText offsets and supports overrides", () => {
  const m = miniModel();
  const r = restore("Si Fara tara!", m);
  assert.equal(r.text, "Și Fără țară!");
  assert.equal(r.sourceText, "Si Fara tara!");
  assert.equal(r.sourceText.slice(r.words[2].start, r.words[2].end), "tara");

  const forced = restore("Si Fara tara!", m, { overrides: new Map([[2, "țara"]]) });
  assert.equal(forced.text, "Și Fără țara!");
  assert.equal(forced.words[2].source, "override");
});

test("keepExisting never produces NaN probabilities when agreeing candidate underflows to 0", () => {
  const m = miniModel();
  // 'față' is the only candidate agreeing with typed 'față', and its exp(-2000) underflows to 0
  const r = restore("față", m, { keepExisting: true });
  assert.equal(r.text, "față");
  assert.equal(r.words[0].alternatives.length, 1);
  assert.equal(r.words[0].alternatives[0].p, 1);
});

test("tokenize and restoreText handle punctuation and cedilla inputs", () => {
  const toks = tokenize("Şi, fara.");
  assert.equal(toks.length, 2);
  assert.equal(restoreText("Şi, fara.", miniModel()), "Și, fără.");
});

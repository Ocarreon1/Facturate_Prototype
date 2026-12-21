import test from "node:test";
import assert from "node:assert/strict";
import { applyTransforms, isValidTransform, canonicalTransform } from "../core/engine.mjs";

test("isValidTransform acepta el sinonimo uppercase", () => {
  assert.equal(isValidTransform("uppercase"), true);
  assert.equal(isValidTransform("lowercase"), true);
});

test("applyTransforms aplica uppercase como upper", () => {
  assert.equal(applyTransforms("abc", ["uppercase"]), "ABC");
  assert.equal(applyTransforms("ABC", ["lowercase"]), "abc");
});

test("canonicalTransform normaliza sinonimos", () => {
  assert.equal(canonicalTransform("uppercase"), "upper");
  assert.equal(canonicalTransform("LowerCase"), "lower");
  assert.equal(canonicalTransform("trim"), "trim");
});

test("transforms canonicos siguen funcionando", () => {
  assert.equal(applyTransforms("  abc  ", ["trim", "upper"]), "ABC");
  assert.equal(applyTransforms("abc123", ["digits"]), "123");
  assert.equal(isValidTransform("upper"), true);
});
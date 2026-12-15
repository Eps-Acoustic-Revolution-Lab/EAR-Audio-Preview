"use strict";

function assert(value, message) {
  if (!value) {
    throw new Error(message || "Assertion failed");
  }
}

assert.ok = assert;
assert.equal = function equal(actual, expected, message) {
  if (actual != expected) {
    throw new Error(message || `Expected ${actual} == ${expected}`);
  }
};
assert.strictEqual = function strictEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(message || `Expected ${actual} === ${expected}`);
  }
};

module.exports = assert;

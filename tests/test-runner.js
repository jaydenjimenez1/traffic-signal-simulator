/*
 * test-runner.js — a tiny testing framework (about 50 lines).
 *
 * Big projects use libraries like Jest or Mocha. Ours only needs three
 * kinds of check, so we write them ourselves and avoid any install:
 *
 *   t.close(label, actual, expected, tolerance)  numbers within a tolerance
 *   t.equal(label, actual, expected)             exactly equal (text, whole numbers)
 *   t.ok(label, condition)                       something is true
 *
 * Why a tolerance? Our hand calculations are rounded (e.g. 13.865 s), and
 * computers store decimals with tiny rounding errors, so we check that the
 * answer is "close enough" instead of identical.
 */
const TestRunner = (function () {
  const tests = [];

  // Register a test. `fn` receives `t`, the object with the check methods.
  function test(name, fn) {
    tests.push({ name, fn });
  }

  function runOne(testCase) {
    const checks = [];
    const t = {
      close(label, actual, expected, tolerance = 1e-9) {
        const pass = Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
        checks.push({ label, actual, expected: `${expected} ± ${tolerance}`, pass });
      },
      equal(label, actual, expected) {
        checks.push({ label, actual, expected, pass: actual === expected });
      },
      ok(label, condition) {
        checks.push({ label, actual: String(Boolean(condition)), expected: 'true', pass: Boolean(condition) });
      },
    };

    let error = null;
    try {
      testCase.fn(t);
    } catch (e) {
      error = e; // a crash inside a test counts as a failure
    }
    return { name: testCase.name, checks, error, pass: !error && checks.every((c) => c.pass) };
  }

  function runAll() {
    return tests.map(runOne);
  }

  return { test, runAll };
})();

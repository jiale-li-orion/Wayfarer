import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { pressureSignals } from "../src/shared/pressure";

const propertyOptions = {
  numRuns: process.env.WAYFARER_PROPERTY_RUNS === "5000" ? 5000 : 500,
  seed: 20261209,
};

const memoryWarning = "可用物理内存低于 10%";
const commitWarning = "Windows 提交量达到上限的 85%";
const psiWarning = "近 10 秒内存等待达到 10%";

const positiveCapacity = fc.integer({ min: 1, max: 1_000_000 });

const ratioInput = positiveCapacity.chain((total) =>
  fc.integer({ min: 0, max: total * 2 }).map((available) => ({ total, available })),
);

test("property: memory warning matches the strict integer-ratio contract", () => {
  fc.assert(
    fc.property(ratioInput, ({ total, available }) => {
      const actual = pressureSignals({
        system: { memory: { total, available } },
      }).includes(memoryWarning);
      assert.equal(actual, available * 10 < total);
    }),
    propertyOptions,
  );
});

test("property: memory threshold is stable below, at, and above 10%", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 100_000 }).map((n) => n * 10),
      fc.integer({ min: -1, max: 1 }),
      (total, delta) => {
        const available = total / 10 + delta;
        const actual = pressureSignals({
          system: { memory: { total, available } },
        }).includes(memoryWarning);
        assert.equal(actual, delta < 0);
      },
    ),
    propertyOptions,
  );
});

test("property: commit warning matches the inclusive 85% contract", () => {
  fc.assert(
    fc.property(
      positiveCapacity,
      fc.integer({ min: 0, max: 2_000_000 }),
      (commitLimit, rawCommitUsed) => {
        const commitUsed = Math.min(rawCommitUsed, commitLimit * 2);
        const actual = pressureSignals({
          system: { memory: { total: 1, available: 1, commitLimit, commitUsed } },
        }).includes(commitWarning);
        assert.equal(actual, commitUsed * 100 >= commitLimit * 85);
      },
    ),
    propertyOptions,
  );
});

test("property: commit threshold includes exactly 85%", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 100_000 }).map((n) => n * 100),
      fc.integer({ min: -1, max: 1 }),
      (commitLimit, delta) => {
        const commitUsed = (commitLimit / 100) * 85 + delta;
        const actual = pressureSignals({
          system: { memory: { total: 1, available: 1, commitLimit, commitUsed } },
        }).includes(commitWarning);
        assert.equal(actual, delta >= 0);
      },
    ),
    propertyOptions,
  );
});

test("property: PSI warning uses an inclusive avg10 threshold", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 20 }), (avg10) => {
      const actual = pressureSignals({
        system: { pressure: { memory: { some: { avg10 } } } },
      }).includes(psiWarning);
      assert.equal(actual, avg10 >= 10);
    }),
    propertyOptions,
  );
});

test("property: disk warning matches the strict integer-ratio contract", () => {
  fc.assert(
    fc.property(ratioInput, ({ total, available }) => {
      const warnings = pressureSignals({
        physicalBudget: { mount: "C:/", total, available },
      });
      assert.equal(
        warnings.some((warning) => warning.startsWith("C:/")),
        available * 20 < total,
      );
    }),
    propertyOptions,
  );
});

test("property: disk threshold is stable below, at, and above 5%", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 100_000 }).map((n) => n * 100),
      fc.integer({ min: -1, max: 1 }),
      (total, delta) => {
        const available = total / 20 + delta;
        const warnings = pressureSignals({
          physicalBudget: { mount: "C:/", total, available },
        });
        assert.equal(warnings.some((warning) => warning.startsWith("C:/")), delta < 0);
      },
    ),
    propertyOptions,
  );
});

test("property: scaling capacity and availability preserves ratio classification", () => {
  fc.assert(
    fc.property(
      ratioInput,
      fc.integer({ min: 1, max: 1_000 }),
      ({ total, available }, scale) => {
        const baseline = pressureSignals({
          system: { memory: { total, available } },
        }).includes(memoryWarning);
        const scaled = pressureSignals({
          system: { memory: { total: total * scale, available: available * scale } },
        }).includes(memoryWarning);
        assert.equal(scaled, baseline);
      },
    ),
    propertyOptions,
  );
});

test("property: explicit physicalBudget replaces rather than merges volume fallbacks", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 100 }), (volumeAvailablePercent) => {
      const warnings = pressureSignals({
        physicalBudget: { mount: "C:/", total: 100, available: 10 },
        system: {
          storage: {
            volumes: [{
              mount: "D:/",
              total: 100,
              available: volumeAvailablePercent,
            }],
          },
        },
      });
      assert.equal(warnings.some((warning) => warning.startsWith("D:/")), false);
      assert.equal(warnings.some((warning) => warning.startsWith("C:/")), false);
    }),
    propertyOptions,
  );
});

test("property: unrelated metadata cannot change pressure classification", () => {
  fc.assert(
    fc.property(
      fc.record({
        total: fc.integer({ min: 1, max: 1_000_000 }),
        available: fc.integer({ min: 0, max: 2_000_000 }),
      }),
      fc.record({
        label: fc.string(),
        flags: fc.array(fc.boolean(), { maxLength: 20 }),
        revision: fc.integer(),
      }),
      (memory, metadata) => {
        const baseline = pressureSignals({ system: { memory } });
        const decorated = pressureSignals({ system: { memory }, metadata });
        assert.deepEqual(decorated, baseline);
      },
    ),
    propertyOptions,
  );
});

test("boundary: absent and null optional objects are safe", () => {
  assert.deepEqual(pressureSignals(undefined), []);
  assert.deepEqual(pressureSignals(null), []);
  assert.deepEqual(
    pressureSignals({ system: { memory: { total: 100, available: null } } }),
    [],
  );
  assert.deepEqual(
    pressureSignals({ system: { pressure: { memory: { some: null } } } }),
    [],
  );
});

test("boundary: non-positive capacities do not create ratio warnings", () => {
  assert.deepEqual(
    pressureSignals({
      system: {
        memory: { total: 0, available: -1, commitLimit: 0, commitUsed: 1 },
      },
    }),
    [],
  );
  assert.deepEqual(
    pressureSignals({
      physicalBudget: { mount: "C:/", total: 0, available: -1 },
    }),
    [],
  );
});

test("boundary: exact thresholds preserve strict and inclusive comparisons", () => {
  const atMemoryBoundary = pressureSignals({
    system: { memory: { total: 100, available: 10 } },
  });
  assert.equal(atMemoryBoundary.includes(memoryWarning), false);

  const atCommitBoundary = pressureSignals({
    system: { memory: { total: 100, available: 100, commitLimit: 100, commitUsed: 85 } },
  });
  assert.equal(atCommitBoundary.includes(commitWarning), true);

  const atPsiBoundary = pressureSignals({
    system: { pressure: { memory: { some: { avg10: 10 } } } },
  });
  assert.equal(atPsiBoundary.includes(psiWarning), true);

  const atDiskBoundary = pressureSignals({
    physicalBudget: { mount: "C:/", total: 100, available: 5 },
  });
  assert.equal(atDiskBoundary.some((warning) => warning.startsWith("C:/")), false);

  const belowDiskBoundary = pressureSignals({
    physicalBudget: { mount: "C:/", total: 100, available: 4 },
  });
  assert.equal(belowDiskBoundary.some((warning) => warning.startsWith("C:/")), true);
});

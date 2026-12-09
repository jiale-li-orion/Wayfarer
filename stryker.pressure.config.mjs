/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
const config = {
  mutate: ["src/shared/pressure.ts"],
  testRunner: "tap",
  tap: {
    testFiles: ["tests/pressure.test.ts", "tests/pressure.property.test.ts"],
    nodeArgs: ["--import", "tsx"],
    forceBail: true,
  },
  checkers: ["typescript"],
  tsconfigFile: "tsconfig.json",
  coverageAnalysis: "off",
  reporters: ["clear-text", "progress", "html", "json"],
  concurrency: 2,
  timeoutMS: 30000,
  // No build-breaking score threshold until this focused suite has a reviewed baseline.
};

export default config;

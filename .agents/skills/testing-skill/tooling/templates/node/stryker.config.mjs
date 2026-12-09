// Requires @stryker-mutator/core and @stryker-mutator/vitest-runner.
// Vitest runner integration is available since Stryker v7.
export default {
  testRunner: 'vitest',
  reporters: ['clear-text', 'html', 'progress'],
  mutate: ['src/**/*.ts', 'src/**/*.tsx', '!src/**/*.test.ts', '!src/**/*.spec.ts'],
  vitest: {
    configFile: 'vitest.config.ts',
    related: true,
  },
  // Do not set a universal mutation threshold before reviewing baseline mutants.
}

export default {
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/tests/setup/mongodbRuntimeAdapters.ts'],
  verbose: true,
  transform: {
    '^.+\\.tsx?$': 'ts-jest'
  },
  transformIgnorePatterns: ['node_modules/(?!(jose)/)'],
  coverageThreshold: {
    global: {
      branches: 80,
      functions: 100,
      lines: 100,
      statements: 100
    }
  }
};

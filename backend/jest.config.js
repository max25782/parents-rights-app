/** @type {import('jest').Config} */
module.exports = {
  rootDir: ".",
  roots: ["<rootDir>/src", "<rootDir>/test"],
  testRegex: ".*\\.(spec|e2e-spec)\\.ts$",
  transform: { "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.json", isolatedModules: true }] }, // типы проверяет npm run typecheck
  testEnvironment: "node",
  maxWorkers: 1, // интеграционные тесты делят одну базу
  testTimeout: 30000,
};

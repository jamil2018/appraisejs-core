# AppraiseJS

[![License](https://img.shields.io/badge/License-Apache--2.0-cyan?logo=apache)](./LICENSE)
[![npm](https://img.shields.io/npm/v/create-appraisejs)](https://www.npmjs.com/package/create-appraisejs)
[![Docs](https://img.shields.io/badge/docs-appraisejs.dev-0f766e)](https://appraisejs.dev/)

Visual test management, orchestration, and execution for modern QA teams.

## Content

- [About AppraiseJS](#about-appraisejs)
- [Documentation](#documentation)
- [How to Use AppraiseJS](#how-to-use-appraisejs)
- [How to Contribute](#how-to-contribute)
- [Discussions](#discussions)
- [License](#license)

## About AppraiseJS

AppraiseJS is a local-first platform for creating, managing, and running automated tests with a visual workflow.

AppraiseJS is a single-user local tool. Supported development, production, and HTTP MCP processes bind only to
`127.0.0.1`; remote or multi-user exposure is unsupported until a separate authentication and authorization design is
approved. See the [operator guide](docs/quality-journey-operator-guide.md) for environment credential references
and supported device-local account storage.

- **Visual-first authoring:** build test scenarios with a graph-first editor, or switch explicitly to a complete linear editor without changing the authored flow.
- **No-code and production-ready:** compose robust test flows through reusable building blocks.
- **Portable artifacts:** generate standards-based assets such as Gherkin and Playwright-friendly outputs.
- **Fast onboarding:** start quickly with sensible defaults and minimal setup overhead.
- **Shared workflow:** QA, manual testers, and developers collaborate in one place.

## Documentation

Start with the [product guides](docs/product/README.md) for this revision. See the
[documentation index](docs/README.md) for operator, contributor and design references. The
[public docs site](https://appraisejs.dev/) may cover a different release.
See the [operator guide](docs/quality-journey-operator-guide.md) for managed Journey limits and recovery.

## How to Use AppraiseJS

### Requirements

- Node.js 20.19+ and npm

### Getting Started

Follow [installation](docs/product/installation.md) and the [quick start](docs/product/quick-start.md).
For a generated project, check the [CLI version and setup](packages/create-appraisejs/README.md).
The [npm default](https://www.npmjs.com/package/create-appraisejs) may differ from this branch.

Reusable browser behavior is discovered, drafted, reviewed, and published as versioned Actions (called Step
Definitions in the code) in the Appraise hub. Authored test records store exact Step Invocations; no local legacy-step installer or registry is
supported.

## How to Contribute

- Read the contribution guide: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Follow the code of conduct: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)
- Review security policy: [SECURITY.md](./SECURITY.md)

## Discussions

- Report bugs and request features in [GitHub Issues](https://github.com/jamil2018/appraise/issues)
- Get support details in [SUPPORT.md](./SUPPORT.md)

## License

AppraiseJS is licensed under Apache-2.0. See [LICENSE](./LICENSE).

# ESLint naming conventions

CI runs `npm run lint-check` on every push to `main`. Run the same command locally before pushing.

## Rules (`.eslintrc.json`)

| Symbol kind | Allowed formats | Notes |
|-------------|-----------------|-------|
| Classes | `PascalCase` | e.g. `KnobComponent` |
| Interfaces | `PascalCase` | e.g. `VsCodeApi` |
| Type aliases | `PascalCase` | e.g. `KnobOptions` |
| Functions, parameters, methods, properties | `camelCase` | Leading `_` allowed for private-by-convention |
| `public static readonly` class fields | `UPPER_CASE` | e.g. `DEFAULT_SIZE` |
| `const` variables (module or block scope) | `camelCase` **or** `UPPER_CASE` | Use `UPPER_CASE` for true constants (`FAB_SIZE_PX`, `KNOB_VOLUME_UNITY`) |
| Object literal methods | `camelCase` **or** `PascalCase` | `PascalCase` only when mirroring an external API (e.g. Essentia.js `Windowing`, `PitchYinFFT` in test mocks) |

The interface format is part of the `naming-convention` entry for classes. Without it, `interface vscode { … }` passed lint while every other declaration kind was checked.

## Execution-context boundary

`src/` holds three execution contexts: the Node extension host (`src/extensionHost/`, `src/comparison/`, `src/audioPreviewEditor.ts`, `src/config.ts`, `src/message.ts`), the browser webview (`src/webview/`) and the runtime-neutral modules in `src/shared/`. The webview is bundled for a browser sandbox and cannot resolve the `vscode` module or Node host code; the host cannot render DOM components.

`no-restricted-imports` enforces that split mechanically:

| Linting module | Must not import | Diagnostic |
|----------------|-----------------|------------|
| Everything under `src/` except `src/webview/`, `src/sdk/` and `src/__mocks__/` | `src/webview/` | Points at the `src/shared/` move or the message boundary |
| `src/webview/` | `vscode`, `src/extensionHost/` | Points at `src/shared/` and the message protocol |

`src/sdk/` is exempt from the host-side rule on purpose: the published SDK packages mount webview live-meter components without the extension host, and `scripts/sdk-check.mjs` + `scripts/sdk-consumers.mjs` verify the packed tarballs stay host-free. `src/__mocks__/` is exempt because Jest substitutes share the webview event names.

When the runtime-neutral module does not exist yet, create it in `src/shared/` and import it from both sides instead of widening the rule. `src/eslintPolicy.test.ts` runs this configuration through ESLint itself and asserts both directions, including one accepted shared import per context.

## Common CI failures

**`Variable name FOO_BAR must match camelCase`**

Rename to camelCase, or keep `UPPER_CASE` if the binding is a `const` literal constant. If CI still fails, the `const` + `UPPER_CASE` exception may be missing from `.eslintrc.json`.

**`Object Literal Method name Windowing must match camelCase`**

Essentia.js exposes PascalCase algorithm names. In mocks/stubs, keep the external name and rely on the `objectLiteralMethod` PascalCase allowance — do not rename to camelCase or runtime calls will break.

**`Interface name vscode must match PascalCase`**

Name the declared shape after its role (`VsCodeApi`, `WebviewPostMessage`) rather than the global object it mirrors. Interface names carry the same contract weight as class names.

**`'../webview/comparison/comparisonDsp' import is restricted from being used by a pattern`**

A Node-side module reached into the browser bundle. Move the runtime-neutral code to `src/shared/` and import it from both contexts, or pass the data across the host/webview message boundary. Do not add an `eslint-disable` comment: the split is what keeps the two bundles loadable.

## Local verification (mirrors GitHub Actions)

```sh
npm run lint-check
npm run check
```

`check` is the same static-plus-test path CI runs: typecheck, lint, format, tooling tests, release-doc validation and the full Jest suite. `npm run ci` adds production packaging, the package audit and `check:sdk`.

Run `npm run format` before pushing if `format-check` fails — CI fixes nothing and fails on any Prettier drift in `src/**/*.{js,ts,css}`. `npm run format` and `format-check` scan the same glob, so a file the writer reformats is always a file the check reads; `scripts/format-scope.test.mjs` asserts that equality and that the scope actually reaches CSS and JS.

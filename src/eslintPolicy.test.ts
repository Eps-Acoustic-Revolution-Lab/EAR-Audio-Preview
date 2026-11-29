import { readFileSync } from "fs";
import { join } from "path";
import { ESLint } from "eslint";

type NamingRule = {
  selector?: string | string[];
  modifiers?: string[];
  format?: string[] | null;
};

const root = join(__dirname, "..");

function loadNamingRules(): NamingRule[] {
  const configPath = join(root, ".eslintrc.json");
  const raw = readFileSync(configPath, "utf8").replace(/\/\/.*$/gm, "");
  const config = JSON.parse(raw) as {
    rules: Record<string, unknown>;
  };
  return config.rules["@typescript-eslint/naming-convention"] as NamingRule[];
}

/** Runs the repository's real ESLint configuration, not a restated copy of it. */
const lint = (() => {
  const eslint = new ESLint({
    cwd: root,
    useEslintrc: false,
    overrideConfigFile: join(root, ".eslintrc.json"),
  });
  return async (filePath: string, code: string) => {
    const [result] = await eslint.lintText(code, { filePath });
    return result.messages.map((message) => ({
      ruleId: message.ruleId,
      message: message.message,
    }));
  };
})();

/** Boundary-only view: unused probe imports are noise for these fixtures. */
async function boundaryErrors(filePath: string, code: string) {
  const messages = await lint(filePath, code);
  return messages.filter(
    (message) => message.ruleId === "no-restricted-imports",
  );
}

describe("eslint naming policy", () => {
  const rules = loadNamingRules();

  it("allows UPPER_CASE for const variables (module constants)", () => {
    const constRule = rules.find(
      (rule) =>
        rule.selector === "variable" && rule.modifiers?.includes("const"),
    );
    expect(constRule?.format).toEqual(
      expect.arrayContaining(["camelCase", "UPPER_CASE"]),
    );
  });

  it("allows PascalCase on object literal methods (external API mocks)", () => {
    const methodRule = rules.find(
      (rule) => rule.selector === "objectLiteralMethod",
    );
    expect(methodRule?.format).toEqual(
      expect.arrayContaining(["camelCase", "PascalCase"]),
    );
  });

  it("rejects a lowercase interface name that the previous config accepted", async () => {
    const messages = await lint(
      "src/webview/probe.ts",
      "export interface vscode {\n postMessage(message): void;\n}\n",
    );
    expect(messages.map((message) => message.ruleId)).toContain(
      "@typescript-eslint/naming-convention",
    );
  });

  it("accepts the PascalCase interface the webview entry point uses", async () => {
    const messages = await lint(
      "src/webview/probe.ts",
      "export interface VsCodeApi {\n postMessage(message): void;\n}\n",
    );
    expect(messages).toEqual([]);
  });
});

describe("execution-context boundary", () => {
  it.each([
    [
      "src/extensionHost/probe.ts",
      'import type { A } from "../webview/types/x";',
    ],
    ["src/comparison/probe.ts", 'import { B } from "../webview/comparison/y";'],
    ["src/config.ts", 'import type { C } from "./webview/types/x";'],
    ["src/shared/probe.ts", 'import { D } from "../webview/utils/z";'],
    ["src/extensionHost/probe.ts", 'export * from "../webview/utils/z";'],
  ])(
    "rejects host-side %s importing %s with an actionable fix",
    async (filePath, code) => {
      const messages = await lint(filePath, code);
      const violation = messages.find(
        (message) => message.ruleId === "no-restricted-imports",
      );
      expect(violation).toBeDefined();
      expect(violation?.message).toContain("src/shared/");
    },
  );

  it.each([
    [
      "src/extensionHost/probe.ts",
      'import type { A } from "../shared/headphoneEq";',
    ],
    ["src/shared/probe.ts", 'import { B } from "./comparisonDsp";'],
    ["src/config.ts", 'import type { C } from "./shared/stftSettings";'],
  ])(
    "allows the shared runtime-neutral module for %s",
    async (filePath, code) => {
      expect(await boundaryErrors(filePath, code)).toEqual([]);
    },
  );

  it("exempts the browser webview, which is the boundary target itself", async () => {
    expect(
      await boundaryErrors(
        "src/webview/services/probe.ts",
        'import { aWeightDb } from "../utils/aWeighting";\n' +
          'import { NativeSpectrum } from "../../shared/comparisonDsp";\n',
      ),
    ).toEqual([]);
  });

  it("rejects webview code importing the Node extension host", async () => {
    const [vscodeImport, hostImport] = await Promise.all([
      lint(
        "src/webview/services/probe.ts",
        'import * as vscode from "vscode";\n',
      ),
      lint(
        "src/webview/services/probe.ts",
        'import { eqPresetHost } from "../../extensionHost/eqPresetHost";\n',
      ),
    ]);
    expect(vscodeImport.map((message) => message.ruleId)).toContain(
      "no-restricted-imports",
    );
    expect(hostImport.map((message) => message.ruleId)).toContain(
      "no-restricted-imports",
    );
  });

  it("applies the webview rule to its own tests, with no test-only waiver", async () => {
    const [vscodeInTest, hostInTest] = await Promise.all([
      boundaryErrors(
        "src/webview/services/probe.test.ts",
        'import * as vscode from "vscode";\n',
      ),
      boundaryErrors(
        "src/webview/comparison/probe.test.ts",
        'import { eqPresetHost } from "../../extensionHost/eqPresetHost";\n',
      ),
    ]);
    expect(vscodeInTest).not.toEqual([]);
    expect(hostInTest).not.toEqual([]);
  });

  it("keeps the host entry points clear of every webview import", () => {
    const hostFiles = [
      "audioPreviewEditor.ts",
      "config.ts",
      "message.ts",
      "comparison/protocol.ts",
      "comparison/comparisonHost.ts",
      "comparison/comparisonEqHost.ts",
      "extensionHost/comparisonAnalysisHost.ts",
      "extensionHost/eqPresetHost.ts",
      "shared/parseEqPreset.ts",
      "shared/headphoneEqValidation.ts",
    ];
    for (const file of hostFiles) {
      const source = readFileSync(join(root, "src", file), "utf8");
      expect(source).not.toMatch(/from "[^"]*\/webview\//);
    }
  });
});

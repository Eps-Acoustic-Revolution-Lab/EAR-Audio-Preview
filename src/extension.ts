import * as vscode from "vscode";
import { AudioPreviewEditorProvider } from "./audioPreviewEditor";
import { ComparisonHost } from "./comparison/comparisonHost";
import { disposeRustEngineClient } from "./extensionHost/rustEngineClient";

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(AudioPreviewEditorProvider.register(context), {
    dispose: () => {
      void disposeRustEngineClient();
    },
  });
  const comparison = new ComparisonHost(context);
  context.subscriptions.push(
    comparison,
    vscode.commands.registerCommand(
      "earAudioPreview.compare",
      (uri?: vscode.Uri, selected?: vscode.Uri[]) =>
        comparison.open(selected?.length ? selected : uri ? [uri] : []),
    ),
  );
}

export function deactivate(): Promise<void> {
  return disposeRustEngineClient();
}

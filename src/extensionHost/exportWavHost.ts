import * as vscode from "vscode";
import type { WriteWavDestination } from "../message";

/**
 * Resolve the export destination and write one WAV file.
 *
 * Destination resolution, URI building and the filesystem write are all
 * fallible, so they are reported together as a single rejection whose message
 * is the authoritative reason shown to the user and returned to the webview.
 */
export async function writeExportWav(
  sourceUri: vscode.Uri,
  destination: WriteWavDestination,
  filename: string,
  content: Uint8Array,
): Promise<string> {
  let wavUri: vscode.Uri;
  if (destination === "source_dir") {
    wavUri = vscode.Uri.joinPath(sourceUri, "..", filename);
  } else {
    const folder = vscode.workspace.getWorkspaceFolder(sourceUri);
    if (!folder) {
      throw new Error("No workspace folder available for export.");
    }
    wavUri = vscode.Uri.joinPath(folder.uri, filename);
  }
  await vscode.workspace.fs.writeFile(wavUri, content);
  return wavUri.fsPath;
}

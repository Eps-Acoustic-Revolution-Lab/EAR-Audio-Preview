/**
 * VS Code puts its main IPC socket inside `--user-data-dir`. macOS rejects that
 * socket once the path is too long, which happens when the profile sits under a
 * deep output directory. Keep the editor runtime in a short temporary directory.
 */
import os from "node:os";
import path from "node:path";

export const EDITOR_SOCKET_PATH_LIMIT = 103;

export function editorRuntimeRoot(platform = process.platform) {
  return platform === "darwin" ? "/tmp" : os.tmpdir();
}

export function editorIsolationPaths(runtime) {
  const profile = path.join(runtime, "user");
  const extensions = path.join(runtime, "extensions");
  const socket = path.join(profile, "1.0-main.sock");
  if (socket.length > EDITOR_SOCKET_PATH_LIMIT) {
    throw new Error(
      `VS Code editor socket path is ${socket.length} characters; keep the runtime under ${editorRuntimeRoot()} so it stays within ${EDITOR_SOCKET_PATH_LIMIT}`,
    );
  }
  return {
    profile,
    extensions,
    socket,
    args: [`--user-data-dir=${profile}`, `--extensions-dir=${extensions}`],
  };
}

/**
 * The monitor harness entry imports real source paths so `tsc` can compile it.
 * Webpack then redirects only those exact requests to another source snapshot
 * or a substituted PlayerService. A prefix alias would also swallow files that
 * happen to share the service name, so every alias ends in `$`.
 */
import path from "node:path";

export const MONITOR_HARNESS_IMPORTS = [
  "../src/webview/services/playerService",
  "../src/webview/services/playerSettingsService",
  "../src/webview/services/analyzeSettingsService",
];

export function monitorHarnessAliases({ serviceRoot, playerSource }) {
  const targets = {
    "../src/webview/services/playerService": playerSource,
    "../src/webview/services/playerSettingsService": path.join(
      serviceRoot,
      "playerSettingsService.ts",
    ),
    "../src/webview/services/analyzeSettingsService": path.join(
      serviceRoot,
      "analyzeSettingsService.ts",
    ),
  };
  return Object.fromEntries(
    MONITOR_HARNESS_IMPORTS.map((request) => [`${request}$`, targets[request]]),
  );
}

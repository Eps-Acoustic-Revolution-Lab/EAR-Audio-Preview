import PlayerService from "../src/webview/services/playerService";
import PlayerSettingsService from "../src/webview/services/playerSettingsService";
import AnalyzeSettingsService from "../src/webview/services/analyzeSettingsService";

Object.assign(window, {
  monitorStartupApi: {
    PlayerService,
    PlayerSettingsService,
    AnalyzeSettingsService,
  },
});

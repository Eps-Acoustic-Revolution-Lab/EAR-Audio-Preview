import { hostAnalysisTasks } from "./extensionHost/analysisTaskQueue";
import * as path from "path";
import * as vscode from "vscode";
import { Disposable, disposeAll } from "./dispose";
import { getNonce } from "./util";
import { AnalyzeDefault, PlayerDefault } from "./config";
import {
  ExtConfigMessageData,
  ExtMessage,
  ExtMessageType,
  WebviewMessage,
  WebviewMessageType,
} from "./message";
import { analyzeSequenceFeaturesInHost } from "./extensionHost/sequenceFeatureHost";
import { analyzeLoudnessInHost } from "./extensionHost/loudnessHost";
import {
  analyzeFileChannelStftInHost,
  analyzeStftInHost,
  buildPrecomputeOptionsFromAnalyzeDefault,
  extractPrecomputedChannelWire,
  isPrecomputableAudioExtension,
  isRustStftAvailable,
  precomputeFileStftInHost,
  type FileStftPrecomputeResult,
} from "./extensionHost/stftHost";
import { writeExportWav } from "./extensionHost/exportWavHost";
import {
  equalizeAutoEqInHost,
  fetchAutoEqEntriesInHost,
  fetchAutoEqTargetsInHost,
} from "./extensionHost/autoEqHost";
import {
  listWorkspaceEqPresetsInHost,
  pickEqPresetFileInHost,
  readWorkspaceEqPresetInHost,
  writeWorkspaceEqPresetInHost,
} from "./extensionHost/eqPresetHost";
import type {
  HeadphoneEqPersistedState,
  HeadphoneEqProfile,
} from "./shared/headphoneEq";

const analyzeUiCacheKey = "earAudioPreview.analyzeUiCache.v1";
const headphoneEqCacheKey = "earAudioPreview.headphoneEq.v1";
const onboardingSeenKey = "earAudioPreview.onboardingSeen.v1";
const workspaceEqFileName = "ear-headphone-eq.json";

interface PrecomputedStftEntry {
  reloadToken: number;
  cancelled: boolean;
  promise: Promise<FileStftPrecomputeResult | null>;
}

function serializeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function appendCacheBustParam(uriString: string, token: number): string {
  return `${uriString}${uriString.includes("?") ? "&" : "?"}v=${token}`;
}

class AudioPreviewDocument extends Disposable implements vscode.CustomDocument {
  static async create(
    uri: vscode.Uri,
    backupId: string | undefined,
  ): Promise<AudioPreviewDocument | PromiseLike<AudioPreviewDocument>> {
    const hasBackup = typeof backupId === "string";
    if (!hasBackup && uri.scheme === "file") {
      return new AudioPreviewDocument(uri, null);
    }
    const dataFile = hasBackup ? vscode.Uri.parse(backupId) : uri;
    const data = await AudioPreviewDocument.readFile(dataFile);
    return new AudioPreviewDocument(uri, data);
  }

  private static async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    if (uri.scheme === "untitled") {
      return new Uint8Array();
    }
    return vscode.workspace.fs.readFile(uri);
  }

  private readonly _uri: vscode.Uri;
  private _documentData: Uint8Array | null;
  private _reloadGeneration = 0;
  private _reloadToken = 0;
  public get documentData(): Uint8Array {
    return this._documentData ?? new Uint8Array();
  }
  public get reloadToken(): number {
    return this._reloadToken;
  }
  private _fsWatcher: vscode.FileSystemWatcher;

  private constructor(uri: vscode.Uri, initialContent: Uint8Array | null) {
    super();
    this._uri = uri;
    this._documentData = initialContent;
    this._fsWatcher = this._register(
      vscode.workspace.createFileSystemWatcher(uri.fsPath, true, false, true),
    );
    this.onDidChange = this._fsWatcher.onDidChange;
  }

  public get uri() {
    return this._uri;
  }

  public onDidChange: vscode.Event<vscode.Uri>;

  public async loadDocumentData(): Promise<Uint8Array> {
    if (this._documentData !== null) {
      return this._documentData;
    }
    const generation = this._reloadGeneration;
    const data = await AudioPreviewDocument.readFile(this.uri);
    if (!this._isDisposed && generation === this._reloadGeneration) {
      this._documentData = data;
    }
    return data;
  }

  public async reload(): Promise<boolean> {
    if (this._isDisposed) {
      return false;
    }
    const generation = ++this._reloadGeneration;
    if (this.uri.scheme === "file" && this._documentData === null) {
      this._reloadToken++;
      return true;
    }
    let data: Uint8Array;
    try {
      data = await AudioPreviewDocument.readFile(this.uri);
    } catch (error) {
      if (this._isDisposed || generation !== this._reloadGeneration) {
        return false;
      }
      throw error;
    }
    if (this._isDisposed || generation !== this._reloadGeneration) {
      return false;
    }
    this._documentData = data;
    this._reloadToken++;
    return true;
  }

  private readonly _onDidDispose = this._register(
    new vscode.EventEmitter<void>(),
  );
  public readonly onDidDispose = this._onDidDispose.event;

  /**
   * Called by VS Code when there are no more references to the document.
   *
   * This happens when all editors for it have been closed.
   */
  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._reloadGeneration++;
    this._onDidDispose.fire();
    super.dispose();
  }
}

export class AudioPreviewEditorProvider
  implements vscode.CustomReadonlyEditorProvider
{
  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    return vscode.window.registerCustomEditorProvider(
      AudioPreviewEditorProvider.viewType,
      new AudioPreviewEditorProvider(context),
      {
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: {
          retainContextWhenHidden: true,
        },
      },
    );
  }

  private static readonly viewType = "earAudioPreview.audioPreview";

  private readonly webviews = new WebviewCollection();

  private readonly analysisTasks = hostAnalysisTasks;
  private readonly precomputedStft = new WeakMap<
    vscode.Webview,
    PrecomputedStftEntry
  >();
  private readonly webviewLifetimes = new WeakMap<
    vscode.Webview,
    { active: boolean }
  >();

  constructor(private readonly _context: vscode.ExtensionContext) {}

  private cancelPrecomputeStft(webview: vscode.Webview): void {
    const existing = this.precomputedStft.get(webview);
    if (existing) {
      existing.cancelled = true;
      this.precomputedStft.delete(webview);
    }
  }

  private startPrecomputeStft(
    webview: vscode.Webview,
    document: AudioPreviewDocument,
    analyzeDefault: AnalyzeDefault,
    fileExt: string,
  ): boolean {
    this.cancelPrecomputeStft(webview);
    if (
      document.uri.scheme !== "file" ||
      !vscode.workspace.isTrusted ||
      analyzeDefault.spectrogramVisible === false ||
      !isPrecomputableAudioExtension(fileExt) ||
      !isRustStftAvailable()
    ) {
      return false;
    }
    const entry: PrecomputedStftEntry = {
      reloadToken: document.reloadToken,
      cancelled: false,
      promise: Promise.resolve(null),
    };
    entry.promise = precomputeFileStftInHost(
      document.uri.fsPath,
      buildPrecomputeOptionsFromAnalyzeDefault(analyzeDefault),
      () => entry.cancelled,
    );
    this.precomputedStft.set(webview, entry);
    return true;
  }

  private buildFullConfigData(
    webview: vscode.Webview,
    document: AudioPreviewDocument,
    headphoneEq: HeadphoneEqPersistedState,
    baseConfig: {
      autoAnalyze: boolean;
      playerDefault: PlayerDefault;
      analyzeDefault: AnalyzeDefault;
      fileExt: string;
      fileName: string;
    },
    precomputedStftAvailable: boolean,
  ): ExtConfigMessageData {
    const hasNodeHost =
      typeof process !== "undefined" &&
      typeof process.versions?.node === "string";
    const assetUri = (...parts: string[]) =>
      webview
        .asWebviewUri(vscode.Uri.joinPath(this._context.extensionUri, ...parts))
        .toString();
    const audioFileUri =
      document.uri.scheme === "file" && vscode.workspace.isTrusted
        ? appendCacheBustParam(
            webview.asWebviewUri(document.uri).toString(),
            document.reloadToken,
          )
        : undefined;
    return {
      ...baseConfig,
      headphoneEq,
      onboardingSeen: this._context.globalState.get(onboardingSeenKey) === true,
      sequenceWorkerUri: assetUri("dist", "sequenceWorker.js"),
      stftWorkerUri: assetUri("dist", "stftWorker.js"),
      stftHostAvailable: hasNodeHost,
      rustEngineAvailable: isRustStftAvailable(),
      essentiaWasmUri: assetUri("dist", "essentia-wasm.web.wasm"),
      loudnessWorkletUri: assetUri("dist", "loudness.worklet.js"),
      omnitoneUri: assetUri("third-party", "omnitone", "omnitone.min.js"),
      audioFileUri,
      precomputedStftAvailable,
    };
  }

  private buildWebviewConfig(document: AudioPreviewDocument): {
    autoAnalyze: boolean;
    playerDefault: PlayerDefault;
    analyzeDefault: AnalyzeDefault;
    fileExt: string;
    fileName: string;
  } {
    const config = vscode.workspace.getConfiguration("EarAudioPreview");
    const fileExt = document.uri.fsPath.split(".").pop()?.toLowerCase() ?? "";
    const workspaceAnalyze =
      (config.get("analyzeDefault") as AnalyzeDefault) ??
      ({} as AnalyzeDefault);
    let analyzeDefault = { ...workspaceAnalyze } as AnalyzeDefault;
    if (config.get("cacheAnalyzeUi") !== false) {
      const cached =
        this._context.globalState.get<Record<string, unknown>>(
          analyzeUiCacheKey,
        );
      if (cached && typeof cached === "object") {
        analyzeDefault = { ...analyzeDefault, ...cached } as AnalyzeDefault;
      }
    }
    if (analyzeDefault.highResolutionSpectrogram === undefined) {
      analyzeDefault.highResolutionSpectrogram =
        config.get<boolean>("highResolutionSpectrogram") === true;
    }
    return {
      autoAnalyze: !!config.get("autoAnalyze"),
      playerDefault: (config.get("playerDefault") ?? {}) as PlayerDefault,
      analyzeDefault,
      fileExt,
      fileName: path.basename(document.uri.fsPath),
    };
  }

  private async loadHeadphoneEqState(
    document: AudioPreviewDocument,
  ): Promise<HeadphoneEqPersistedState> {
    const config = vscode.workspace.getConfiguration("EarAudioPreview");
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (folder) {
      const eqUri = vscode.Uri.joinPath(
        folder.uri,
        ".vscode",
        workspaceEqFileName,
      );
      try {
        const raw = await vscode.workspace.fs.readFile(eqUri);
        const parsed = JSON.parse(
          new TextDecoder().decode(raw),
        ) as HeadphoneEqPersistedState;
        if (parsed && typeof parsed === "object") {
          return parsed;
        }
      } catch {
        /* no workspace file */
      }
    }
    const global =
      this._context.globalState.get<HeadphoneEqPersistedState>(
        headphoneEqCacheKey,
      );
    if (global) {
      return global;
    }
    const bypassByDefault =
      config.get<boolean>("headphoneEq.bypassByDefault") !== false;
    return { bypassed: bypassByDefault, profile: null };
  }

  async openCustomDocument(
    uri: vscode.Uri,
    openContext: { backupId?: string },
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _token: vscode.CancellationToken,
  ): Promise<AudioPreviewDocument> {
    const document: AudioPreviewDocument = await AudioPreviewDocument.create(
      uri,
      openContext.backupId,
    );

    const listeners: vscode.Disposable[] = [];

    listeners.push(
      document.onDidChange(async () => {
        try {
          for (const panel of this.webviews.get(document.uri)) {
            this.analysisTasks.cancel(panel.webview);
            this.cancelPrecomputeStft(panel.webview);
          }
          if (!(await document.reload())) {
            return;
          }
          const baseConfig = this.buildWebviewConfig(document);
          for (const webviewPanel of this.webviews.get(document.uri)) {
            this.startPrecomputeStft(
              webviewPanel.webview,
              document,
              baseConfig.analyzeDefault,
              baseConfig.fileExt,
            );
            this.postMessage(webviewPanel.webview, {
              type: ExtMessageType.RELOAD,
            });
          }
        } catch (error) {
          for (const webviewPanel of this.webviews.get(document.uri)) {
            this.reportWebviewError(webviewPanel.webview, error);
          }
        }
      }),
    );

    document.onDidDispose(() => {
      for (const panel of this.webviews.get(document.uri)) {
        this.analysisTasks.cancel(panel.webview);
        this.cancelPrecomputeStft(panel.webview);
      }
      disposeAll(listeners);
    });

    return document;
  }

  async resolveCustomEditor(
    document: AudioPreviewDocument,
    webviewPanel: vscode.WebviewPanel,
    token: vscode.CancellationToken,
  ): Promise<void> {
    if (token.isCancellationRequested) {
      return;
    }
    // Add the webview to our internal set of active webviews
    this.webviews.add(document.uri, webviewPanel);

    // Setup initial content for the webview
    const webview = webviewPanel.webview;
    const lifetime = { active: true };
    this.webviewLifetimes.set(webview, lifetime);
    const listeners: vscode.Disposable[] = [];
    const dispose = () => {
      lifetime.active = false;
      this.analysisTasks.cancel(webview);
      this.cancelPrecomputeStft(webview);
      disposeAll(listeners);
    };
    listeners.push(webviewPanel.onDidDispose(dispose));
    listeners.push(token.onCancellationRequested(dispose));
    const localResourceRoots: vscode.Uri[] = [this._context.extensionUri];
    if (document.uri.scheme === "file" && vscode.workspace.isTrusted) {
      localResourceRoots.push(
        vscode.Uri.file(path.dirname(document.uri.fsPath)),
      );
    }
    webview.options = {
      enableScripts: true,
      localResourceRoots,
    };
    const baseConfig = this.buildWebviewConfig(document);
    const precomputedStftAvailable = this.startPrecomputeStft(
      webview,
      document,
      baseConfig.analyzeDefault,
      baseConfig.fileExt,
    );
    const headphoneEq = await this.loadHeadphoneEqState(document);
    if (!lifetime.active || token.isCancellationRequested) {
      return;
    }
    const initialConfig = this.buildFullConfigData(
      webview,
      document,
      headphoneEq,
      baseConfig,
      precomputedStftAvailable,
    );
    listeners.push(
      webview.onDidReceiveMessage(async (msg: WebviewMessage) => {
        if (!lifetime.active) {
          return;
        }
        try {
          await this.onReceiveMessage(msg, webview, document);
        } catch (err) {
          this.reportWebviewError(webview, err);
        }
      }),
    );
    webview.html = this.getHtmlForWebview(webview, initialConfig);
  }

  private async onReceiveMessage(
    msg: WebviewMessage,
    webview: vscode.Webview,
    document: AudioPreviewDocument,
  ) {
    switch (msg.type) {
      case WebviewMessageType.CONFIG: {
        const headphoneEq = await this.loadHeadphoneEqState(document);
        if (!this.webviewLifetimes.get(webview)?.active) {
          return;
        }
        const baseConfig = this.buildWebviewConfig(document);
        const existingPrecompute = this.precomputedStft.get(webview);
        const hasActivePrecompute = Boolean(
          existingPrecompute &&
            !existingPrecompute.cancelled &&
            existingPrecompute.reloadToken === document.reloadToken,
        );
        const precomputedStftAvailable = hasActivePrecompute
          ? true
          : this.startPrecomputeStft(
              webview,
              document,
              baseConfig.analyzeDefault,
              baseConfig.fileExt,
            );
        const data = this.buildFullConfigData(
          webview,
          document,
          headphoneEq,
          baseConfig,
          precomputedStftAvailable,
        );
        this.postMessage(webview, {
          type: ExtMessageType.CONFIG,
          data,
        });
        break;
      }

      case WebviewMessageType.SAVE_ONBOARDING_SEEN:
        await this._context.globalState.update(onboardingSeenKey, true);
        break;

      case WebviewMessageType.SAVE_ANALYZE_UI:
        if (WebviewMessageType.isSaveAnalyzeUi(msg)) {
          const cfg = vscode.workspace.getConfiguration("EarAudioPreview");
          if (cfg.get("cacheAnalyzeUi") !== false) {
            await this._context.globalState.update(analyzeUiCacheKey, msg.data);
          }
        }
        break;

      case WebviewMessageType.DATA:
        if (WebviewMessageType.isDATA(msg)) {
          if (!vscode.workspace.isTrusted) {
            throw new Error("Cannot play audio in untrusted workspaces");
          }

          const dd = await document.loadDocumentData();
          const samples = new Uint8Array(
            dd.subarray(msg.data.start, msg.data.end),
          ).buffer;

          this.postMessage(webview, {
            type: ExtMessageType.DATA,
            data: {
              samples: samples,
              start: msg.data.start,
              end: msg.data.end,
              wholeLength: dd.length,
            },
          });
        }
        break;

      case WebviewMessageType.WRITE_WAV:
        if (WebviewMessageType.isWriteWav(msg)) {
          const requestId = msg.data.requestId;
          const reply = (result: { path?: string; error?: string }) =>
            this.postMessage(webview, {
              type: ExtMessageType.WRITE_WAV_RESULT,
              data: {
                requestId,
                payload: result.path ? { path: result.path } : undefined,
                error: result.error,
              },
            });
          // Every fallible step (destination resolution, URI building, write)
          // produces one authoritative outcome for this request id.
          let writtenPath: string;
          try {
            writtenPath = await writeExportWav(
              document.uri,
              msg.data.destination ?? "workspace_root",
              msg.data.filename,
              new Uint8Array(msg.data.samples),
            );
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            if (this.webviewLifetimes.get(webview)?.active) {
              vscode.window.showErrorMessage(`Export failed: ${detail}`);
            }
            reply({ error: detail });
            break;
          }
          if (!this.webviewLifetimes.get(webview)?.active) {
            break;
          }
          vscode.window.showInformationMessage(
            `Success! Wav file written to: ${writtenPath}`,
          );
          reply({ path: writtenPath });
        }
        break;

      case WebviewMessageType.SAVE_EQ_SETTINGS:
        if (WebviewMessageType.isSaveEqSettings(msg)) {
          await this._context.globalState.update(headphoneEqCacheKey, msg.data);
          vscode.window.showInformationMessage(
            "Headphone EQ settings saved globally.",
          );
        }
        break;

      case WebviewMessageType.WRITE_EQ_PROFILE:
        if (WebviewMessageType.isWriteEqProfile(msg)) {
          const dir = vscode.workspace.getWorkspaceFolder(document.uri);
          if (!dir) {
            vscode.window.showErrorMessage(
              "No workspace folder available to save EQ profile.",
            );
            break;
          }
          const vscodeDir = vscode.Uri.joinPath(dir.uri, ".vscode");
          const eqUri = vscode.Uri.joinPath(vscodeDir, workspaceEqFileName);
          try {
            await vscode.workspace.fs.createDirectory(vscodeDir);
          } catch {
            /* may exist */
          }
          const json = JSON.stringify(msg.data, null, 2);
          await vscode.workspace.fs.writeFile(
            eqUri,
            new TextEncoder().encode(json),
          );
          vscode.window.showInformationMessage(
            `Headphone EQ saved to ${eqUri.fsPath}`,
          );
        }
        break;

      case WebviewMessageType.AUTOEQ_REQUEST:
        if (WebviewMessageType.isAutoEqRequest(msg)) {
          const { requestId, endpoint, body } = msg.data;
          try {
            let payload: unknown;
            if (endpoint === "entries") {
              payload = await fetchAutoEqEntriesInHost();
            } else if (endpoint === "targets") {
              payload = await fetchAutoEqTargetsInHost();
            } else if (body) {
              payload = await equalizeAutoEqInHost(body);
            } else {
              throw new Error("AutoEq equalize request missing body");
            }
            this.postMessage(webview, {
              type: ExtMessageType.AUTOEQ_RESULT,
              data: { requestId, endpoint, payload },
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.postMessage(webview, {
              type: ExtMessageType.AUTOEQ_RESULT,
              data: { requestId, endpoint, error: message },
            });
          }
        }
        break;

      case WebviewMessageType.EQ_PRESET_OP:
        if (WebviewMessageType.isEqPresetOp(msg)) {
          const { requestId, op, payload } = msg.data;
          const folder = vscode.workspace.getWorkspaceFolder(document.uri);
          try {
            let result: unknown;
            switch (op) {
              case "import":
                result = await pickEqPresetFileInHost();
                break;
              case "list":
                result = folder
                  ? {
                      presets: await listWorkspaceEqPresetsInHost(folder.uri),
                      hasWorkspace: true,
                    }
                  : { presets: [], hasWorkspace: false };
                break;
              case "read": {
                if (!folder) {
                  throw new Error("No workspace folder");
                }
                const fileName = (payload as { fileName?: string })?.fileName;
                if (!fileName) {
                  throw new Error("Missing preset file name");
                }
                result = await readWorkspaceEqPresetInHost(
                  folder.uri,
                  fileName,
                );
                break;
              }
              case "write_library": {
                if (!folder) {
                  throw new Error(
                    "No workspace folder available to save preset",
                  );
                }
                const profile = (payload as { profile?: HeadphoneEqProfile })
                  ?.profile;
                if (!profile) {
                  throw new Error("Missing preset profile");
                }
                const savedFileName = await writeWorkspaceEqPresetInHost(
                  folder.uri,
                  profile,
                );
                result = { fileName: savedFileName };
                break;
              }
              default:
                throw new Error(`Unknown EQ preset op: ${op}`);
            }
            this.postMessage(webview, {
              type: ExtMessageType.EQ_PRESET_OP_RESULT,
              data: { requestId, payload: result },
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.postMessage(webview, {
              type: ExtMessageType.EQ_PRESET_OP_RESULT,
              data: { requestId, error: message },
            });
          }
        }
        break;

      case WebviewMessageType.ERROR:
        if (WebviewMessageType.isERROR(msg)) {
          vscode.window.showErrorMessage(msg.data.message);
        }
        break;

      case WebviewMessageType.CANCEL_ANALYSIS:
        if (WebviewMessageType.isCancelAnalysis(msg)) {
          this.analysisTasks.cancel(webview, msg.data.requestId);
        }
        break;

      case WebviewMessageType.ANALYZE_SEQUENCE_FEATURES:
        if (WebviewMessageType.isAnalyzeSequenceFeatures(msg)) {
          const { requestId, samples, sampleRate, hopSec, harmonic } = msg.data;
          const buf = samples as ArrayBuffer;
          const mono = new Float32Array(buf, 0, buf.byteLength / 4);
          await this.runProfileTask(
            webview,
            requestId,
            false,
            (shouldCancel) =>
              analyzeSequenceFeaturesInHost(
                mono,
                sampleRate,
                hopSec,
                undefined,
                shouldCancel,
                Boolean(harmonic),
              ),
            (profile, error) => ({
              type: ExtMessageType.SEQUENCE_FEATURES,
              data: { requestId, profile, error },
            }),
          );
        }
        break;

      case WebviewMessageType.ANALYZE_LOUDNESS:
        if (WebviewMessageType.isAnalyzeLoudness(msg)) {
          const { requestId, channels, sampleRate, hopSec } = msg.data;
          const pcm = channels.map((raw) => {
            const ab = raw as ArrayBuffer;
            return new Float32Array(ab, 0, Math.floor(ab.byteLength / 4));
          });
          await this.runProfileTask(
            webview,
            requestId,
            true,
            (shouldCancel) =>
              analyzeLoudnessInHost(pcm, sampleRate, hopSec, shouldCancel),
            (profile, error) => ({
              type: ExtMessageType.LOUDNESS_RESULT,
              data: { requestId, profile, error },
            }),
          );
        }
        break;

      case WebviewMessageType.ANALYZE_STFT:
        if (WebviewMessageType.isAnalyzeStft(msg)) {
          const {
            requestId,
            cacheKey,
            channel,
            samples,
            sampleRate,
            settings,
          } = msg.data;
          const hasPcm = Boolean(samples && samples.byteLength > 0);
          const channelData = hasPcm
            ? new Float32Array(
                samples as ArrayBuffer,
                0,
                (samples as ArrayBuffer).byteLength / 4,
              )
            : null;
          const precomputeEntry = this.precomputedStft.get(webview);
          const canUsePrecompute = Boolean(
            msg.data.usePrecomputed !== false &&
              precomputeEntry &&
              !precomputeEntry.cancelled &&
              precomputeEntry.reloadToken === document.reloadToken,
          );
          const rustActive = isRustStftAvailable();
          const executeStft = async (shouldCancel: () => boolean) => {
            try {
              let wire = null;
              if (canUsePrecompute && precomputeEntry) {
                const precomputed = await precomputeEntry.promise;
                if (shouldCancel()) {
                  return;
                }
                if (
                  !precomputeEntry.cancelled &&
                  precomputeEntry.reloadToken === document.reloadToken
                ) {
                  wire = extractPrecomputedChannelWire(
                    precomputed,
                    channel,
                    sampleRate,
                    settings,
                  );
                }
              }
              if (!wire && !channelData) {
                if (
                  document.uri.scheme === "file" &&
                  vscode.workspace.isTrusted &&
                  rustActive
                ) {
                  wire = await analyzeFileChannelStftInHost(
                    document.uri.fsPath,
                    channel,
                    settings,
                    shouldCancel,
                  );
                }
              }
              if (!wire && channelData) {
                wire = await analyzeStftInHost(
                  channelData,
                  sampleRate,
                  settings,
                  shouldCancel,
                );
              }
              if (shouldCancel()) {
                return;
              }
              this.postMessage(webview, {
                type: ExtMessageType.STFT_RESULT,
                data: {
                  requestId,
                  cacheKey,
                  wire: wire ?? undefined,
                },
              });
            } catch (err) {
              if (shouldCancel()) {
                return;
              }
              const message = err instanceof Error ? err.message : String(err);
              this.postMessage(webview, {
                type: ExtMessageType.STFT_RESULT,
                data: { requestId, cacheKey, error: message },
              });
            }
          };
          if (rustActive || canUsePrecompute) {
            await this.analysisTasks.runConcurrent(
              webview,
              requestId,
              executeStft,
            );
          } else {
            await this.analysisTasks.run(webview, requestId, executeStft);
          }
        }
        break;
    }
  }

  private async runProfileTask<T>(
    webview: vscode.Webview,
    requestId: string,
    concurrent: boolean,
    compute: (shouldCancel: () => boolean) => Promise<T | null>,
    buildMessage: (profile?: T, error?: string) => ExtMessage,
  ): Promise<void> {
    const task = async (shouldCancel: () => boolean) => {
      try {
        const profile = await compute(shouldCancel);
        if (!shouldCancel()) {
          this.postMessage(webview, buildMessage(profile ?? undefined));
        }
      } catch (err) {
        if (!shouldCancel()) {
          this.postMessage(
            webview,
            buildMessage(
              undefined,
              err instanceof Error ? err.message : String(err),
            ),
          );
        }
      }
    };
    if (concurrent) {
      await this.analysisTasks.runConcurrent(webview, requestId, task);
    } else {
      await this.analysisTasks.run(webview, requestId, task);
    }
  }

  private postMessage(webview: vscode.Webview, message: ExtMessage) {
    if (!this.webviewLifetimes.get(webview)?.active) {
      return;
    }
    try {
      void Promise.resolve(webview.postMessage(message)).catch((error) => {
        this.reportWebviewError(webview, error);
      });
    } catch (error) {
      this.reportWebviewError(webview, error);
    }
  }

  private reportWebviewError(webview: vscode.Webview, error: unknown) {
    if (this.webviewLifetimes.get(webview)?.active) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(message);
    }
  }

  private getHtmlForWebview(
    webview: vscode.Webview,
    initialConfig: ExtConfigMessageData,
  ): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(
        this._context.extensionUri,
        "dist",
        "audioPreview.js",
      ),
    );
    const nonce = getNonce();
    const serializedConfig = serializeInlineJson(initialConfig);

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} blob:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'wasm-unsafe-eval' 'nonce-${nonce}' blob: ${webview.cspSource}; worker-src ${webview.cspSource} blob:; connect-src data: ${webview.cspSource} https://*.vscode-cdn.net;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>EAR Audio Preview</title>
</head>
<body>
<div id="root"></div>
<script id="ear-initial-config" type="application/json">${serializedConfig}</script>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

class WebviewCollection {
  private readonly _webviews = new Set<{
    readonly resource: string;
    readonly webviewPanel: vscode.WebviewPanel;
  }>();

  public *get(uri: vscode.Uri): Iterable<vscode.WebviewPanel> {
    const key = uri.toString();
    for (const entry of this._webviews) {
      if (entry.resource === key) {
        yield entry.webviewPanel;
      }
    }
  }

  public add(uri: vscode.Uri, webviewPanel: vscode.WebviewPanel) {
    const entry = { resource: uri.toString(), webviewPanel };
    this._webviews.add(entry);
    webviewPanel.onDidDispose(() => {
      this._webviews.delete(entry);
    });
  }
}

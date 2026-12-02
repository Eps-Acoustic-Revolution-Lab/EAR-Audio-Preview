import "./curveCorrectionOverlayComponent.css";
import Component from "../../component";
import { EventType } from "../../events";
import type { PostMessage } from "../../../message";
import { WebviewMessageType } from "../../../message";
import { parseEqPresetFile } from "../../../shared/parseEqPreset";
import {
  compatibleTargets,
  type AutoEqApiClient,
} from "../../services/autoEqApiClient";
import type EqPresetHostClient from "../../services/eqPresetHostClient";
import type HeadphoneEqSettingsService from "../../services/headphoneEqSettingsService";
import type {
  AutoEqEntries,
  AutoEqEntryVariant,
  AutoEqTarget,
  HeadphoneEqProfile,
} from "../../../shared/headphoneEq";
import ParametricEqEditorComponent from "./parametricEqEditorComponent";
import { isTypingTarget } from "../../utils/keyboardTarget";
import {
  PIXEL_ICON_CHEVRON_DOWN,
  PIXEL_ICON_CLOSE,
  PIXEL_ICON_HEADPHONE,
  PIXEL_ICON_RELOAD,
  PIXEL_ICON_SAVE,
  PIXEL_ICON_UPLOAD,
  pixelIconSvg,
} from "../../utils/pixelIcons";
import {
  cancelPixelMatrixRipple,
  triggerPixelMatrixRipple,
} from "../../utils/pixelMatrixRipple";

type CatalogItem =
  | { kind: "autoeq"; name: string }
  | { kind: "workspace"; fileName: string; displayName: string };

interface WorkspacePresetIndex {
  fileName: string;
  displayName: string;
}

const MAX_CACHE_ENTRIES = 48;
const NAME_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  while (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    map.delete(oldest);
  }
}

export default class CurveCorrectionOverlayComponent extends Component {
  private _overlay: HTMLElement;
  private _dialog: HTMLElement;
  private _isOpen = false;
  private _modKey: string;
  private _settings: HeadphoneEqSettingsService;
  private _sampleRate: number;
  private _postMessage: PostMessage;
  private _eqPresetHost: EqPresetHostClient;
  private _editor: ParametricEqEditorComponent | null = null;

  private _entries: AutoEqEntries = {};
  private _sortedEntryNames: string[] = [];
  private _targets: AutoEqTarget[] = [];
  private _workspacePresets: WorkspacePresetIndex[] = [];
  private _hasWorkspace = false;
  private _filteredItems: CatalogItem[] = [];
  private _catalogListOpen = false;
  private _activeOptionIdx = -1;
  private _selectedKind: "autoeq" | "workspace" | null = null;
  private _selectedName = "";
  private _selectedWorkspaceFile = "";
  private _selectedVariant: AutoEqEntryVariant | null = null;
  private _selectedTarget = "";
  private _loading = false;
  private _applyGeneration = 0;
  private _previewGeneration = 0;
  private _suppressEditorSync = false;
  private _animateNextProfileSync = false;
  private _openRaf = 0;
  private _closeTimer = 0;
  private _blurTimer = 0;
  private _openerEl: HTMLElement | null = null;
  private _autoEqCache = new Map<string, Promise<HeadphoneEqProfile>>();
  private _workspacePreviewCache = new Map<
    string,
    Promise<HeadphoneEqProfile>
  >();

  constructor(
    mountSelector: string,
    settings: HeadphoneEqSettingsService,
    sampleRate: number,
    postMessage: PostMessage,
    eqPresetHost: EqPresetHostClient,
    private readonly _autoEq: AutoEqApiClient,
  ) {
    super();
    this._settings = settings;
    this._sampleRate = sampleRate;
    this._postMessage = postMessage;
    this._eqPresetHost = eqPresetHost;
    this._modKey = navigator.platform.toLowerCase().includes("mac")
      ? "meta"
      : "ctrl";

    const root = document.querySelector(mountSelector);
    if (!root) {
      throw new Error(`Mount not found: ${mountSelector}`);
    }

    root.innerHTML = `
      <div class="curveCorrectionOverlay curveCorrectionOverlay--animating" hidden role="dialog" aria-modal="true" aria-label="Curve correction">
        <div class="curveCorrectionOverlay__backdrop js-cc-backdrop"></div>
        <div class="curveCorrectionOverlay__dialog">
          <div class="curveCorrectionOverlay__hudTop">
            <div class="curveCorrectionOverlay__presetDock">
              <div class="curveCorrectionOverlay__presetPill">
                <span class="curveCorrectionOverlay__pillIcon">${pixelIconSvg(PIXEL_ICON_HEADPHONE, "curveCorrectionOverlay__svgIcon", 15)}</span>
                <input id="ccSearchInput" type="search" class="curveCorrectionOverlay__search js-cc-search" placeholder="Select headphone preset…" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="ccPresetList" aria-label="Headphone preset search" />
                <button type="button" class="curveCorrectionOverlay__drawerBtn js-cc-drawerToggle" aria-label="Toggle preset library" aria-expanded="false" aria-controls="ccPresetList" title="Browse presets">
                  ${pixelIconSvg(PIXEL_ICON_CHEVRON_DOWN, "curveCorrectionOverlay__svgIcon", 14)}
                </button>
              </div>

              <div class="curveCorrectionOverlay__presetDrawer">
                <ul id="ccPresetList" class="curveCorrectionOverlay__list js-cc-list curveCorrectionOverlay__list--collapsed" role="listbox"></ul>

                <div class="curveCorrectionOverlay__autoEqCard js-cc-autoeq-options" hidden>
                  <div class="curveCorrectionOverlay__autoEqFields">
                    <div class="curveCorrectionOverlay__field">
                      <span class="curveCorrectionOverlay__fieldLabel">Measurement</span>
                      <select class="js-cc-variant curveCorrectionOverlay__select" aria-label="Measurement"></select>
                    </div>
                    <div class="curveCorrectionOverlay__field">
                      <span class="curveCorrectionOverlay__fieldLabel">Target curve</span>
                      <select class="js-cc-target curveCorrectionOverlay__select" aria-label="Target curve"></select>
                    </div>
                  </div>
                  <div class="curveCorrectionOverlay__autoEqFoot">
                    <span class="curveCorrectionOverlay__previewTag">LIVE PREVIEW</span>
                    <button type="button" class="panelAction panelAction--primary curveCorrectionOverlay__apply js-cc-apply">Apply preset</button>
                  </div>
                </div>
              </div>
            </div>

            <div class="curveCorrectionOverlay__toolDock">
              <button type="button" class="curveCorrectionOverlay__hudBtn js-cc-import" title="Import EQ preset file">
                ${pixelIconSvg(PIXEL_ICON_UPLOAD, "curveCorrectionOverlay__svgIcon", 13)}
                <span>Import</span>
              </button>
              <button type="button" class="curveCorrectionOverlay__hudBtn js-cc-reset" title="Reset edits to loaded preset">
                ${pixelIconSvg(PIXEL_ICON_RELOAD, "curveCorrectionOverlay__svgIcon", 13)}
                <span>Reset</span>
              </button>
              <button type="button" class="curveCorrectionOverlay__hudBtn curveCorrectionOverlay__hudBtn--primary js-cc-save-ws" disabled title="Save profile to workspace">
                ${pixelIconSvg(PIXEL_ICON_SAVE, "curveCorrectionOverlay__svgIcon", 13)}
                <span>Save</span>
              </button>
              <button type="button" class="curveCorrectionOverlay__hudBtn curveCorrectionOverlay__hudBtn--icon js-cc-close" aria-label="Close" title="Close (Esc)">
                ${pixelIconSvg(PIXEL_ICON_CLOSE, "curveCorrectionOverlay__svgIcon", 14)}
              </button>
            </div>
          </div>

          <canvas class="curveCorrectionOverlay__canvas js-cc-canvas" width="840" height="500" aria-label="Parametric EQ editor"></canvas>

          <div class="curveCorrectionOverlay__hudBottom">
            <p class="curveCorrectionOverlay__status js-cc-status" role="status"></p>
            <span class="curveCorrectionOverlay__telemetry"><span class="curveCorrectionOverlay__bandSummary js-cc-band-summary"></span><span class="js-cc-telemetry">Drag handles · Wheel adjusts Q</span></span>
          </div>
        </div>
      </div>`;

    this._overlay = root.querySelector(
      ".curveCorrectionOverlay",
    ) as HTMLElement;
    this._dialog = root.querySelector(
      ".curveCorrectionOverlay__dialog",
    ) as HTMLElement;

    this._editor = new ParametricEqEditorComponent(
      ".js-cc-canvas",
      sampleRate,
      (filters) => {
        // Editor already owns its drawn filters during interactive drag/wheel;
        // suppress redundant setFilters() redraws triggered by HE_UPDATE_PROFILE.
        this._suppressEditorSync = true;
        try {
          this._settings.updateFilters(filters);
        } finally {
          this._suppressEditorSync = false;
        }
        this._updateWorkspaceSaveButton();
        this._updateTelemetry();
      },
    );
    this._disposables.push(this._editor);
    this._disposables.push({
      dispose: () => {
        this._clearAsyncHandles();
        cancelPixelMatrixRipple(this._dialog);
        this._autoEqCache.clear();
        this._workspacePreviewCache.clear();
      },
    });

    this._wireUi();
    this._wireKeyboard();
    this._addEventlistener(settings, EventType.HE_OPEN_OVERLAY, () =>
      this.open(),
    );
    this._addEventlistener(settings, EventType.HE_UPDATE_PROFILE, () => {
      if (this._suppressEditorSync) {
        return;
      }
      const animate = this._animateNextProfileSync;
      this._animateNextProfileSync = false;
      this._syncEditorFromProfile(animate);
    });

    void this._ensureCatalog();
    void this._refreshWorkspacePresets();
  }

  private _clearAsyncHandles(): void {
    if (this._openRaf !== 0) {
      cancelAnimationFrame(this._openRaf);
      this._openRaf = 0;
    }
    if (this._closeTimer !== 0) {
      window.clearTimeout(this._closeTimer);
      this._closeTimer = 0;
    }
    if (this._blurTimer !== 0) {
      window.clearTimeout(this._blurTimer);
      this._blurTimer = 0;
    }
  }

  public open(): void {
    if (this._isDisposed || this._isOpen) {
      return;
    }
    this._clearAsyncHandles();
    this._openerEl =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this._isOpen = true;
    this._overlay.removeAttribute("hidden");
    this._openRaf = requestAnimationFrame(() => {
      this._openRaf = requestAnimationFrame(() => {
        this._openRaf = 0;
        if (this._isDisposed || !this._isOpen) {
          return;
        }
        this._overlay.classList.add("curveCorrectionOverlay--open");
        this._editor?.resize();
      });
    });
    void this._ensureCatalog();
    void this._refreshWorkspacePresets();
    this._syncEditorFromProfile(false);
    this._syncSelectionFromProfile();
  }

  public close(): void {
    if (!this._isOpen) {
      return;
    }
    this._clearAsyncHandles();
    this._applyGeneration++;
    this._loading = false;
    this._isOpen = false;
    this._catalogListOpen = false;
    this._activeOptionIdx = -1;
    const list = this._overlay.querySelector(".js-cc-list") as HTMLUListElement;
    if (list) {
      this._updateListCollapsed(list);
    }
    this._clearPreviewCurve();
    this._overlay.classList.remove("curveCorrectionOverlay--open");
    this._closeTimer = window.setTimeout(() => {
      this._closeTimer = 0;
      if (!this._isDisposed && !this._isOpen) {
        this._overlay.setAttribute("hidden", "");
      }
    }, 220);
    if (this._openerEl && this._openerEl.isConnected) {
      this._openerEl.focus();
    }
    this._openerEl = null;
  }

  public toggle(): void {
    if (this._isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  private _focusableInDialog(): HTMLElement[] {
    const nodes = Array.from(
      this._dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    return nodes.filter((el) => !el.closest("[hidden]"));
  }

  private _wireKeyboard(): void {
    this._addEventlistener(document, EventType.KEY_DOWN, (e: KeyboardEvent) => {
      if (e.isComposing) {
        return;
      }

      if (this._isOpen && e.key === "Escape") {
        e.preventDefault();
        const search = this._overlay.querySelector(
          ".js-cc-search",
        ) as HTMLInputElement;
        const list = this._overlay.querySelector(
          ".js-cc-list",
        ) as HTMLUListElement;
        if (this._catalogListOpen && search && list) {
          this._collapseList(search, list);
          return;
        }
        this.close();
        return;
      }

      if (this._isOpen && e.key === "Tab") {
        const focusables = this._focusableInDialog();
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
            return;
          }
          if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
            return;
          }
        }
      }

      if (isTypingTarget(e.target)) {
        return;
      }
      if (
        e.key.toLowerCase() === "e" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        this.toggle();
        return;
      }
      const mod = this._modKey === "meta" ? e.metaKey : e.ctrlKey;
      if (e.key.toLowerCase() === "e" && e.shiftKey && mod) {
        e.preventDefault();
        this.toggle();
      }
    });
  }

  private _wireUi(): void {
    const backdrop = this._overlay.querySelector(".js-cc-backdrop");
    const closeBtn = this._overlay.querySelector(".js-cc-close");
    const canvas = this._overlay.querySelector(".js-cc-canvas");
    const search = this._overlay.querySelector(
      ".js-cc-search",
    ) as HTMLInputElement;
    const drawerToggle = this._overlay.querySelector(
      ".js-cc-drawerToggle",
    ) as HTMLButtonElement | null;
    const list = this._overlay.querySelector(".js-cc-list") as HTMLUListElement;
    const variantSel = this._overlay.querySelector(
      ".js-cc-variant",
    ) as HTMLSelectElement;
    const targetSel = this._overlay.querySelector(
      ".js-cc-target",
    ) as HTMLSelectElement;
    const applyBtn = this._overlay.querySelector(".js-cc-apply");
    const importBtn = this._overlay.querySelector(".js-cc-import");
    const resetBtn = this._overlay.querySelector(".js-cc-reset");
    const saveWs = this._overlay.querySelector(
      ".js-cc-save-ws",
    ) as HTMLButtonElement;

    this._addEventlistener(backdrop, EventType.CLICK, () => this.close());
    this._addEventlistener(closeBtn, EventType.CLICK, () => this.close());

    this._addEventlistener(canvas, EventType.MOUSE_DOWN, () => {
      if (this._catalogListOpen) {
        this._collapseList(search, list);
      }
    });

    this._addEventlistener(search, EventType.FOCUS, () => {
      this._openCatalogList(list, search);
    });

    this._addEventlistener(search, EventType.INPUT, () => {
      this._openCatalogList(list, search);
    });

    this._addEventlistener(search, EventType.KEY_DOWN, (e: KeyboardEvent) => {
      if (!this._catalogListOpen) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          this._openCatalogList(list, search);
        }
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        this._moveActiveOption(list, 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        this._moveActiveOption(list, -1);
      } else if (e.key === "Enter" && this._activeOptionIdx >= 0) {
        const item = this._filteredItems[this._activeOptionIdx];
        if (!item) {
          return;
        }
        e.preventDefault();
        if (item.kind === "autoeq") {
          void this._selectAutoEqName(item.name, search, list);
        } else {
          void this._selectWorkspacePreset(
            item.fileName,
            item.displayName,
            search,
            list,
          );
        }
      }
    });

    if (drawerToggle) {
      this._addEventlistener(drawerToggle, EventType.CLICK, () => {
        if (this._blurTimer !== 0) {
          window.clearTimeout(this._blurTimer);
          this._blurTimer = 0;
        }
        if (this._catalogListOpen) {
          this._collapseList(search, list);
        } else {
          this._openCatalogList(list, search);
          search.focus();
        }
      });
    }

    this._addEventlistener(search, EventType.BLUR, () => {
      if (this._blurTimer !== 0) {
        window.clearTimeout(this._blurTimer);
      }
      this._blurTimer = window.setTimeout(() => {
        this._blurTimer = 0;
        if (
          this._isDisposed ||
          document.activeElement === search ||
          list.contains(document.activeElement)
        ) {
          return;
        }
        this._collapseList(search, list);
      }, 150);
    });

    this._addEventlistener(list, EventType.MOUSE_DOWN, (e: MouseEvent) => {
      e.preventDefault();
    });

    // FabFilter-style live curve preview on hover over workspace presets
    this._addEventlistener(list, "mouseover", (e: MouseEvent) => {
      const li = (e.target as HTMLElement).closest(
        "[data-kind]",
      ) as HTMLElement | null;
      if (!li || li.dataset.kind !== "workspace" || !li.dataset.fileName) {
        return;
      }
      void this._previewWorkspacePreset(li.dataset.fileName);
    });

    this._addEventlistener(list, EventType.MOUSE_LEAVE, () => {
      this._restoreOrClearPreview();
    });

    this._addEventlistener(list, EventType.CLICK, (e: MouseEvent) => {
      const li = (e.target as HTMLElement).closest(
        "[data-kind]",
      ) as HTMLElement | null;
      if (!li) {
        return;
      }
      const kind = li.dataset.kind;
      if (kind === "autoeq" && li.dataset.name) {
        void this._selectAutoEqName(li.dataset.name, search, list);
      } else if (
        kind === "workspace" &&
        li.dataset.fileName &&
        li.dataset.displayName
      ) {
        void this._selectWorkspacePreset(
          li.dataset.fileName,
          li.dataset.displayName,
          search,
          list,
        );
      }
    });

    this._addEventlistener(variantSel, EventType.CHANGE, () => {
      const idx = variantSel.selectedIndex;
      const variants = this._entries[this._selectedName];
      this._selectedVariant = variants?.[idx] ?? null;
      this._populateTargets(targetSel);
      void this._previewSelectedAutoEq();
    });

    this._addEventlistener(targetSel, EventType.CHANGE, () => {
      this._selectedTarget = targetSel.value;
      void this._previewSelectedAutoEq();
    });

    this._addEventlistener(applyBtn, EventType.CLICK, () => {
      void this._applyPreset();
    });
    this._addEventlistener(importBtn, EventType.CLICK, () => {
      void this._importPreset(search, list);
    });
    this._addEventlistener(resetBtn, EventType.CLICK, () => {
      this._applyGeneration++;
      this._loading = false;
      this._clearPreviewCurve();
      this._animateNextProfileSync = true;
      try {
        this._settings.resetToBaseSnapshot();
      } finally {
        this._animateNextProfileSync = false;
      }
      this._triggerEqRipple("inward", 0.5, 0.5);
    });
    this._addEventlistener(saveWs, EventType.CLICK, () => {
      void this._saveToWorkspace();
    });
  }

  private _moveActiveOption(list: HTMLUListElement, delta: number): void {
    const count = this._filteredItems.length;
    if (count === 0) {
      this._activeOptionIdx = -1;
      return;
    }
    this._activeOptionIdx =
      this._activeOptionIdx < 0
        ? delta > 0
          ? 0
          : count - 1
        : (this._activeOptionIdx + delta + count) % count;
    const rows = list.querySelectorAll<HTMLLIElement>(
      ".curveCorrectionOverlay__listItem",
    );
    rows.forEach((row, idx) => {
      const isAct = idx === this._activeOptionIdx;
      row.classList.toggle("curveCorrectionOverlay__listItem--active", isAct);
      row.setAttribute("aria-selected", isAct ? "true" : "false");
      if (isAct && typeof row.scrollIntoView === "function") {
        row.scrollIntoView({ block: "nearest" });
      }
    });
    const item = this._filteredItems[this._activeOptionIdx];
    if (item?.kind === "workspace") {
      void this._previewWorkspacePreset(item.fileName);
    }
  }

  private _restoreOrClearPreview(): void {
    const panel = this._overlay.querySelector(
      ".js-cc-autoeq-options",
    ) as HTMLElement | null;
    if (panel && !panel.hidden && this._selectedKind === "autoeq") {
      void this._previewSelectedAutoEq();
    } else {
      this._clearPreviewCurve();
    }
  }

  private _triggerEqRipple(
    direction: "outward" | "inward",
    originX = 0.25,
    originY = 0.2,
  ): void {
    triggerPixelMatrixRipple(this._dialog, {
      direction,
      originX,
      originY,
      durationMs: 380,
    });
  }

  private _clearPreviewCurve(): void {
    this._previewGeneration++;
    this._editor?.setPreviewFilters?.(null);
  }

  private _autoEqCacheKey(
    name: string,
    variant: AutoEqEntryVariant,
    targetLabel: string,
  ): string {
    return `${name}|${variant.source}|${variant.rig}|${variant.form}|${targetLabel}|${this._sampleRate}`;
  }

  private _getOrFetchAutoEqProfile(
    name: string,
    variant: AutoEqEntryVariant,
    targetLabel: string,
  ): Promise<HeadphoneEqProfile> {
    const key = this._autoEqCacheKey(name, variant, targetLabel);
    const existing = this._autoEqCache.get(key);
    if (existing) {
      return existing;
    }
    const req = this._autoEq
      .equalizeParametric({
        name,
        variant,
        targetLabel,
        fs: this._sampleRate,
      })
      .catch((err) => {
        this._autoEqCache.delete(key);
        throw err;
      });
    setBoundedMap(this._autoEqCache, key, req);
    return req;
  }

  private async _previewSelectedAutoEq(): Promise<void> {
    if (
      !this._selectedName ||
      !this._selectedVariant ||
      !this._selectedTarget
    ) {
      return;
    }
    const gen = ++this._previewGeneration;
    try {
      const profile = await this._getOrFetchAutoEqProfile(
        this._selectedName,
        this._selectedVariant,
        this._selectedTarget,
      );
      if (this._isDisposed || gen !== this._previewGeneration) {
        return;
      }
      this._editor?.setPreviewFilters?.(profile.filters);
    } catch {
      // Errors are surfaced explicitly when user clicks Apply
    }
  }

  private async _previewWorkspacePreset(fileName: string): Promise<void> {
    const gen = ++this._previewGeneration;
    try {
      let req = this._workspacePreviewCache.get(fileName);
      if (!req) {
        req = this._eqPresetHost
          .readWorkspacePreset(fileName)
          .then((p) => p as HeadphoneEqProfile)
          .catch((err) => {
            this._workspacePreviewCache.delete(fileName);
            throw err;
          });
        setBoundedMap(this._workspacePreviewCache, fileName, req);
      }
      const profile = await req;
      if (this._isDisposed || gen !== this._previewGeneration) {
        return;
      }
      this._editor?.setPreviewFilters?.(profile.filters);
    } catch {
      // Ignore silent hover-preview failures
    }
  }

  private _openCatalogList(
    list: HTMLUListElement,
    search: HTMLInputElement,
  ): void {
    if (this._blurTimer !== 0) {
      window.clearTimeout(this._blurTimer);
      this._blurTimer = 0;
    }
    this._catalogListOpen = true;
    this._activeOptionIdx = -1;
    this._updateListCollapsed(list);
    this._filterItems(search.value);
    this._renderList(list);
  }

  private _updateListCollapsed(list: HTMLUListElement): void {
    list.classList.toggle(
      "curveCorrectionOverlay__list--collapsed",
      !this._catalogListOpen,
    );
    const expanded = this._catalogListOpen ? "true" : "false";
    const toggle = this._overlay.querySelector(".js-cc-drawerToggle");
    toggle?.classList.toggle(
      "curveCorrectionOverlay__drawerBtn--open",
      this._catalogListOpen,
    );
    toggle?.setAttribute("aria-expanded", expanded);
    this._overlay
      .querySelector(".js-cc-search")
      ?.setAttribute("aria-expanded", expanded);
  }

  private _updateAutoEqPanelVisibility(): void {
    const panel = this._overlay.querySelector(
      ".js-cc-autoeq-options",
    ) as HTMLElement;
    panel.hidden = this._selectedKind !== "autoeq";
  }

  private _updateWorkspaceSaveButton(): void {
    const btn = this._overlay.querySelector(
      ".js-cc-save-ws",
    ) as HTMLButtonElement;
    btn.disabled = !this._hasWorkspace || !this._settings.profile;
  }

  private _updateTelemetry(): void {
    const el = this._overlay.querySelector(".js-cc-telemetry");
    const summary = this._overlay.querySelector(".js-cc-band-summary");
    if (!el || !summary) {
      return;
    }
    const p = this._settings.profile;
    const hint = p
      ? "Drag handles · Wheel Q"
      : "Drag handles · Wheel adjusts Q";
    if (el.textContent !== hint) {
      el.textContent = hint;
    }
    let bandSummary = "";
    if (p) {
      const activeBands = p.filters.filter((f) => f.enabled).length;
      const preamp =
        p.preampDb > 0 ? `+${p.preampDb.toFixed(1)}` : p.preampDb.toFixed(1);
      bandSummary = `${activeBands} BANDS · PREAMP ${preamp} dB · `;
    }
    if (summary.textContent !== bandSummary) {
      summary.textContent = bandSummary;
    }
  }

  private _setStatus(msg: string, isError = false): void {
    if (this._isDisposed) {
      return;
    }
    const el = this._overlay.querySelector(".js-cc-status") as HTMLElement;
    el.textContent = msg;
    el.classList.toggle("curveCorrectionOverlay__status--error", isError);
    if (isError) {
      el.tabIndex = 0;
      el.scrollTop = 0;
    } else {
      el.removeAttribute("tabindex");
    }
  }

  private async _ensureCatalog(): Promise<void> {
    if (Object.keys(this._entries).length && this._targets.length) {
      return;
    }
    try {
      const [entries, targets] = await Promise.all([
        this._autoEq.fetchEntries(),
        this._autoEq.fetchTargets(),
      ]);
      if (this._isDisposed) {
        return;
      }
      this._entries = entries;
      this._sortedEntryNames = Object.keys(entries).sort((a, b) =>
        NAME_COLLATOR.compare(a, b),
      );
      this._targets = targets;
      const search = this._overlay.querySelector(
        ".js-cc-search",
      ) as HTMLInputElement;
      const list = this._overlay.querySelector(
        ".js-cc-list",
      ) as HTMLUListElement;
      this._filterItems(search.value);
      this._renderList(list);
    } catch (err) {
      this._setStatus(
        err instanceof Error ? err.message : "Failed to load AutoEq catalog",
        true,
      );
    }
  }

  private async _refreshWorkspacePresets(): Promise<void> {
    try {
      this._workspacePreviewCache.clear();
      const result = await this._eqPresetHost.listWorkspacePresets();
      if (this._isDisposed) {
        return;
      }
      this._workspacePresets = result.presets;
      this._hasWorkspace = result.hasWorkspace;
      this._updateWorkspaceSaveButton();
      const search = this._overlay.querySelector(
        ".js-cc-search",
      ) as HTMLInputElement;
      const list = this._overlay.querySelector(
        ".js-cc-list",
      ) as HTMLUListElement;
      this._filterItems(search.value);
      this._renderList(list);
    } catch (err) {
      this._setStatus(
        err instanceof Error ? err.message : "Failed to scan workspace presets",
        true,
      );
    }
  }

  private _filterItems(query: string): void {
    const q = query.trim().toLowerCase();
    const items: CatalogItem[] = [];

    if (this._catalogListOpen) {
      for (const wp of this._workspacePresets) {
        if (!q || wp.displayName.toLowerCase().includes(q)) {
          items.push({
            kind: "workspace",
            fileName: wp.fileName,
            displayName: wp.displayName,
          });
        }
      }
    }

    const names = this._sortedEntryNames;
    let autoeqNames: string[] = [];
    if (q) {
      for (let i = 0; i < names.length && autoeqNames.length < 80; i++) {
        if (names[i].toLowerCase().includes(q)) {
          autoeqNames.push(names[i]);
        }
      }
    } else {
      autoeqNames = names.slice(0, 40);
    }

    if (
      this._selectedKind === "autoeq" &&
      this._selectedName &&
      !autoeqNames.includes(this._selectedName) &&
      (!q || this._selectedName.toLowerCase().includes(q))
    ) {
      autoeqNames = [
        this._selectedName,
        ...autoeqNames.filter((n) => n !== this._selectedName),
      ];
    }

    for (const name of autoeqNames) {
      items.push({ kind: "autoeq", name });
    }

    items.sort((a, b) => {
      const la = a.kind === "workspace" ? a.displayName : a.name;
      const lb = b.kind === "workspace" ? b.displayName : b.name;
      return NAME_COLLATOR.compare(la, lb);
    });

    this._filteredItems = items.slice(0, 100);
  }

  private _renderList(list: HTMLUListElement): void {
    list.innerHTML = "";
    for (const item of this._filteredItems) {
      const li = document.createElement("li");
      li.className = "curveCorrectionOverlay__listItem";
      li.setAttribute("role", "option");
      li.dataset.kind = item.kind;
      let isSelected = false;

      if (item.kind === "workspace") {
        li.dataset.fileName = item.fileName;
        li.dataset.displayName = item.displayName;
        const label = document.createElement("span");
        label.textContent = item.displayName;
        const badge = document.createElement("span");
        badge.className = "curveCorrectionOverlay__badge";
        badge.textContent = "Custom";
        li.appendChild(label);
        li.appendChild(badge);
        isSelected =
          this._selectedKind === "workspace" &&
          item.fileName === this._selectedWorkspaceFile;
      } else {
        li.dataset.name = item.name;
        li.textContent = item.name;
        isSelected =
          this._selectedKind === "autoeq" && item.name === this._selectedName;
      }

      if (isSelected) {
        li.classList.add("curveCorrectionOverlay__listItem--active");
      }
      li.setAttribute("aria-selected", isSelected ? "true" : "false");
      list.appendChild(li);
    }
  }

  private _collapseList(
    _search: HTMLInputElement,
    list: HTMLUListElement,
  ): void {
    this._catalogListOpen = false;
    this._activeOptionIdx = -1;
    this._updateListCollapsed(list);
    this._restoreOrClearPreview();
  }

  private async _selectAutoEqName(
    name: string,
    search: HTMLInputElement,
    list: HTMLUListElement,
  ): Promise<void> {
    this._applyGeneration++;
    this._loading = false;
    this._selectedKind = "autoeq";
    this._selectedName = name;
    this._selectedWorkspaceFile = "";
    search.value = name;
    this._catalogListOpen = false;
    this._activeOptionIdx = -1;
    this._updateListCollapsed(list);
    this._updateAutoEqPanelVisibility();
    this._populateVariants();
    void this._previewSelectedAutoEq();
  }

  private async _selectWorkspacePreset(
    fileName: string,
    displayName: string,
    search: HTMLInputElement,
    list: HTMLUListElement,
  ): Promise<void> {
    const gen = ++this._applyGeneration;
    this._loading = true;
    this._setStatus(`Loading ${displayName}…`);
    try {
      const profile = (await this._eqPresetHost.readWorkspacePreset(
        fileName,
      )) as HeadphoneEqProfile;
      if (this._isDisposed || gen !== this._applyGeneration) {
        return;
      }
      this._clearPreviewCurve();
      this._animateNextProfileSync = true;
      try {
        this._settings.setProfile(profile, { keepBypass: true });
      } finally {
        this._animateNextProfileSync = false;
      }
      this._postMessage({
        type: WebviewMessageType.WRITE_EQ_PROFILE,
        data: this._settings.toPersisted(),
      });
      this._selectedKind = "workspace";
      this._selectedWorkspaceFile = fileName;
      this._selectedName = displayName;
      search.value = displayName;
      this._catalogListOpen = false;
      this._activeOptionIdx = -1;
      this._updateListCollapsed(list);
      this._updateAutoEqPanelVisibility();
      this._triggerEqRipple("outward", 0.22, 0.18);
      this._setStatus(`Loaded ${displayName}`);
    } catch (err) {
      if (!this._isDisposed && gen === this._applyGeneration) {
        this._setStatus(
          err instanceof Error ? err.message : "Failed to load preset",
          true,
        );
      }
    } finally {
      if (gen === this._applyGeneration) {
        this._loading = false;
      }
    }
  }

  private async _importPreset(
    search: HTMLInputElement,
    list: HTMLUListElement,
  ): Promise<void> {
    const gen = ++this._applyGeneration;
    try {
      const file = await this._eqPresetHost.importFile();
      if (this._isDisposed || gen !== this._applyGeneration || !file) {
        return;
      }
      const profile = parseEqPresetFile(file.content, file.fileName);
      this._clearPreviewCurve();
      this._animateNextProfileSync = true;
      try {
        this._settings.setProfile(profile, { keepBypass: true });
      } finally {
        this._animateNextProfileSync = false;
      }
      this._selectedKind = null;
      this._selectedName = profile.displayName;
      this._selectedWorkspaceFile = "";
      search.value = profile.displayName;
      this._catalogListOpen = false;
      this._activeOptionIdx = -1;
      this._updateListCollapsed(list);
      this._updateAutoEqPanelVisibility();
      this._triggerEqRipple("outward", 0.78, 0.12);
      this._setStatus(`Imported ${profile.displayName}`);
    } catch (err) {
      if (!this._isDisposed && gen === this._applyGeneration) {
        this._setStatus(
          err instanceof Error ? err.message : "Import failed",
          true,
        );
      }
    }
  }

  private async _saveToWorkspace(): Promise<void> {
    if (!this._settings.profile) {
      this._setStatus("No EQ profile to save", true);
      return;
    }
    if (!this._hasWorkspace) {
      this._setStatus("Open a workspace folder to save", true);
      return;
    }
    this._workspacePreviewCache.clear();
    this._postMessage({
      type: WebviewMessageType.WRITE_EQ_PROFILE,
      data: this._settings.toPersisted(),
    });
    this._triggerEqRipple("inward", 0.88, 0.1);
    this._setStatus("Saved to workspace (.vscode/ear-headphone-eq.json)");
  }

  private _populateVariants(): void {
    const variantSel = this._overlay.querySelector(
      ".js-cc-variant",
    ) as HTMLSelectElement;
    const targetSel = this._overlay.querySelector(
      ".js-cc-target",
    ) as HTMLSelectElement;
    variantSel.innerHTML = "";
    const variants = this._entries[this._selectedName] ?? [];
    for (const v of variants) {
      const opt = document.createElement("option");
      opt.value = `${v.source}|${v.rig}|${v.form}`;
      opt.textContent = `${v.source} · ${v.rig} · ${v.form}`;
      variantSel.appendChild(opt);
    }
    this._selectedVariant = variants[0] ?? null;
    this._populateTargets(targetSel);
  }

  private _populateTargets(targetSel: HTMLSelectElement): void {
    targetSel.innerHTML = "";
    if (!this._selectedVariant) {
      return;
    }
    const compat = compatibleTargets(this._targets, this._selectedVariant);
    const list = compat.length ? compat : this._targets;
    for (const t of list) {
      const opt = document.createElement("option");
      opt.value = t.label;
      opt.textContent = t.label;
      targetSel.appendChild(opt);
    }
    this._selectedTarget = list[0]?.label ?? "";
    if (list[0]) {
      targetSel.value = list[0].label;
    }
  }

  private async _applyPreset(): Promise<void> {
    if (this._loading || !this._selectedName || !this._selectedVariant) {
      this._setStatus("Select a headphone model first", true);
      return;
    }
    if (!this._selectedTarget) {
      this._setStatus("Select a target curve", true);
      return;
    }
    const gen = ++this._applyGeneration;
    this._loading = true;
    this._setStatus("Fetching EQ from autoeq.app…");
    try {
      const profile = await this._getOrFetchAutoEqProfile(
        this._selectedName,
        this._selectedVariant,
        this._selectedTarget,
      );
      if (this._isDisposed || gen !== this._applyGeneration) {
        return;
      }
      this._clearPreviewCurve();
      this._animateNextProfileSync = true;
      try {
        this._settings.setProfile(profile);
      } finally {
        this._animateNextProfileSync = false;
      }
      this._triggerEqRipple("outward", 0.24, 0.22);
      const autoEqPanel = this._overlay.querySelector(
        ".js-cc-autoeq-options",
      ) as HTMLElement | null;
      if (autoEqPanel) {
        autoEqPanel.hidden = true;
      }
      this._setStatus(`Applied ${profile.displayName}`);
    } catch (err) {
      if (!this._isDisposed && gen === this._applyGeneration) {
        this._setStatus(
          err instanceof Error ? err.message : "Equalize failed",
          true,
        );
      }
    } finally {
      if (gen === this._applyGeneration) {
        this._loading = false;
      }
    }
  }

  private _syncEditorFromProfile(animate = false): void {
    const p = this._settings.profile;
    if (p && this._editor) {
      if (animate && typeof this._editor.transitionToFilters === "function") {
        this._editor.transitionToFilters(p.filters);
      } else {
        this._editor.setFilters(p.filters);
      }
    }
    this._updateWorkspaceSaveButton();
    this._updateTelemetry();
  }

  private _syncSelectionFromProfile(): void {
    const p = this._settings.profile;
    if (!p) {
      this._selectedKind = null;
      this._updateAutoEqPanelVisibility();
      return;
    }
    const search = this._overlay.querySelector(
      ".js-cc-search",
    ) as HTMLInputElement;
    const list = this._overlay.querySelector(".js-cc-list") as HTMLUListElement;

    if (p.meta.origin === "imported") {
      this._selectedKind = null;
      this._selectedName = p.displayName;
      this._selectedWorkspaceFile = "";
      search.value = p.displayName;
      this._updateAutoEqPanelVisibility();
      this._filterItems(search.value);
      this._renderList(list);
      return;
    }

    if (p.meta.source === "imported" || p.meta.form === "custom") {
      this._selectedKind = null;
      this._selectedName = p.displayName;
      search.value = p.displayName;
      this._updateAutoEqPanelVisibility();
      this._filterItems(search.value);
      this._renderList(list);
      return;
    }

    this._selectedKind = "autoeq";
    this._selectedName = p.meta.name;
    this._selectedVariant = {
      source: p.meta.source,
      rig: p.meta.rig,
      form: p.meta.form,
    };
    this._selectedTarget = p.meta.targetLabel;
    search.value = p.meta.name;
    this._filterItems(p.meta.name);
    this._renderList(list);
    const panel = this._overlay.querySelector(
      ".js-cc-autoeq-options",
    ) as HTMLElement | null;
    if (panel) {
      panel.hidden = true;
    }
    this._populateVariants();
    const targetSel = this._overlay.querySelector(
      ".js-cc-target",
    ) as HTMLSelectElement;
    if (this._selectedTarget) {
      targetSel.value = this._selectedTarget;
    }
  }
}

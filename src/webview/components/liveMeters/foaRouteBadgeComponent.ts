import { EventType } from "../../events";
import { describeFoaRoute, type FoaRouteBadgeModel } from "./foaRouteBadge";

/**
 * Host surface the badge needs.
 *
 * `foaRoute`, `effectiveFoaProgram` and `retryFoaBinaural` are optional on
 * purpose: the comparison view and the standalone SDK expose a plain playback
 * source with no FOA monitor, so no badge is rendered there.
 */
export interface FoaRouteBadgeHost extends EventTarget {
  readonly foaRoute?: import("../../types/foaMonitor").FoaPlaybackRoute | null;
  /** Program actually audible; keeps `loading`/`unavailable` honest. */
  readonly effectiveFoaProgram?: import("../../utils/foaLiveProgram").FoaEffectiveProgram;
  retryFoaBinaural?(): void;
}

export interface FoaRouteBadgeOptions {
  /**
   * Extra class on the mounted element, so each host can place the badge in its
   * own layout without the component owning any layout rules.
   */
  className?: string;
  /**
   * Single-line form (`label` only, full explanation in the tooltip).
   *
   * The level meter lives in a ~112 px column, where the detail line would be
   * unreadable; the Live Spec panes and the transport popover have room for it.
   */
  compact?: boolean;
}

/**
 * One live route badge, mounted into a host element.
 *
 * It reads the effective route from `PLAYER_FOA_ROUTE_CHANGED` and re-renders in
 * place; it never creates audio nodes and never touches the engine. Hosts that
 * do not expose `foaRoute` get an inert, hidden element, so callers can mount it
 * unconditionally.
 */
export class FoaRouteBadgeComponent {
  private readonly _el: HTMLButtonElement;
  private readonly _labelEl: HTMLElement;
  private readonly _detailEl: HTMLElement;
  private readonly _host: FoaRouteBadgeHost;
  private readonly _onRoute = (): void => this._render();
  private _model: FoaRouteBadgeModel | null = null;
  private _disposed = false;

  constructor(
    container: HTMLElement,
    host: FoaRouteBadgeHost,
    private readonly _options: FoaRouteBadgeOptions = {},
  ) {
    this._host = host;
    this._el = document.createElement("button") as HTMLButtonElement;
    this._el.type = "button";
    this._el.className = "foaRouteBadge hidden";
    if (_options.compact) {
      this._el.classList.add("foaRouteBadge--compact");
    }
    if (_options.className) {
      this._el.classList.add(
        ..._options.className.split(/\s+/).filter(Boolean),
      );
    }
    this._el.innerHTML =
      '<span class="foaRouteBadge__label"></span><span class="foaRouteBadge__detail"></span>';
    this._labelEl = this._el.querySelector(".foaRouteBadge__label");
    this._detailEl = this._el.querySelector(".foaRouteBadge__detail");
    this._el.addEventListener("click", () => this._onClick());
    container.appendChild(this._el);

    if (this._supportsRoute()) {
      host.addEventListener(EventType.PLAYER_FOA_ROUTE_CHANGED, this._onRoute);
    }
    this._render();
  }

  /** Current model, for hosts and tests that need the resolved text. */
  public get model(): FoaRouteBadgeModel | null {
    return this._model;
  }

  private _supportsRoute(): boolean {
    return typeof this._host.foaRoute !== "undefined";
  }

  private _onClick(): void {
    if (this._model?.retryable) {
      this._host.retryFoaBinaural?.();
    }
  }

  private _render(): void {
    if (this._disposed) {
      return;
    }
    const route = this._supportsRoute() ? this._host.foaRoute ?? null : null;
    const model = describeFoaRoute(route, this._host.effectiveFoaProgram);
    this._model = model;
    this._el.classList.toggle("hidden", !model.visible);
    this._el.dataset.tone = model.tone;
    this._el.disabled = !model.retryable;
    this._el.classList.toggle("foaRouteBadge--retryable", model.retryable);
    this._labelEl.textContent = model.label;
    this._detailEl.textContent = model.detail;
    this._detailEl.classList.toggle("hidden", model.detail.length === 0);
    this._el.title = model.title;
    this._el.setAttribute("aria-label", `${model.label}. ${model.title}`);
  }

  public dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    if (this._supportsRoute()) {
      this._host.removeEventListener(
        EventType.PLAYER_FOA_ROUTE_CHANGED,
        this._onRoute,
      );
    }
    this._el.remove();
  }
}

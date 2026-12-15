import {
  PIXEL_ICON_PAUSE,
  PIXEL_ICON_PLAY,
  pixelIconSvg,
} from "../utils/pixelIcons";

export class ComparisonTransportHud {
  private readonly _play: HTMLButtonElement;
  private readonly _seek: HTMLInputElement;
  private readonly _time: HTMLElement;
  private readonly _timeInput: HTMLInputElement;
  private readonly _meterLeft: HTMLElement;
  private readonly _meterRight: HTMLElement;
  private readonly _meter: HTMLElement;

  private _lastPlaying: boolean | null = null;
  private _lastDuration = Number.NaN;
  private _lastTime = Number.NaN;
  private _lastSeekPct = "";
  private _lastTimeInputVal = "";
  private _lastProgress = Number.NaN;
  private _lastScaleL = "";
  private _lastScaleR = "";
  private _lastOverL: boolean | null = null;
  private _lastOverR: boolean | null = null;
  private _lastOverAll: boolean | null = null;
  private _lastMeterText = "";

  constructor(private readonly _root: HTMLElement) {
    this._play = _root.querySelector<HTMLButtonElement>("[data-play]");
    this._seek = _root.querySelector<HTMLInputElement>("[data-seek]");
    this._time = _root.querySelector<HTMLElement>("[data-time]");
    this._timeInput =
      _root.querySelector<HTMLInputElement>("[data-time-input]");
    this._meterLeft = _root.querySelector<HTMLElement>("[data-meter-left]");
    this._meterRight = _root.querySelector<HTMLElement>("[data-meter-right]");
    this._meter = _root.querySelector<HTMLElement>("[data-meter]");
  }

  public sync(
    playing: boolean,
    time: number,
    duration: number,
    viewStart: number,
    viewEnd: number,
    peakL: number,
    peakR: number,
  ): void {
    if (this._lastPlaying !== playing) {
      this._lastPlaying = playing;
      this._play.dataset.playing = String(playing);
      this._play.innerHTML = `${pixelIconSvg(
        playing ? PIXEL_ICON_PAUSE : PIXEL_ICON_PLAY,
        "comparisonTransport__playIcon",
        12,
      )}<span>${playing ? "Pause" : "Play"}</span>`;
      this._play.setAttribute(
        "aria-label",
        playing ? "Pause comparison" : "Play comparison",
      );
    }

    const durationChanged = this._lastDuration !== duration;
    if (durationChanged) {
      this._lastDuration = duration;
      const durStr = String(duration);
      this._seek.max = durStr;
      this._timeInput.max = durStr;
      this._time.textContent = `/ ${duration.toFixed(2)} s`;
    }

    const timeChanged = this._lastTime !== time;
    if (timeChanged) {
      this._lastTime = time;
      this._seek.value = String(time);
      if (document.activeElement !== this._timeInput) {
        const formatted = time.toFixed(2);
        if (this._lastTimeInputVal !== formatted) {
          this._lastTimeInputVal = formatted;
          this._timeInput.value = formatted;
        }
      }
    }

    if (timeChanged || durationChanged) {
      const seekPct =
        duration > 0
          ? `${Math.max(0, Math.min(100, (time / duration) * 100)).toFixed(2)}%`
          : "0.00%";
      if (this._lastSeekPct !== seekPct) {
        this._lastSeekPct = seekPct;
        this._seek.style.setProperty("--ear-slider-pct", seekPct);
      }
    }

    const progress =
      ((time - viewStart) / Math.max(0.001, viewEnd - viewStart)) * 100;
    if (this._lastProgress !== progress) {
      this._lastProgress = progress;
      const leftStr = `${progress}%`;
      const isHidden = progress < 0 || progress > 100;
      const lines = this._root.querySelectorAll<HTMLElement>(
        ".comparisonPlayhead",
      );
      for (let i = 0; i < lines.length; i++) {
        lines[i].style.left = leftStr;
        lines[i].hidden = isHidden;
      }
    }

    this._syncBar(this._meterLeft, peakL, true);
    this._syncBar(this._meterRight, peakR, false);

    const peak = Math.max(peakL, peakR);
    const overAll = peak > 1;
    const meterText =
      peak > 1e-6
        ? `${(20 * Math.log10(peak)).toFixed(1)} dBFS${overAll ? " · OVER" : ""}`
        : "−∞ dBFS";
    if (this._lastMeterText !== meterText) {
      this._lastMeterText = meterText;
      this._meter.textContent = meterText;
    }
    if (this._lastOverAll !== overAll) {
      this._lastOverAll = overAll;
      this._meter.dataset.overload = String(overAll);
    }
  }

  public resetPlayheadCache(): void {
    this._lastProgress = Number.NaN;
  }

  private _syncBar(el: HTMLElement, value: number, isLeft: boolean): void {
    const norm = Math.max(
      0,
      Math.min(1, (20 * Math.log10(Math.max(1e-6, value)) + 60) / 60),
    );
    const scaleStr = `scaleX(${norm.toFixed(3)})`;
    const over = value > 1;
    if (isLeft) {
      if (this._lastScaleL !== scaleStr) {
        this._lastScaleL = scaleStr;
        el.style.transform = scaleStr;
      }
      if (this._lastOverL !== over) {
        this._lastOverL = over;
        el.dataset.overload = String(over);
      }
    } else {
      if (this._lastScaleR !== scaleStr) {
        this._lastScaleR = scaleStr;
        el.style.transform = scaleStr;
      }
      if (this._lastOverR !== over) {
        this._lastOverR = over;
        el.dataset.overload = String(over);
      }
    }
  }
}

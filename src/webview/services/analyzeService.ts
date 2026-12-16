import Ooura from "ooura";
import { EventType } from "../events";
import {
  AnalyzeSettingsProps,
  FftBackend,
  FrequencyScale,
  WindowType,
} from "./analyzeSettingsService";
import Service from "../service";
import {
  canvasYTopToLogPiecewiseYNorm,
  hybridHzFromNorm,
  piecewiseLogAxisBoundaries,
  piecewiseYNormToHz,
} from "../../shared/spectrogramFrequencyLayout";
import EssentiaHostClient, {
  type StftSettingsWire,
} from "./essentiaHostClient";
import {
  essentiaWindowNames,
  flatSpectrogramToRows,
  sliceFlatStftFrequencyBand,
  type FlatSpectrogram,
} from "../../shared/stftEssentiaCompute";

/** Magma-like perceptual colormap stops (design-demo/gallery.html data
    encoding — kept in sync with the WebGL shader's dataColor()). */
const spectrogramDataColorStops: ReadonlyArray<
  readonly [number, number, number, number]
> = [
  [0.0, 4, 3, 12],
  [0.25, 59, 15, 79],
  [0.5, 131, 38, 129],
  [0.7, 209, 78, 114],
  [0.88, 249, 142, 9],
  [1.0, 252, 255, 164],
];

/** Canvas2D mirror of the shader colormap: t ∈ [0,1] → css rgb(). */
function spectrogramDataColorCss(t: number): string {
  for (let i = 1; i < spectrogramDataColorStops.length; i++) {
    if (t <= spectrogramDataColorStops[i][0]) {
      const [t0, r0, g0, b0] = spectrogramDataColorStops[i - 1];
      const [t1, r1, g1, b1] = spectrogramDataColorStops[i];
      const f = (t - t0) / (t1 - t0);
      return `rgb(${Math.round(r0 + (r1 - r0) * f)},${Math.round(
        g0 + (g1 - g0) * f,
      )},${Math.round(b0 + (b1 - b0) * f)})`;
    }
  }
  return "rgb(252,255,164)";
}

export default class AnalyzeService extends Service {
  private static _nextSourceId = 0;
  private readonly _sourceId = ++AnalyzeService._nextSourceId;
  private _melFilterCache: { key: string; bank: number[][] } | null = null;
  private _audioBuffer: AudioBuffer;
  private _essentiaHostClient: EssentiaHostClient | null = null;
  private _isDerivedSource = false;

  constructor(audioBuffer: AudioBuffer) {
    super();
    this._audioBuffer = audioBuffer;
  }

  public attachEssentiaHostClient(
    client: EssentiaHostClient,
    isDerived = false,
  ): void {
    this._essentiaHostClient = client;
    this._isDerivedSource = isDerived;
  }

  public shareHostClientWith(other: AnalyzeService): void {
    if (this._essentiaHostClient) {
      other.attachEssentiaHostClient(this._essentiaHostClient, true);
    }
  }

  public dispose(): void {
    this._melFilterCache = null;
    this._essentiaHostClient = null;
    super.dispose();
  }

  /** @deprecated Essentia runs in Extension Host; no webview init required. */
  public async initEssentia(): Promise<void> {
    return;
  }

  public get essentiaReady(): boolean {
    return this._essentiaHostClient !== null;
  }

  public get rustEngineAvailable(): boolean {
    return this._essentiaHostClient?.rustEngineAvailable === true;
  }

  public shouldUseHostStft(settings: AnalyzeSettingsProps): boolean {
    const client = this._essentiaHostClient;
    if (!client || !client.canCompute) {
      return false;
    }
    return client.preferHost || settings.fftBackend === FftBackend.Essentia;
  }

  public get audioBuffer(): AudioBuffer {
    return this._audioBuffer;
  }

  private _stftWireFromSettings(
    settings: AnalyzeSettingsProps,
  ): StftSettingsWire {
    return {
      windowSize: settings.windowSize,
      windowType: essentiaWindowNames[settings.windowType] ?? "hann",
      hopSize: settings.hopSize,
      minTime: settings.minTime,
      maxTime: settings.maxTime,
      minFrequency: settings.minFrequency,
      maxFrequency: settings.maxFrequency,
    };
  }

  public async ensureHostStftReady(
    ch: number,
    settings: AnalyzeSettingsProps,
  ): Promise<void> {
    if (!this.shouldUseHostStft(settings) || !this._essentiaHostClient) {
      return;
    }
    const wire = this._stftWireFromSettings(settings);
    if (
      this._essentiaHostClient.getCachedFlat(
        ch,
        this._audioBuffer.sampleRate,
        this._audioBuffer.length,
        wire,
        this._sourceId,
      )
    ) {
      return;
    }
    const data = this._audioBuffer.getChannelData(ch);
    await this._essentiaHostClient.requestStftFlat(
      ch,
      data,
      this._audioBuffer.sampleRate,
      wire,
      this._sourceId,
      undefined,
      { isDerived: this._isDerivedSource },
    );
  }

  private _getHostFullSpectrogramFlat(
    ch: number,
    settings: AnalyzeSettingsProps,
  ): FlatSpectrogram | null {
    if (!this._essentiaHostClient) {
      return null;
    }
    const wire = this._stftWireFromSettings(settings);
    return (
      this._essentiaHostClient.getCachedFlat(
        ch,
        this._audioBuffer.sampleRate,
        this._audioBuffer.length,
        wire,
        this._sourceId,
      ) ?? null
    );
  }

  public getLUFS(): number {
    return 0;
  }

  // round input value to the nearest nice number, which has the most significant digit of 1, 2, 5
  // return the number of decimal digits as well, for display purpose
  public static roundToNearestNiceNumber(input: number): [number, number] {
    const niceNumbers = [1.0, 2.0, 5.0, 10.0];

    if (input <= 0) {
      return [0, 0];
    } // this function only works for positive number

    // input = mantissa * 10^exponent
    const exponent = Math.floor(Math.log10(input));
    const mantissa = input / Math.pow(10, exponent);

    // find which number in niceNumbers is nearest
    const dist: number[] = niceNumbers.map((value) =>
      Math.abs(Math.log10(mantissa) - Math.log10(value)),
    );
    const niceNumber = niceNumbers[dist.indexOf(Math.min(...dist))];

    const rounded = niceNumber * Math.pow(10, exponent);
    let digit = niceNumber === 10.0 ? -exponent - 1 : -exponent;
    digit = digit <= 0 ? 0 : digit; // avoid -0

    return [rounded, digit];
  }

  private buildWindow(size: number, type: WindowType): Float32Array {
    const window = new Float32Array(size);
    switch (type) {
      case WindowType.Hann:
        for (let i = 0; i < size; i++) {
          window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
        }
        break;
      case WindowType.Hamming:
        for (let i = 0; i < size; i++) {
          window[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / size);
        }
        break;
      case WindowType.BlackmanHarris:
        for (let i = 0; i < size; i++) {
          window[i] =
            0.35875 -
            0.48829 * Math.cos((2 * Math.PI * i) / size) +
            0.14128 * Math.cos((4 * Math.PI * i) / size) -
            0.01168 * Math.cos((6 * Math.PI * i) / size);
        }
        break;
      case WindowType.Triangular:
        for (let i = 0; i < size; i++) {
          window[i] = 1 - Math.abs((2 * i) / size - 1);
        }
        break;
    }
    return window;
  }

  public getSpectrogramColor(amp: number, low: number, high: number): string {
    if (amp === null || !Number.isFinite(amp)) {
      return "rgb(4,3,12)";
    }
    const range = high - low;
    if (range === 0) {
      return "rgb(4,3,12)";
    }
    // Magma-like perceptual ramp — mirrors the WebGL shader's dataColor()
    // (design-demo/gallery.html data encoding): quiet → dark, loud → bright.
    const t = Math.max(0, Math.min(1, (amp - low) / range));
    return spectrogramDataColorCss(t);
  }

  public analyze() {
    this.dispatchEvent(new CustomEvent(EventType.ANALYZE));
  }

  public getSpectrogramFlat(
    ch: number,
    settings: AnalyzeSettingsProps,
  ): FlatSpectrogram {
    if (this.shouldUseHostStft(settings)) {
      const full = this._getHostFullSpectrogramFlat(ch, settings);
      if (!full || full.frameCount === 0 || full.binCount === 0) {
        return { frameCount: 0, binCount: 0, data: new Float32Array(0) };
      }
      return sliceFlatStftFrequencyBand(
        full,
        this._audioBuffer.sampleRate,
        settings.windowSize,
        settings.minFrequency,
        settings.maxFrequency,
      );
    }
    return this._getSpectrogramOouraFlat(ch, settings);
  }

  public getSpectrogram(ch: number, settings: AnalyzeSettingsProps) {
    if (this.shouldUseHostStft(settings)) {
      const flat = this.getSpectrogramFlat(ch, settings);
      if (flat.frameCount === 0 || flat.binCount === 0) {
        return [];
      }
      return flatSpectrogramToRows(flat);
    }
    return this._getSpectrogramOoura(ch, settings);
  }

  private _getSpectrogramOouraFlat(
    ch: number,
    settings: AnalyzeSettingsProps,
  ): FlatSpectrogram {
    const data = this._audioBuffer.getChannelData(ch);
    const sampleRate = this._audioBuffer.sampleRate;
    const windowSize = settings.windowSize;
    const window = this.buildWindow(windowSize, settings.windowType);

    const startIndex = Math.floor(settings.minTime * sampleRate);
    const endIndex = Math.floor(settings.maxTime * sampleRate);

    const df = sampleRate / settings.windowSize;
    const minFreqIndex = Math.floor(settings.minFrequency / df);
    const maxFreqIndex = Math.min(
      Math.floor(settings.maxFrequency / df),
      Math.floor(windowSize / 2),
    );
    const binCount = Math.max(0, maxFreqIndex - minFreqIndex);
    const frameCount =
      endIndex > startIndex
        ? Math.ceil((endIndex - startIndex) / settings.hopSize)
        : 0;

    if (frameCount === 0 || binCount === 0) {
      return { frameCount: 0, binCount: 0, data: new Float32Array(0) };
    }

    const ooura = new Ooura(windowSize, { type: "real", radix: 4 });
    const d = ooura.scalarArrayFactory();
    const re = ooura.vectorArrayFactory();
    const im = ooura.vectorArrayFactory();

    const powerFlat = new Float32Array(frameCount * binCount);
    let maxValue = Number.EPSILON;
    let frameIdx = 0;

    for (let i = startIndex; i < endIndex; i += settings.hopSize) {
      const s = i - windowSize / 2;
      const jStart = Math.max(0, -s);
      const jEnd = Math.min(windowSize, data.length - s);
      if (jStart > 0) {
        d.fill(0, 0, Math.min(jStart, windowSize));
      }
      if (jEnd < windowSize) {
        d.fill(0, Math.max(jEnd, 0), windowSize);
      }
      for (let j = jStart; j < jEnd; j++) {
        d[j] = data[s + j] * window[j];
      }

      ooura.fft(d.buffer, re.buffer, im.buffer);

      const rowOff = frameIdx * binCount;
      for (let j = 0; j < binCount; j++) {
        const k = minFreqIndex + j;
        const v = re[k] * re[k] + im[k] * im[k];
        powerFlat[rowOff + j] = v;
        if (maxValue < v) {
          maxValue = v;
        }
      }
      frameIdx++;
    }

    for (let i = 0; i < powerFlat.length; i++) {
      powerFlat[i] = 10 * Math.log10(powerFlat[i] / maxValue);
    }

    return {
      frameCount,
      binCount,
      data: powerFlat,
      fullBinCount: binCount,
      minBin: 0,
      maxBin: binCount,
    };
  }

  private _getSpectrogramOoura(
    ch: number,
    settings: AnalyzeSettingsProps,
  ): number[][] {
    const data = this._audioBuffer.getChannelData(ch);
    const sampleRate = this._audioBuffer.sampleRate;

    const windowSize = settings.windowSize;
    const window = this.buildWindow(windowSize, settings.windowType);

    const startIndex = Math.floor(settings.minTime * sampleRate);
    const endIndex = Math.floor(settings.maxTime * sampleRate);

    const df = sampleRate / settings.windowSize;
    const minFreqIndex = Math.floor(settings.minFrequency / df);
    const maxFreqIndex = Math.min(
      Math.floor(settings.maxFrequency / df),
      Math.floor(windowSize / 2),
    );
    const binCount = Math.max(0, maxFreqIndex - minFreqIndex);

    const ooura = new Ooura(windowSize, { type: "real", radix: 4 });
    // Hoisted FFT work arrays — one-shot analysis walks thousands of frames,
    // so per-frame factory allocations dominated the pass (see bench
    // render.oouraSpectrogram.*).
    const d = ooura.scalarArrayFactory();
    const re = ooura.vectorArrayFactory();
    const im = ooura.vectorArrayFactory();

    let maxValue = Number.EPSILON;

    const spectrogram: number[][] = [];
    for (let i = startIndex; i < endIndex; i += settings.hopSize) {
      // i is center of the window; fill the edge zero-pad without
      // per-sample branches.
      const s = i - windowSize / 2;
      const jStart = Math.max(0, -s);
      const jEnd = Math.min(windowSize, data.length - s);
      if (jStart > 0) {
        d.fill(0, 0, Math.min(jStart, windowSize));
      }
      if (jEnd < windowSize) {
        d.fill(0, Math.max(jEnd, 0), windowSize);
      }
      for (let j = jStart; j < jEnd; j++) {
        d[j] = data[s + j] * window[j];
      }

      ooura.fft(d.buffer, re.buffer, im.buffer);

      const ps = new Array<number>(binCount);
      for (let j = 0; j < binCount; j++) {
        const k = minFreqIndex + j;
        const v = re[k] * re[k] + im[k] * im[k];
        ps[j] = v;
        if (maxValue < v) {
          maxValue = v;
        }
      }

      spectrogram.push(ps);
    }

    for (let i = 0; i < spectrogram.length; i++) {
      for (let j = 0; j < spectrogram[i].length; j++) {
        spectrogram[i][j] = 10 * Math.log10(spectrogram[i][j] / maxValue);
      }
    }

    return spectrogram;
  }

  public getMelSpectrogramFlat(
    ch: number,
    settings: AnalyzeSettingsProps,
  ): FlatSpectrogram {
    if (this.shouldUseHostStft(settings)) {
      return this._getMelSpectrogramFromHostFlat(ch, settings);
    }
    const rows = this._getMelSpectrogramOoura(ch, settings);
    const frameCount = rows.length;
    const binCount = frameCount > 0 ? rows[0].length : 0;
    const flat = new Float32Array(frameCount * binCount);
    for (let f = 0; f < frameCount; f++) {
      const row = rows[f];
      const off = f * binCount;
      for (let b = 0; b < binCount; b++) {
        flat[off + b] = row[b];
      }
    }
    return {
      frameCount,
      binCount,
      data: flat,
      fullBinCount: binCount,
      minBin: 0,
      maxBin: binCount,
    };
  }

  public getMelSpectrogram(ch: number, settings: AnalyzeSettingsProps) {
    if (this.shouldUseHostStft(settings)) {
      const flat = this._getMelSpectrogramFromHostFlat(ch, settings);
      if (flat.frameCount === 0 || flat.binCount === 0) {
        return [];
      }
      return flatSpectrogramToRows(flat);
    }
    return this._getMelSpectrogramOoura(ch, settings);
  }

  private _getMelSpectrogramFromHostFlat(
    ch: number,
    settings: AnalyzeSettingsProps,
  ): FlatSpectrogram {
    const full = this._getHostFullSpectrogramFlat(ch, settings);
    if (!full || full.frameCount === 0 || full.binCount === 0) {
      return { frameCount: 0, binCount: 0, data: new Float32Array(0) };
    }
    const sampleRate = this._audioBuffer.sampleRate;
    const df = sampleRate / settings.windowSize;
    const minFreqIndex = Math.floor(
      AnalyzeService.hzToMel(settings.minFrequency) / df,
    );
    const maxFreqIndex = Math.floor(
      AnalyzeService.hzToMel(settings.maxFrequency) / df,
    );

    const stride = full.fullBinCount ?? full.binCount;
    const minBin = full.minBin ?? 0;
    const srcBins = full.binCount;
    const numFilters = settings.melFilterNum;
    const out = new Float32Array(full.frameCount * numFilters);
    const spectrum = new Array<number>(srcBins);
    let maxValue = Number.EPSILON;

    for (let f = 0; f < full.frameCount; f++) {
      const srcOff = f * stride + minBin;
      for (let b = 0; b < srcBins; b++) {
        spectrum[b] = Math.pow(10, full.data[srcOff + b] / 10);
      }
      const melSpectrum = this.applyMelFilterBank(
        numFilters,
        spectrum,
        sampleRate,
        minFreqIndex,
        maxFreqIndex,
      );
      const dstOff = f * numFilters;
      for (let m = 0; m < numFilters; m++) {
        const v = melSpectrum[m];
        out[dstOff + m] = v;
        if (maxValue < v) {
          maxValue = v;
        }
      }
    }

    for (let i = 0; i < out.length; i++) {
      out[i] = 10 * Math.log10(out[i] / maxValue);
    }
    return {
      frameCount: full.frameCount,
      binCount: numFilters,
      data: out,
      fullBinCount: numFilters,
      minBin: 0,
      maxBin: numFilters,
    };
  }

  private _getMelSpectrogramOoura(
    ch: number,
    settings: AnalyzeSettingsProps,
  ): number[][] {
    const data = this._audioBuffer.getChannelData(ch);
    const sampleRate = this._audioBuffer.sampleRate;

    const windowSize = settings.windowSize;
    const window = this.buildWindow(windowSize, settings.windowType);

    const startIndex = Math.floor(settings.minTime * sampleRate);
    const endIndex = Math.floor(settings.maxTime * sampleRate);

    const df = sampleRate / settings.windowSize;
    const minFreqIndex = Math.floor(
      AnalyzeService.hzToMel(settings.minFrequency) / df,
    );
    const maxFreqIndex = Math.floor(
      AnalyzeService.hzToMel(settings.maxFrequency) / df,
    );

    const ooura = new Ooura(windowSize, { type: "real", radix: 4 });

    const spectrogram: number[][] = [];
    for (let i = startIndex; i < endIndex; i += settings.hopSize) {
      // i is center of the window
      const s = i - windowSize / 2,
        t = i + windowSize / 2;
      const ss = s > 0 ? s : 0,
        tt = t < data.length ? t : data.length;

      const d = ooura.scalarArrayFactory();
      for (let j = 0; j < d.length; j++) {
        if (s + j < ss) {
          continue;
        }
        if (tt < s + j) {
          continue;
        }
        d[j] = data[s + j] * window[j];
      }

      const re = ooura.vectorArrayFactory();
      const im = ooura.vectorArrayFactory();
      ooura.fft(d.buffer, re.buffer, im.buffer);

      const spectrum: number[] = [];
      for (let j = 0; j < re.length; j++) {
        spectrum.push(re[j] * re[j] + im[j] * im[j]);
      }

      // Apply mel filter bank to the spectrum
      const melSpectrum = this.applyMelFilterBank(
        settings.melFilterNum,
        spectrum,
        sampleRate,
        minFreqIndex,
        maxFreqIndex,
      );

      spectrogram.push(melSpectrum);
    }

    let maxValue = Number.EPSILON;
    for (let i = 0; i < spectrogram.length; i++) {
      for (let j = 0; j < spectrogram[i].length; j++) {
        if (maxValue < spectrogram[i][j]) {
          maxValue = spectrogram[i][j];
        }
      }
    }

    for (let i = 0; i < spectrogram.length; i++) {
      for (let j = 0; j < spectrogram[i].length; j++) {
        spectrogram[i][j] = 10 * Math.log10(spectrogram[i][j] / maxValue);
      }
    }

    return spectrogram;
  }

  private applyMelFilterBank(
    numFilters: number,
    spectrum: number[],
    sampleRate: number,
    minFreqIndex: number,
    maxFreqIndex: number,
  ) {
    // One entry bounds memory and invalidates on every parameter affecting
    // the weights. Keep the accumulation order (including zero weights).
    const key = [
      numFilters,
      spectrum.length,
      sampleRate,
      minFreqIndex,
      maxFreqIndex,
    ].join(",");
    let filterBank =
      this._melFilterCache?.key === key ? this._melFilterCache.bank : null;
    if (!filterBank) {
      const minMel = AnalyzeService.hzToMel(
        (minFreqIndex * sampleRate) / spectrum.length,
      );
      const maxMel = AnalyzeService.hzToMel(
        (maxFreqIndex * sampleRate) / spectrum.length,
      );
      const melStep = (maxMel - minMel) / (numFilters + 1);

      filterBank = [];
      for (let i = 0; i < numFilters; i++) {
        const filter: number[] = [];
        const startMel = minMel + i * melStep;
        const centerMel = minMel + (i + 1) * melStep;
        const endMel = minMel + (i + 2) * melStep;
        const startIndex = Math.round(
          (AnalyzeService.melToHz(startMel) * spectrum.length) / sampleRate,
        );
        const centerIndex = Math.round(
          (AnalyzeService.melToHz(centerMel) * spectrum.length) / sampleRate,
        );
        const endIndex = Math.round(
          (AnalyzeService.melToHz(endMel) * spectrum.length) / sampleRate,
        );
        for (let j = 0; j < spectrum.length; j++) {
          if (j < startIndex || j > endIndex) {
            filter.push(0);
          } else if (j < centerIndex) {
            filter.push((j - startIndex) / (centerIndex - startIndex));
          } else {
            filter.push((endIndex - j) / (endIndex - centerIndex));
          }
        }
        filterBank.push(filter);
      }
      this._melFilterCache = { key, bank: filterBank };
    }

    const melSpectrum: number[] = [];
    for (let i = 0; i < numFilters; i++) {
      let sum = 0;
      for (let j = 0; j < spectrum.length; j++) {
        sum += spectrum[j] * filterBank[i][j];
      }
      melSpectrum.push(sum);
    }

    return melSpectrum;
  }

  public static hzToMel(hz: number) {
    return 2595 * Math.log10(1 + hz / 700);
  }

  public static melToHz(mel: number) {
    return 700 * (Math.pow(10, mel / 2595) - 1);
  }

  /** Window bounds for cursor readout / true-peak (same as {@link windowRmsPeak}). */
  public static windowBounds(
    dataLength: number,
    centerSample: number,
    windowSamples: number,
  ): { start: number; end: number } {
    const n = dataLength;
    if (n < 1 || windowSamples < 1) {
      return { start: 0, end: 0 };
    }
    const take = Math.min(windowSamples, n);
    const half = Math.floor(take / 2);
    let start = Math.min(Math.max(0, centerSample - half), n - take);
    const end = Math.min(n, start + take);
    start = Math.max(0, end - take);
    return { start, end };
  }

  /** RMS and peak of `data` over `windowSamples` centered at `centerSample` (clamped to buffer). */
  public static windowRmsPeak(
    data: Float32Array,
    centerSample: number,
    windowSamples: number,
  ): { rms: number; peak: number } {
    const n = data.length;
    if (n < 1 || windowSamples < 1) {
      return { rms: 0, peak: 0 };
    }
    const { start, end } = AnalyzeService.windowBounds(
      n,
      centerSample,
      windowSamples,
    );
    let sumSq = 0;
    let peak = 0;
    const span = end - start;
    for (let i = start; i < end; i++) {
      const v = data[i];
      const a = Math.abs(v);
      if (peak < a) {
        peak = a;
      }
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, span));
    return { rms, peak };
  }

  /** Map spectrogram canvas Y (top = 0) to Hz; matches selection / axis logic. */
  public static spectrogramCursorYToHz(
    yFromTop: number,
    height: number,
    frequencyScale: FrequencyScale,
    minF: number,
    maxF: number,
    hybridRatio = 0.5,
  ): number {
    if (height <= 0) {
      return minF;
    }
    const y = Math.min(Math.max(0, yFromTop), height);
    switch (frequencyScale) {
      case FrequencyScale.Linear: {
        const range = maxF - minF;
        return (1 - y / height) * range + minF;
      }
      case FrequencyScale.Log: {
        const bounds = piecewiseLogAxisBoundaries(minF, maxF);
        const yNorm = canvasYTopToLogPiecewiseYNorm(y, height);
        return piecewiseYNormToHz(yNorm, bounds);
      }
      case FrequencyScale.Mel: {
        const melMin = AnalyzeService.hzToMel(minF);
        const melMax = AnalyzeService.hzToMel(maxF);
        const melSpan = melMax - melMin;
        const mel = melMin + (1 - y / height) * melSpan;
        return AnalyzeService.melToHz(mel);
      }
      case FrequencyScale.Hybrid: {
        return hybridHzFromNorm(1 - y / height, minF, maxF, hybridRatio);
      }
      default: {
        const range = maxF - minF;
        return (1 - y / height) * range + minF;
      }
    }
  }
}

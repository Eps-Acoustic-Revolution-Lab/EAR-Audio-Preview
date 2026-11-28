import { PlayerDefault } from "../../config";
import { getValueInRange, getLimitedValueInRange } from "../../util";
import Service from "../service";
import { EventType } from "../events";
import {
  FOA_MONITOR_CHANNEL_COUNT,
  foaMonitorSettingsEqual,
  readonlyFoaMonitorSettings,
  sanitizeFoaMonitorSettings,
  type FoaMonitorSettings,
} from "../types/foaMonitor";

export default class PlayerSettingsService extends Service {
  public static readonly VOLUME_DB_MAX = 0.0;
  public static readonly VOLUME_DB_MIN = -80.0;
  public static readonly VOLUME_MAX = 100;
  public static readonly VOLUME_MIN = 0;
  public static readonly FILTER_FREQUENCY_MIN = 10;
  public static readonly FILTER_FREQUENCY_HPF_DEFAULT = 100;
  public static readonly FILTER_FREQUENCY_LPF_DEFAULT = 10000;

  private _sampleRate: number;
  private _foaMonitorSettings: FoaMonitorSettings;
  private _foaMonitorChannelCount = 0;

  private _volumeUnitDb: boolean;
  public get volumeUnitDb() {
    return this._volumeUnitDb;
  }
  public set volumeUnitDb(value: boolean) {
    this._volumeUnitDb = value === undefined ? false : value; // false by default
  }

  private _initialVolumeDb: number;
  public get initialVolumeDb() {
    return this._initialVolumeDb;
  }
  public set initialVolumeDb(value: number) {
    this._initialVolumeDb = getValueInRange(
      value,
      PlayerSettingsService.VOLUME_DB_MIN,
      PlayerSettingsService.VOLUME_DB_MAX,
      PlayerSettingsService.VOLUME_DB_MAX,
    );
  }

  private _initialVolume: number;
  public get initialVolume() {
    return this._initialVolume;
  }
  public set initialVolume(value: number) {
    this._initialVolume = getValueInRange(
      value,
      PlayerSettingsService.VOLUME_MIN,
      PlayerSettingsService.VOLUME_MAX,
      PlayerSettingsService.VOLUME_MAX,
    );
  }

  private _enableSpacekeyPlay: boolean;
  public get enableSpacekeyPlay() {
    return this._enableSpacekeyPlay;
  }
  public set enableSpacekeyPlay(value: boolean) {
    this._enableSpacekeyPlay = value === undefined ? true : value; // true by default
  }

  private _enableSeekToPlay: boolean;
  public get enableSeekToPlay() {
    return this._enableSeekToPlay;
  }
  public set enableSeekToPlay(value: boolean) {
    this._enableSeekToPlay = value === undefined ? true : value; // true by default
  }

  private _enableHpf: boolean;
  public get enableHpf() {
    return this._enableHpf;
  }
  public set enableHpf(value: boolean) {
    this._enableHpf = value === undefined ? false : value; // false by default
    this.dispatchEvent(
      new CustomEvent(EventType.PS_UPDATE_ENABLE_HPF, {
        detail: { value: this._enableHpf },
      }),
    );
  }

  private _hpfFrequency: number;
  public get hpfFrequency() {
    return this._hpfFrequency;
  }
  public set hpfFrequency(value: number) {
    this._hpfFrequency = getLimitedValueInRange(
      value,
      PlayerSettingsService.FILTER_FREQUENCY_MIN,
      this._sampleRate / 2,
      PlayerSettingsService.FILTER_FREQUENCY_HPF_DEFAULT,
    );
    this.dispatchEvent(
      new CustomEvent(EventType.PS_UPDATE_HPF_FREQUENCY, {
        detail: { value: this._hpfFrequency },
      }),
    );
  }

  private _enableLpf: boolean;
  public get enableLpf() {
    return this._enableLpf;
  }
  public set enableLpf(value: boolean) {
    this._enableLpf = value === undefined ? false : value; // false by default
    this.dispatchEvent(
      new CustomEvent(EventType.PS_UPDATE_ENABLE_LPF, {
        detail: { value: this._enableLpf },
      }),
    );
  }

  private _lpfFrequency: number;
  public get lpfFrequency() {
    return this._lpfFrequency;
  }
  public set lpfFrequency(value: number) {
    this._lpfFrequency = getLimitedValueInRange(
      value,
      PlayerSettingsService.FILTER_FREQUENCY_MIN,
      this._sampleRate / 2,
      PlayerSettingsService.FILTER_FREQUENCY_LPF_DEFAULT,
    );
    this.dispatchEvent(
      new CustomEvent(EventType.PS_UPDATE_LPF_FREQUENCY, {
        detail: { value: this._lpfFrequency },
      }),
    );
  }

  private _matchFilterFrequencyToSpectrogram: boolean;
  public get matchFilterFrequencyToSpectrogram() {
    return this._matchFilterFrequencyToSpectrogram;
  }
  public set matchFilterFrequencyToSpectrogram(value: boolean) {
    this._matchFilterFrequencyToSpectrogram =
      value === undefined ? false : value; // false by default
    this.dispatchEvent(
      new CustomEvent(
        EventType.PS_UPDATE_MATCH_FILTER_FREQUENCY_TO_SPECTROGRAM,
        {
          detail: { value: this._matchFilterFrequencyToSpectrogram },
        },
      ),
    );
  }

  private constructor(
    volumeUnitDb: boolean,
    initialVolumeDb: number,
    initialVolume: number,
    enableSpacekeyPlay: boolean,
    enableSeekToPlay: boolean,
    enableHpf: boolean,
    hpfFrequency: number,
    enableLpf: boolean,
    lpfFrequency: number,
    matchFilterFrequencyToSpectrogram: boolean,
  ) {
    super();
    this._volumeUnitDb = volumeUnitDb;
    this._initialVolumeDb = initialVolumeDb;
    this._initialVolume = initialVolume;
    this._enableSpacekeyPlay = enableSpacekeyPlay;
    this._enableSeekToPlay = enableSeekToPlay;
    this._enableHpf = enableHpf;
    this._hpfFrequency = hpfFrequency;
    this._enableLpf = enableLpf;
    this._lpfFrequency = lpfFrequency;
    this._matchFilterFrequencyToSpectrogram = matchFilterFrequencyToSpectrogram;
    this._foaMonitorSettings = sanitizeFoaMonitorSettings(undefined, {
      canUseMonitor: false,
    });
  }

  /**
   * Read-only FOA monitor snapshot.
   *
   * Always `off` unless the decoded file has exactly four channels and the user
   * picked a program; nothing here is persisted between documents.
   */
  public get foaMonitorSettings(): Readonly<FoaMonitorSettings> {
    return readonlyFoaMonitorSettings(this._foaMonitorSettings);
  }

  /** `true` when the current document can run the FOA monitor (4 channels). */
  public get canUseFoaMonitor(): boolean {
    return this._foaMonitorChannelCount === FOA_MONITOR_CHANNEL_COUNT;
  }

  /** Decoded channel count this document exposes to the monitor. */
  public get foaChannelCount(): number {
    return this._foaMonitorChannelCount;
  }

  /**
   * Apply a partial FOA monitor update.
   *
   * Values are validated (unknown modes/orders fall back, yaw wraps, pitch clamps)
   * and the monitor stays `off` for layouts other than four channels. Emits
   * `PS_UPDATE_FOA_MONITOR` only when the snapshot actually changed.
   */
  public updateFoaMonitorSettings(
    partial: Partial<FoaMonitorSettings>,
  ): Readonly<FoaMonitorSettings> {
    const next = sanitizeFoaMonitorSettings(
      { ...this._foaMonitorSettings, ...partial },
      { canUseMonitor: this.canUseFoaMonitor },
    );
    if (!foaMonitorSettingsEqual(next, this._foaMonitorSettings)) {
      this._foaMonitorSettings = next;
      this.dispatchEvent(
        new CustomEvent(EventType.PS_UPDATE_FOA_MONITOR, {
          detail: {
            value: readonlyFoaMonitorSettings(this._foaMonitorSettings),
          },
        }),
      );
    }
    return this.foaMonitorSettings;
  }

  public static fromDefaultSetting(
    defaultSetting: PlayerDefault,
    audioBuffer: AudioBuffer,
  ) {
    // create instance
    const setting = new PlayerSettingsService(
      true,
      0.0,
      1.0,
      true,
      true,
      false,
      this.FILTER_FREQUENCY_HPF_DEFAULT,
      false,
      this.FILTER_FREQUENCY_LPF_DEFAULT,
      false,
    );

    // set sample rate of audio buffer to instance
    setting._sampleRate = audioBuffer.sampleRate;
    // FOA monitor stays off unless the document is exactly 4-channel; the
    // selection is manual and never restored from a previous document.
    setting._foaMonitorChannelCount = audioBuffer.numberOfChannels;
    setting._foaMonitorSettings = sanitizeFoaMonitorSettings(undefined, {
      canUseMonitor: setting.canUseFoaMonitor,
    });

    // init volume unit
    setting.volumeUnitDb = defaultSetting.volumeUnitDb;

    // init initial volume
    setting.initialVolumeDb = defaultSetting.initialVolumeDb;
    setting.initialVolume = defaultSetting.initialVolume;

    // init space key play
    setting.enableSpacekeyPlay = defaultSetting.enableSpacekeyPlay;

    // init seek to play
    setting.enableSeekToPlay = defaultSetting.enableSeekToPlay;

    // init filters
    setting.enableHpf = defaultSetting.enableHpf;
    setting.hpfFrequency = defaultSetting.hpfFrequency;
    setting.enableLpf = defaultSetting.enableLpf;
    setting.lpfFrequency = defaultSetting.lpfFrequency;
    setting.matchFilterFrequencyToSpectrogram =
      defaultSetting.matchFilterFrequencyToSpectrogram;

    return setting;
  }
}

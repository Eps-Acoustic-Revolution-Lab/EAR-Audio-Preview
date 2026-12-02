/** Two cascaded high-pass and two low-pass biquads for one monitor band. */
export class MonitorBandFilterBranch {
  private readonly _filters: BiquadFilterNode[];
  private _loHz = 0;
  private _hiHz = 0;

  constructor(context: BaseAudioContext, loHz: number, hiHz: number) {
    this._filters = Array.from({ length: 4 }, (_, i) => {
      const filter = context.createBiquadFilter();
      filter.type = i < 2 ? "highpass" : "lowpass";
      filter.Q.value = Math.SQRT1_2;
      return filter;
    });
    this.setEdges(loHz, hiHz);
    for (let i = 1; i < this._filters.length; i++) {
      this._filters[i - 1].connect(this._filters[i]);
    }
  }

  public get input(): AudioNode {
    return this._filters[0];
  }

  public get output(): AudioNode {
    return this._filters[3];
  }

  public setEdges(loHz: number, hiHz: number): void {
    if (loHz !== this._loHz) {
      this._filters[0].frequency.value = this._filters[1].frequency.value =
        loHz;
      this._loHz = loHz;
    }
    if (hiHz !== this._hiHz) {
      this._filters[2].frequency.value = this._filters[3].frequency.value =
        hiHz;
      this._hiHz = hiHz;
    }
  }

  public dispose(): void {
    for (const filter of this._filters) {
      filter.disconnect();
    }
  }
}

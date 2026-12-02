/** Deterministic stereo PCM for demos; every chart is computed by the webview. */
const names = [
  "Reference.wav",
  "Bright Mix.wav",
  "Dark Mix.wav",
  "Wide Mix.wav",
];
const variants = [
  [1, 1, 1, 1],
  [0.8, 2.3, 0.95, 1.85],
  [1.08, 0.32, 0.72, 0.38],
  [0.91, 1.35, 2.6, 1.45],
];

export function makeDemoRecordings() {
  const rate = 48000;
  const seconds = 24;
  const frames = rate * seconds;
  const score = [
    45, 48, 52, 55, 43, 47, 50, 54, 41, 45, 48, 52, 43, 47, 50, 55,
  ];
  const recordings = names.map((name) => ({
    name,
    bytes: Buffer.alloc(44 + frames * 4),
  }));
  for (const { bytes } of recordings) {
    bytes.write("RIFF", 0);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write("WAVEfmt ", 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(2, 22);
    bytes.writeUInt32LE(rate, 24);
    bytes.writeUInt32LE(rate * 4, 28);
    bytes.writeUInt16LE(4, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write("data", 36);
    bytes.writeUInt32LE(frames * 4, 40);
  }
  const phase = (hz, time) => 2 * Math.PI * hz * time;
  let seed = 101;
  for (let i = 0; i < frames; i++) {
    const t = i / rate;
    const note = Math.floor(t / 0.375);
    const age = t - note * 0.375;
    const f = 440 * 2 ** ((score[note % score.length] - 69) / 12);
    const p = phase(f, age);
    const attack = Math.min(1, age / 0.014);
    const noteEnv =
      attack * Math.min(1, (0.375 - age) / 0.03) * Math.exp(-2.8 * age);
    const body = noteEnv * (0.34 * Math.sin(p) + 0.11 * Math.sin(2 * p));
    const harmonics =
      noteEnv *
      (0.08 * Math.sin(3 * p) +
        0.06 * Math.sin(5 * p) +
        0.035 * Math.sin(9 * p));
    const side = noteEnv * Math.sin(phase(f * 2.01, age)) * 0.08;
    const beat = t % 0.75;
    const kick =
      0.23 *
      Math.sin(phase(46, beat) + 2.3 * (1 - Math.exp(-28 * beat))) *
      Math.min(1, beat / 0.003) *
      Math.exp(-20 * beat);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const hat =
      0.17 * ((seed / 0xffffffff) * 2 - 1) * Math.exp(-54 * (t % 0.1875));
    const gain =
      Math.min(1, t / 0.1, (seconds - t) / 0.15) *
      (0.65 + 0.23 * Math.sin(t * 0.37));
    variants.forEach(([bass, tone, width, noise], variant) => {
      const mid = bass * (body + kick) + tone * harmonics;
      const stereo = width * side + noise * hat;
      const writeSample = (value, offset) =>
        recordings[variant].bytes.writeInt16LE(
          Math.round(Math.max(-1, Math.min(1, gain * value)) * 32767),
          44 + i * 4 + offset,
        );
      writeSample(mid + stereo, 0);
      writeSample(mid - stereo * 0.73, 2);
    });
  }
  return recordings;
}

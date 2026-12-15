import type { FlatSpectrogram } from "../../../shared/stftEssentiaCompute";

const vertexShader = `#version 300 es
in vec2 a_position;
out vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const MAX_LOG_BOUNDS = 24;

const fragmentShader = `#version 300 es
precision highp float;
uniform sampler2D u_spectrogram;
uniform float u_low;
uniform float u_high;
uniform float u_freqMinHz;
uniform float u_freqMaxHz;
uniform float u_logMin;
uniform float u_logMax;
uniform float u_melMin;
uniform float u_melMax;
uniform int u_freqMode;
uniform float u_hybridRatio;
uniform vec2 u_texelCount;
uniform float u_logBounds[${MAX_LOG_BOUNDS}];
uniform int u_logBoundCount;
in vec2 v_uv;
out vec4 fragColor;

float log10f(float x) {
  return log(x) / 2.302585092994046;
}

vec3 dataColor(float t) {
  t = clamp(t, 0.0, 1.0);
  const vec3 c0 = vec3(4.0, 3.0, 12.0) / 255.0;
  const vec3 c1 = vec3(59.0, 15.0, 79.0) / 255.0;
  const vec3 c2 = vec3(131.0, 38.0, 129.0) / 255.0;
  const vec3 c3 = vec3(209.0, 78.0, 114.0) / 255.0;
  const vec3 c4 = vec3(249.0, 142.0, 9.0) / 255.0;
  const vec3 c5 = vec3(252.0, 255.0, 164.0) / 255.0;
  if (t < 0.25) return mix(c0, c1, t / 0.25);
  if (t < 0.5) return mix(c1, c2, (t - 0.25) / 0.25);
  if (t < 0.7) return mix(c2, c3, (t - 0.5) / 0.2);
  if (t < 0.88) return mix(c3, c4, (t - 0.7) / 0.18);
  return mix(c4, c5, clamp((t - 0.88) / 0.12, 0.0, 1.0));
}

float hzFromLogPiecewise(float yNorm) {
  int n = u_logBoundCount;
  if (n < 2) {
    return pow(10.0, mix(u_logMin, u_logMax, yNorm));
  }
  float span = float(n - 1);
  float pos = clamp(yNorm * span, 0.0, span - 1e-5);
  int si = int(floor(pos));
  if (si >= n - 1) {
    si = n - 2;
  }
  float frac = pos - float(si);
  float b0 = u_logBounds[si];
  float b1 = u_logBounds[si + 1];
  float l0 = log10f(max(b0, 1e-6));
  float l1 = log10f(max(b1, 1e-6));
  float lh = mix(l0, l1, frac);
  return pow(10.0, lh);
}

void main() {
  float yNorm = v_uv.y;
  float spanHz = max(u_freqMaxHz - u_freqMinHz, 1e-6);
  float freqUV;
  if (u_freqMode == 2) {
    float mel = mix(u_melMin, u_melMax, yNorm);
    freqUV = (mel - u_melMin) / max(u_melMax - u_melMin, 1e-6);
  } else {
    float hz;
    if (u_freqMode == 1) {
      hz = hzFromLogPiecewise(yNorm);
    } else if (u_freqMode == 3) {
      float hzLinear = mix(u_freqMinHz, u_freqMaxHz, yNorm);
      float hzLog = pow(10.0, mix(u_logMin, u_logMax, yNorm));
      hz = mix(hzLinear, hzLog, clamp(u_hybridRatio, 0.0, 1.0));
    } else {
      hz = mix(u_freqMinHz, u_freqMaxHz, yNorm);
    }
    freqUV = (hz - u_freqMinHz) / spanHz;
  }
  freqUV = clamp(freqUV, 0.0, 1.0);
  int frame = clamp(int(v_uv.x * u_texelCount.y), 0, int(u_texelCount.y) - 1);
  float binF = freqUV * max(u_texelCount.x - 1.0, 1.0);
  int b0 = int(binF);
  int b1 = min(b0 + 1, int(u_texelCount.x) - 1);
  float a0 = texelFetch(u_spectrogram, ivec2(b0, frame), 0).r;
  float a1 = texelFetch(u_spectrogram, ivec2(b1, frame), 0).r;
  float amp = mix(a0, a1, binF - float(b0));
  float t = clamp((amp - u_low) / (u_high - u_low), 0.0, 1.0);
  fragColor = vec4(dataColor(t), 1.0);
}
`;

const QUAD_VERTICES = new Float32Array([
  -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1,
]);

interface SpectrogramUniforms {
  readonly spectrogram: WebGLUniformLocation | null;
  readonly low: WebGLUniformLocation | null;
  readonly high: WebGLUniformLocation | null;
  readonly freqMode: WebGLUniformLocation | null;
  readonly freqMinHz: WebGLUniformLocation | null;
  readonly freqMaxHz: WebGLUniformLocation | null;
  readonly logMin: WebGLUniformLocation | null;
  readonly logMax: WebGLUniformLocation | null;
  readonly melMin: WebGLUniformLocation | null;
  readonly melMax: WebGLUniformLocation | null;
  readonly hybridRatio: WebGLUniformLocation | null;
  readonly texelCount: WebGLUniformLocation | null;
  readonly logBounds: WebGLUniformLocation | null;
  readonly logBoundCount: WebGLUniformLocation | null;
}

let _texUploadScratch = new Float32Array(0);
let _sharedOffscreenCanvas: HTMLCanvasElement | null = null;
let _sharedRenderer: SpectrogramRenderer | null = null;

function ensureUploadScratch(needed: number): Float32Array {
  if (_texUploadScratch.length < needed) {
    _texUploadScratch = new Float32Array(needed);
  }
  return _texUploadScratch;
}

export function flattenSpectrogramForUpload(
  spectrogram: number[][],
  numFrames: number,
  numBins: number,
): Float32Array {
  const needed = numFrames * numBins;
  const pixels = ensureUploadScratch(needed);
  for (let i = 0; i < numFrames; i++) {
    const row = spectrogram[i];
    const off = i * numBins;
    for (let j = 0; j < numBins; j++) {
      pixels[off + j] = row[j];
    }
  }
  return pixels.subarray(0, needed);
}

export function prepareFlatSpectrogramForUpload(
  flat: FlatSpectrogram,
): Float32Array {
  const numFrames = flat.frameCount;
  const numBins = flat.binCount;
  const needed = numFrames * numBins;
  const stride = flat.fullBinCount ?? numBins;
  const minBin = flat.minBin ?? 0;

  if (stride === numBins && minBin === 0) {
    return flat.data.length === needed
      ? flat.data
      : flat.data.subarray(0, needed);
  }

  const pixels = ensureUploadScratch(needed);
  for (let f = 0; f < numFrames; f++) {
    const srcOff = f * stride + minBin;
    pixels.set(flat.data.subarray(srcOff, srcOff + numBins), f * numBins);
  }
  return pixels.subarray(0, needed);
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("WebGL2 shader creation failed");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? "WebGL2 shader compile failed";
    gl.deleteShader(shader);
    throw new Error(info);
  }
  return shader;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string,
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error("WebGL2 program creation failed");
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? "WebGL2 program link failed";
    gl.deleteProgram(program);
    throw new Error(info);
  }
  return program;
}

function lookupUniforms(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
): SpectrogramUniforms {
  return {
    spectrogram: gl.getUniformLocation(program, "u_spectrogram"),
    low: gl.getUniformLocation(program, "u_low"),
    high: gl.getUniformLocation(program, "u_high"),
    freqMode: gl.getUniformLocation(program, "u_freqMode"),
    freqMinHz: gl.getUniformLocation(program, "u_freqMinHz"),
    freqMaxHz: gl.getUniformLocation(program, "u_freqMaxHz"),
    logMin: gl.getUniformLocation(program, "u_logMin"),
    logMax: gl.getUniformLocation(program, "u_logMax"),
    melMin: gl.getUniformLocation(program, "u_melMin"),
    melMax: gl.getUniformLocation(program, "u_melMax"),
    hybridRatio: gl.getUniformLocation(program, "u_hybridRatio"),
    texelCount: gl.getUniformLocation(program, "u_texelCount"),
    logBounds: gl.getUniformLocation(program, "u_logBounds"),
    logBoundCount: gl.getUniformLocation(program, "u_logBoundCount"),
  };
}

export class SpectrogramRenderer {
  private _gl: WebGL2RenderingContext;
  private _program: WebGLProgram;
  private _vao: WebGLVertexArrayObject | null;
  private _positionBuffer: WebGLBuffer | null;
  private _uniforms: SpectrogramUniforms;
  private _texture: WebGLTexture | null;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) {
      throw new Error("WebGL2 not supported");
    }
    this._gl = gl;
    this._program = createProgram(gl, vertexShader, fragmentShader);
    this._uniforms = lookupUniforms(gl, this._program);

    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!vao || !buffer) {
      gl.deleteProgram(this._program);
      throw new Error("WebGL2 buffer setup failed");
    }
    this._vao = vao;
    this._positionBuffer = buffer;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTICES, gl.STATIC_DRAW);
    const posLoc = gl.getAttribLocation(this._program, "a_position");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this._texture = gl.createTexture();
    if (this._texture) {
      gl.bindTexture(gl.TEXTURE_2D, this._texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
  }

  public isContextLost(): boolean {
    return typeof this._gl.isContextLost === "function"
      ? this._gl.isContextLost()
      : false;
  }

  public render(
    spectrogram: number[][] | FlatSpectrogram,
    low: number,
    high: number,
    freqMode: number,
    freqMinHz: number,
    freqMaxHz: number,
    logMin: number,
    logMax: number,
    melMin: number,
    melMax: number,
    hybridRatio: number,
    logBoundCount: number,
    logBoundsPadded: Float32Array,
  ): void {
    let numFrames: number;
    let numBins: number;
    let pixels: Float32Array;

    if (Array.isArray(spectrogram)) {
      numFrames = spectrogram.length;
      if (!numFrames) {
        return;
      }
      numBins = spectrogram[0].length;
      if (!numBins) {
        return;
      }
      pixels = flattenSpectrogramForUpload(spectrogram, numFrames, numBins);
    } else {
      numFrames = spectrogram.frameCount;
      numBins = spectrogram.binCount;
      if (!numFrames || !numBins) {
        return;
      }
      pixels = prepareFlatSpectrogramForUpload(spectrogram);
    }

    const gl = this._gl;
    if (!this._texture) {
      this._texture = gl.createTexture();
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R32F,
      numBins,
      numFrames,
      0,
      gl.RED,
      gl.FLOAT,
      pixels,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.useProgram(this._program);
    gl.bindVertexArray(this._vao);

    const u = this._uniforms;
    gl.uniform1i(u.spectrogram, 0);
    gl.uniform1f(u.low, low);
    gl.uniform1f(u.high, high);
    gl.uniform1i(u.freqMode, freqMode);
    gl.uniform1f(u.freqMinHz, freqMinHz);
    gl.uniform1f(u.freqMaxHz, freqMaxHz);
    gl.uniform1f(u.logMin, logMin);
    gl.uniform1f(u.logMax, logMax);
    gl.uniform1f(u.melMin, melMin);
    gl.uniform1f(u.melMax, melMax);
    gl.uniform1f(u.hybridRatio, hybridRatio);
    gl.uniform2f(u.texelCount, numBins, numFrames);
    gl.uniform1fv(u.logBounds, logBoundsPadded);
    gl.uniform1i(u.logBoundCount, logBoundCount);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  public dispose(): void {
    const gl = this._gl;
    if (this._texture) {
      gl.deleteTexture(this._texture);
      this._texture = null;
    }
    if (this._positionBuffer) {
      gl.deleteBuffer(this._positionBuffer);
      this._positionBuffer = null;
    }
    if (this._vao) {
      gl.deleteVertexArray(this._vao);
      this._vao = null;
    }
    gl.deleteProgram(this._program);
  }
}

export function disposeSharedSpectrogramRenderer(): void {
  if (_sharedRenderer) {
    _sharedRenderer.dispose();
    _sharedRenderer = null;
  }
  _sharedOffscreenCanvas = null;
}

export function renderSpectrogramWithSharedWebGL(
  targetCanvas: HTMLCanvasElement,
  spectrogram: number[][] | FlatSpectrogram,
  low: number,
  high: number,
  freqMode: number,
  freqMinHz: number,
  freqMaxHz: number,
  logMin: number,
  logMax: number,
  melMin: number,
  melMax: number,
  hybridRatio: number,
  logBoundCount: number,
  logBoundsPadded: Float32Array,
): boolean {
  if (_sharedRenderer && _sharedRenderer.isContextLost()) {
    disposeSharedSpectrogramRenderer();
  }
  if (!_sharedRenderer || !_sharedOffscreenCanvas) {
    const offscreen = document.createElement("canvas");
    offscreen.width = targetCanvas.width;
    offscreen.height = targetCanvas.height;
    _sharedRenderer = new SpectrogramRenderer(offscreen);
    _sharedOffscreenCanvas = offscreen;
  } else {
    if (_sharedOffscreenCanvas.width !== targetCanvas.width) {
      _sharedOffscreenCanvas.width = targetCanvas.width;
    }
    if (_sharedOffscreenCanvas.height !== targetCanvas.height) {
      _sharedOffscreenCanvas.height = targetCanvas.height;
    }
  }

  _sharedRenderer.render(
    spectrogram,
    low,
    high,
    freqMode,
    freqMinHz,
    freqMaxHz,
    logMin,
    logMax,
    melMin,
    melMax,
    hybridRatio,
    logBoundCount,
    logBoundsPadded,
  );

  const ctx2d = targetCanvas.getContext("2d", { alpha: false });
  if (!ctx2d) {
    return false;
  }
  ctx2d.drawImage(_sharedOffscreenCanvas, 0, 0);
  return true;
}

export const spectrogramLogBoundsMax = MAX_LOG_BOUNDS;

export function padLogBounds(bounds: number[]): {
  count: number;
  padded: Float32Array;
} {
  const count = Math.min(bounds.length, MAX_LOG_BOUNDS);
  const padded = new Float32Array(MAX_LOG_BOUNDS);
  for (let i = 0; i < count; i++) {
    padded[i] = bounds[i];
  }
  return { count, padded };
}

export function isWebGL2Supported(canvas: HTMLCanvasElement): boolean {
  return !!canvas.getContext("webgl2");
}

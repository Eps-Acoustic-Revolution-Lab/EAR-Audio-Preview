import {
  SpectrogramRenderer,
  disposeSharedSpectrogramRenderer,
  flattenSpectrogramForUpload,
  prepareFlatSpectrogramForUpload,
  renderSpectrogramWithSharedWebGL,
} from "./spectrogramRenderer";
import {
  sliceFlatStftFrequencyBand,
  sliceStftFrequencyBand,
  stftWireToFlatSpectrogram,
  stftWireToSpectrogram,
  type StftSpectrogramWire,
} from "../../../shared/stftEssentiaCompute";
import SpectrogramComponent from "./spectrogramComponent";
import AnalyzeService from "../../services/analyzeService";
import AnalyzeSettingsService, {
  FftBackend,
} from "../../services/analyzeSettingsService";
import { createAudioContext } from "../../../__mocks__/helper";

function createMockWebGL2Context(canvas: HTMLCanvasElement) {
  let contextLost = false;
  const calls = {
    compileShader: 0,
    linkProgram: 0,
    texImage2D: [] as unknown[][],
    drawArrays: 0,
    uniform1i: new Map<string, number>(),
    uniform1f: new Map<string, number>(),
    uniform2f: new Map<string, [number, number]>(),
    uniform1fv: new Map<string, Float32Array>(),
    deletedTextures: 0,
    deletedBuffers: 0,
    deletedVaos: 0,
    deletedPrograms: 0,
  };

  const glConstants: Record<string, number> = Object.fromEntries([
    ["VERTEX_SHADER", 0x8b31],
    ["FRAGMENT_SHADER", 0x8b30],
    ["COMPILE_STATUS", 0x8b81],
    ["LINK_STATUS", 0x8b82],
    ["ARRAY_BUFFER", 0x8892],
    ["STATIC_DRAW", 0x88e4],
    ["FLOAT", 0x1406],
    ["TEXTURE0", 0x84c0],
    ["TEXTURE_2D", 0x0de1],
    ["R32F", 0x822e],
    ["RED", 0x1903],
    ["TEXTURE_MIN_FILTER", 0x2801],
    ["TEXTURE_MAG_FILTER", 0x2800],
    ["TEXTURE_WRAP_S", 0x2802],
    ["TEXTURE_WRAP_T", 0x2803],
    ["NEAREST", 0x2600],
    ["CLAMP_TO_EDGE", 0x812f],
    ["TRIANGLES", 0x0004],
  ]);

  const gl = Object.assign(glConstants, {
    canvas,
    createShader: jest.fn(() => ({})),
    shaderSource: jest.fn(),
    compileShader: jest.fn(() => {
      calls.compileShader++;
    }),
    getShaderParameter: jest.fn(() => true),
    getShaderInfoLog: jest.fn(() => ""),
    deleteShader: jest.fn(),
    createProgram: jest.fn(() => ({})),
    attachShader: jest.fn(),
    linkProgram: jest.fn(() => {
      calls.linkProgram++;
    }),
    getProgramParameter: jest.fn(() => true),
    getProgramInfoLog: jest.fn(() => ""),
    deleteProgram: jest.fn(() => {
      calls.deletedPrograms++;
    }),
    getUniformLocation: jest.fn((_prog: unknown, name: string) => ({ name })),
    createVertexArray: jest.fn(() => ({})),
    bindVertexArray: jest.fn(),
    deleteVertexArray: jest.fn(() => {
      calls.deletedVaos++;
    }),
    createBuffer: jest.fn(() => ({})),
    bindBuffer: jest.fn(),
    bufferData: jest.fn(),
    deleteBuffer: jest.fn(() => {
      calls.deletedBuffers++;
    }),
    getAttribLocation: jest.fn(() => 0),
    enableVertexAttribArray: jest.fn(),
    vertexAttribPointer: jest.fn(),
    createTexture: jest.fn(() => ({})),
    activeTexture: jest.fn(),
    bindTexture: jest.fn(),
    texImage2D: jest.fn((...args: unknown[]) => {
      calls.texImage2D.push(args);
    }),
    texParameteri: jest.fn(),
    deleteTexture: jest.fn(() => {
      calls.deletedTextures++;
    }),
    viewport: jest.fn(),
    useProgram: jest.fn(),
    uniform1i: jest.fn((loc: { name: string }, value: number) => {
      calls.uniform1i.set(loc.name, value);
    }),
    uniform1f: jest.fn((loc: { name: string }, value: number) => {
      calls.uniform1f.set(loc.name, value);
    }),
    uniform2f: jest.fn((loc: { name: string }, a: number, b: number) => {
      calls.uniform2f.set(loc.name, [a, b]);
    }),
    uniform1fv: jest.fn((loc: { name: string }, arr: Float32Array) => {
      calls.uniform1fv.set(loc.name, arr);
    }),
    drawArrays: jest.fn(() => {
      calls.drawArrays++;
    }),
    isContextLost: jest.fn(() => contextLost),
  });

  return {
    gl: gl as unknown as WebGL2RenderingContext,
    calls,
    setContextLost: (lost: boolean) => {
      contextLost = lost;
    },
  };
}

describe("native WebGL2 SpectrogramRenderer and flat uploads", () => {
  afterEach(() => {
    disposeSharedSpectrogramRenderer();
  });

  test("prepareFlatSpectrogramForUpload is zero-copy for full band and bit-identical when sliced", () => {
    const dbValues = new Float32Array(4 * 16);
    for (let i = 0; i < dbValues.length; i++) {
      dbValues[i] = -i * 1.25;
    }
    const wire: StftSpectrogramWire = {
      frameCount: 4,
      binCount: 16,
      dbValues: dbValues.buffer,
    };

    const fullFlat = stftWireToFlatSpectrogram(wire);
    const fullUpload = prepareFlatSpectrogramForUpload(fullFlat);
    expect(fullUpload.buffer).toBe(wire.dbValues);

    const slicedFlat = sliceFlatStftFrequencyBand(fullFlat, 32, 32, 4, 12);
    const slicedUpload = prepareFlatSpectrogramForUpload(slicedFlat);

    const legacyRows = sliceStftFrequencyBand(
      stftWireToSpectrogram(wire),
      32,
      32,
      4,
      12,
    );
    const legacyUpload = flattenSpectrogramForUpload(
      legacyRows,
      legacyRows.length,
      legacyRows[0].length,
    );

    expect(
      new Uint8Array(
        slicedUpload.buffer,
        slicedUpload.byteOffset,
        slicedUpload.byteLength,
      ),
    ).toEqual(
      new Uint8Array(
        legacyUpload.buffer,
        legacyUpload.byteOffset,
        legacyUpload.byteLength,
      ),
    );
  });

  test("SpectrogramRenderer compiles shaders, uploads flat R32F texture, draws quad, and disposes GPU objects", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 200;
    const mock = createMockWebGL2Context(canvas);
    canvas.getContext = jest.fn((type: string) =>
      type === "webgl2" ? mock.gl : null,
    ) as unknown as typeof canvas.getContext;

    const renderer = new SpectrogramRenderer(canvas);
    const flat = {
      frameCount: 3,
      binCount: 4,
      data: new Float32Array([
        -10, -20, -30, -40, -5, -15, -25, -35, 0, -10, -20, -30,
      ]),
    };
    const logBounds = new Float32Array(24);
    renderer.render(flat, -90, 0, 0, 0, 24000, 0, 4, 0, 100, 0.5, 2, logBounds);

    expect(mock.calls.compileShader).toBe(2);
    expect(mock.calls.linkProgram).toBe(1);
    expect(mock.calls.texImage2D).toHaveLength(1);
    expect(mock.calls.texImage2D[0][3]).toBe(4);
    expect(mock.calls.texImage2D[0][4]).toBe(3);
    expect(mock.calls.texImage2D[0][8]).toBe(flat.data);
    expect(mock.calls.uniform2f.get("u_texelCount")).toEqual([4, 3]);
    expect(mock.calls.uniform1f.get("u_low")).toBe(-90);
    expect(mock.calls.uniform1f.get("u_high")).toBe(0);
    expect(mock.calls.drawArrays).toBe(1);

    renderer.dispose();
    expect(mock.calls.deletedTextures).toBe(1);
    expect(mock.calls.deletedBuffers).toBe(1);
    expect(mock.calls.deletedVaos).toBe(1);
    expect(mock.calls.deletedPrograms).toBe(1);
  });

  test("renderSpectrogramWithSharedWebGL reuses one WebGL2 context across stereo channels and handles context loss", () => {
    const mocks: ReturnType<typeof createMockWebGL2Context>[] = [];
    const drawImageSpy = jest.fn();
    const origDescriptor = Object.getOwnPropertyDescriptor(
      HTMLCanvasElement.prototype,
      "getContext",
    );
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      writable: true,
      value: function (this: HTMLCanvasElement, type: string) {
        if (type === "webgl2") {
          const created = createMockWebGL2Context(this);
          mocks.push(created);
          return created.gl as unknown as RenderingContext;
        }
        return {
          drawImage: drawImageSpy,
        } as unknown as CanvasRenderingContext2D;
      },
    });
    try {
      const ch0Canvas = document.createElement("canvas");
      ch0Canvas.width = 600;
      ch0Canvas.height = 200;
      const ch1Canvas = document.createElement("canvas");
      ch1Canvas.width = 600;
      ch1Canvas.height = 200;

      const flat = {
        frameCount: 2,
        binCount: 4,
        data: new Float32Array([-1, -2, -3, -4, -5, -6, -7, -8]),
      };
      const bounds = new Float32Array(24);

      expect(
        renderSpectrogramWithSharedWebGL(
          ch0Canvas,
          flat,
          -90,
          0,
          0,
          0,
          24000,
          0,
          4,
          0,
          100,
          0.5,
          2,
          bounds,
        ),
      ).toBe(true);
      expect(
        renderSpectrogramWithSharedWebGL(
          ch1Canvas,
          flat,
          -90,
          0,
          0,
          0,
          24000,
          0,
          4,
          0,
          100,
          0.5,
          2,
          bounds,
        ),
      ).toBe(true);

      expect(mocks).toHaveLength(1);
      expect(mocks[0].calls.compileShader).toBe(2);
      expect(mocks[0].calls.drawArrays).toBe(2);
      expect(drawImageSpy).toHaveBeenCalledTimes(2);

      mocks[0].setContextLost(true);
      expect(
        renderSpectrogramWithSharedWebGL(
          ch0Canvas,
          flat,
          -90,
          0,
          0,
          0,
          24000,
          0,
          4,
          0,
          100,
          0.5,
          2,
          bounds,
        ),
      ).toBe(true);
      expect(mocks).toHaveLength(2);
      expect(drawImageSpy).toHaveBeenCalledTimes(3);
    } finally {
      if (origDescriptor) {
        Object.defineProperty(
          HTMLCanvasElement.prototype,
          "getContext",
          origDescriptor,
        );
      }
    }
  });

  test("SpectrogramComponent caps unzoomed backing scale to dpr and upgrades when zoomed", () => {
    const origDpr = window.devicePixelRatio;
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2,
    });
    try {
      const analyzeDefault = {
        waveformVisible: undefined,
        waveformVerticalScale: undefined,
        spectrogramVisible: undefined,
        spectrogramVerticalScale: undefined,
        windowSizeIndex: undefined,
        minAmplitude: undefined,
        maxAmplitude: undefined,
        minFrequency: undefined,
        maxFrequency: undefined,
        spectrogramAmplitudeRange: undefined,
        frequencyScale: undefined,
        melFilterNum: undefined,
      };
      const audioContext = createAudioContext(48000);
      const audioBuffer = audioContext.createBuffer(1, 2048, 48000);
      const settingsService = AnalyzeSettingsService.fromDefaultSetting(
        analyzeDefault,
        audioBuffer,
      );
      settingsService.fftBackend = FftBackend.Ooura;
      const analyzeService = new AnalyzeService(audioBuffer);

      document.body.innerHTML =
        '<div id="unzoomed"></div><div id="zoomed"></div>';
      new SpectrogramComponent(
        "#unzoomed",
        1800,
        540,
        analyzeService,
        settingsService.toProps(),
        48000,
        0,
        1,
      );
      const unzoomedCanvas = document.querySelector<HTMLCanvasElement>(
        "#unzoomed .mainCanvas",
      );
      expect(unzoomedCanvas.width).toBe(3600);
      expect(unzoomedCanvas.height).toBe(1080);

      settingsService.maxFrequency = 12000;
      new SpectrogramComponent(
        "#zoomed",
        1800,
        540,
        analyzeService,
        settingsService.toProps(),
        48000,
        0,
        1,
      );
      const zoomedCanvas = document.querySelector<HTMLCanvasElement>(
        "#zoomed .mainCanvas",
      );
      expect(zoomedCanvas.width).toBe(6300);
      expect(zoomedCanvas.height).toBe(1890);
    } finally {
      Object.defineProperty(window, "devicePixelRatio", {
        configurable: true,
        value: origDpr,
      });
    }
  });
});

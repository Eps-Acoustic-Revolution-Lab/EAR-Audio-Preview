import { IAudioDecoder } from "./audioDecoderInterface";
import { WebAudioDecoder } from "./webAudioDecoder";
import { PcmWavFastDecoder } from "./pcmWavFastDecoder";

const WASM_DECODER_EXTENSIONS = new Set(["mp3", "flac", "ogg", "oga", "opus"]);

export async function createDecoder(
  data: Uint8Array,
  ext: string,
): Promise<IAudioDecoder> {
  const lowerExt = ext.toLowerCase().replace(/^\./, "");

  if (lowerExt === "wav" || lowerExt === "wave") {
    const fastDecoder = PcmWavFastDecoder.tryDecode(data, lowerExt);
    if (fastDecoder) {
      return fastDecoder;
    }
  }

  if (lowerExt === "sph") {
    const sphereMod = await import("./sphereDecoder");
    const decoder = new sphereMod.SphereDecoder(data);
    decoder.decode();
    return decoder;
  }

  if (lowerExt === "aac" || lowerExt === "m4a") {
    const aacMod = await import("./aacDecoder");
    const decoder = new aacMod.AacDecoder(data, lowerExt);
    try {
      await decoder.decodeAsync();
      return decoder;
    } catch (localError) {
      decoder.dispose();
      const fallback = new WebAudioDecoder(data, lowerExt);
      try {
        await fallback.decodeAsync();
        return fallback;
      } catch (nativeError) {
        fallback.dispose();
        throw new Error(
          `Cannot decode .${lowerExt}: ${String(localError)}; browser fallback: ${String(nativeError)}`,
        );
      }
    }
  }

  if (WASM_DECODER_EXTENSIONS.has(lowerExt)) {
    const wasmMod = await import("./wasmDecoder");
    const decoder = new wasmMod.WasmDecoder(data, lowerExt);
    try {
      await decoder.decodeAsync();
      return decoder;
    } catch {
      decoder.dispose();
    }
  }

  const decoder = new WebAudioDecoder(data, lowerExt);
  await decoder.decodeAsync();
  return decoder;
}

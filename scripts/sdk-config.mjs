export const sdkVersion = "0.1.0";

export const sdkRepositoryUrl =
  "https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview.git";
export const sdkRepositoryWebUrl =
  "https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview";
export const sdkBugsUrl = `${sdkRepositoryWebUrl}/issues`;
export const sdkLicense = "MIT";
export const sdkEngines = { node: ">=18" };
export const sdkKeywordsBase = [
  "audio",
  "visualization",
  "web-audio",
  "dsp",
  "ear-audio",
];

export const sdkPublishOrder = [
  "theme",
  "dsp",
  "core",
  "web-audio",
  "level-meter",
  "spectrum",
  "stereo-field",
  "phase-correlation",
  "descriptors",
  "live-panel",
];

export const sdkPackages = {
  core: "src/sdk/core.ts",
  "web-audio": "src/sdk/webAudio.ts",
  dsp: "src/sdk/dsp.ts",
  "level-meter": "src/sdk/views/levelMeter.ts",
  spectrum: "src/sdk/views/spectrum.ts",
  "stereo-field": "src/sdk/views/stereoField.ts",
  "phase-correlation": "src/sdk/views/phaseCorrelation.ts",
  descriptors: "src/sdk/views/descriptors.ts",
  "live-panel": "src/sdk/views/livePanel.ts",
};

export const sdkName = (name) => `@ear-audio/${name}`;

export function sdkPackageMetadata(name) {
  return {
    description: `EAR standalone audio visualization ${name}`,
    license: sdkLicense,
    repository: {
      type: "git",
      url: sdkRepositoryUrl,
      directory: `packages/${name}`,
    },
    homepage: `${sdkRepositoryWebUrl}/tree/main/packages/${name}#readme`,
    bugs: {
      url: sdkBugsUrl,
    },
    keywords: [...sdkKeywordsBase, name],
    engines: { ...sdkEngines },
  };
}

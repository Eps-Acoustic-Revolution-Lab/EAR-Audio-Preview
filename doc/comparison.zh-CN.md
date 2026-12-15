# VS Code / Cursor 音频插件对比

[English](comparison.md) · [中文 README](../README.zh-CN.md) · [English README](../README.md)

核对日期：**2026-12-15**。下表只比较编辑器内的 VS Code 音频插件，不纳入独立 App。表内竞品均为 VS Code 插件，相关结论对 Cursor 用户具有参考价值，但本轮未逐一安装到 Cursor 中单独验证。下列 EAR 实测数据来自 **2026-12-15** 记录的 **EAR 0.8.0（Rust `ear-engine`）** 构建，竞品使用表中列出的固定已发布版本；历史 **v0.6.0** 证据链接继续保留以便追溯。*（EAR 0.8.0 另提供独立 macOS 桌面监听应用 `EAR Monitor.app`，未纳入下方扩展间对比表。）*

EAR 的自动对齐需用户确认应用，仅支持同采样率整数固定延迟，可重置，不处理时钟漂移。应用后分析与导出使用会话副本；监听设置仍独立。[范围与验证](audio-alignment.md)。

## 工作流对比

| 插件 / 版本 | 比较方式 | 分析与监听 | 主要场景 |
| --- | --- | --- | --- |
| **EAR 0.8.0（Rust `ear-engine`）** | 最多八文件并行播放；STFT 时间 / 频率联动缩放；可逆对齐与 RMS 电平匹配 | 原生 Rust 离线分析引擎（STFT、F0/起音、Chroma/主旋律、流式处理）；Live FFT/CQT 叠加、立体声场与相位相关度；LUFS/LRA/真峰值、FOA Stereo/Binaural 与原始多声道视图；AutoEq 监听 | 比较渲染结果，定位频谱、声像、响度与 FOA 差异，快速分析长音频 |
| [audio-preview 2.6.0](https://marketplace.visualstudio.com/items?itemName=sukumo28.wav-preview) | 单文件波形、频谱与拖选缩放 | 编辑器内播放、文件信息 | 基础试听与查看 |
| [Audio Player 0.1.4](https://marketplace.visualstudio.com/items?itemName=huachao.audio-player) | 多文件波形，共用播放时钟 | Raw PCM 参数；中英文界面 | 试听与波形比较 |
| [WaveExplorer 0.1.4](https://marketplace.visualstudio.com/items?itemName=jojonki.wave-explorer) | 单文件内波形与频谱联动 | Worker 计算线性 / Mel STFT；选区循环 | 波形与 Mel 频谱检查 |
| [SpecView 0.2.2](https://marketplace.visualstudio.com/items?itemName=sunxingwei.specview) | 自动分组、A/B 切轨、组内联动缩放 | Tar 音频、JSON 元数据；可选 527 类音频分类 | 模型输出的批量检查 |
| [audioscope 1.1.7](https://marketplace.visualstudio.com/items?itemName=YongsooIm.audioscope) | 双文件 A/B 对齐、增益匹配、残差与频谱差值 | LUFS/LRA/真峰值；MFCC/尺度图/色度图；四种格式导出 | 精细的成对差异分析 |
| [AudioLens 1.10.0](https://marketplace.visualstudio.com/items?itemName=simzhou.audiolens) | 单文件多声道分轨，静音 / 独奏与增益 / 声像 | Raw PCM、Kaldi Ark、文件头、选区指标与 Remote SSH | 语音数据集与原始信号排查 |

表格只概括对应版本的发布者 README；没列出的能力记为“未核实”，不等于不存在。[来源快照](metrics/plugin-catalog.json)保存插件 ID、版本、带版本的官方 README 地址、正文 SHA-256 和包体积响应；[结构化对比](metrics/plugin-comparison.json)保存本表口径。

## 能力对比

README 从六款插件中选取原版 audio-preview、以波形比较为主的 Audio Player，以及以双文件 A/B 分析为主的 audioscope。表格比较固定版本正式包中可使用的功能；✓ 表示支持，— 表示该版本没有提供这项功能的操作入口与实现。

| 能力 | **EAR 0.8.0** | audio-preview 2.6.0 | Audio Player 0.1.4 | audioscope 1.1.7 |
| --- | :---: | :---: | :---: | :---: |
| 波形与 STFT 频谱图 | ✓ | ✓ | 仅波形 | ✓ |
| 同屏文件比较 | **8 份并行** | 单文件 | 多文件 | 双文件 A/B |
| 跨文件 STFT 联动缩放 | ✓ | — | — | ✓ |
| 多轨实时频谱叠加 | ✓ | — | — | — |
| 实时 FFT / CQT 与峰值保持 | ✓ | — | — | — |
| 立体声场图 | ✓ · 3 种模式 | — | — | — |
| 逐频段立体声相关度 | ✓ | — | — | — |
| LUFS / LRA / 真峰值 | ✓ | — | — | ✓ |
| 基频与起音时间线 | ✓ | — | — | — |
| Chroma 与主旋律时间线 | ✓ | — | — | 仅 Chroma |
| L/R 与 M/S 实时 RMS／峰值电平表 | ✓ | — | — | — |
| L/R/M/S 声道监听 | ✓ | — | — | — |
| 五频段独听 | ✓ | — | — | — |
| AutoEq 耳机频响校正 | ✓ | — | — | — |
| 选区 WAV 导出 | ✓ | ✓ | — | ✓ |
| 共用选区 RMS 电平匹配 | ✓ | — | — | ✓ |
| 同采样率残差 RMS／峰值 | ✓ | — | — | ✓ |
| 耳机 EQ 写入 WAV 导出 | ✓ | — | — | — |
| 自动时间对齐 | ✓ | — | — | ✓ |
| FOA 监听与原始多声道视图／导出 | ✓ · FOA + 原样导出 | — | — | — |
| 桌面端原生离线 DSP 引擎 | ✓ · Rust `ear-engine` | —（JS） | —（JS） | WASM（FFmpeg/SIMD） |

这里的逐频段相关度指同一文件 L/R 声道间的立体声相关度，区别于 audioscope 用于 A/B 对齐的跨文件相关计算；其选区频谱也不等同于实时 FFT/CQT 分析。Audio Player 的多文件波形比较照实列出，本表不据发布者的同步播放描述推导共用时钟。audioscope 将 A/B/差值放入共用分析会话，使用统一的频谱设置，按支持 STFT 联动查看计，其官方 README 亦说明支持色度图（不含主旋律跟踪）；原版 audio-preview 也支持选区 WAV 导出。在上方六款插件的工作流总表中，AudioLens 同样提供多声道分轨检查能力。

“—”结合正式包的界面、分析模式、包内文件与播放路由核对，未将 README 中没有提及直接视为不支持。证据文件保存包哈希、入口文件哈希、代码位置与逐行依据；EAR 0.8.0 的监听、FOA、谐波与 Rust sidecar 能力均以当前源码与包审计核对。[矩阵与核对记录](metrics/capability-matrix.json) · [v0.8.0 包审计](metrics/v080-downloaded-packages.json)。

## 本项目可以明确表达的优势

- **八份音频，共用一套诊断视图。** 八文件并行播放，STFT 同步缩放时间和频率，Live Spec 叠加每份音频的频谱、声场和频率相关度。相对 audioscope 文档中的双文件比较，EAR 可以同时观察八个来源；EAR 也支持 RMS 电平匹配、同采样率残差测量与可重置的同采样率整数固定延迟对齐；audioscope 另有残差试听与导出。
- **听到什么和分析什么分别控制。** 静音的参与轨道仍可参与分析（应用 Align 后使用对齐副本）；L/R/M/S、五频段独听、FOA Stereo/Binaural 解码和 AutoEq / 导入式耳机校正用于监听。主音量不写入导出文件，耳机校正可在导出时单独勾选，适合在不同渲染版本之间稳定地检查差异。
- **桌面端原生 Rust 离线分析，网页端无感回退。** EAR 0.8.0 在桌面端将 STFT、F0/起音与谐波分析交由常驻 Rust `ear-engine` 引擎执行——在 3 秒至 60 秒等参数 STFT 负载下较原版 `audio-preview 2.6.0` 快 **8.07×–13.80×**（见下文），长音频流式处理保持低内存占用；在 VS Code 网页端则自动回退到内置 JS/WASM 引擎。
- **频谱、声像、动态集中查看。** 一套界面内提供 Live FFT/CQT、相位相关度、LUFS/LRA/真峰值、F0 / 起音及 Chroma / 主旋律时间线。audioscope 同样有响度与色度图分析，SpecView 和 Audio Player 同样有文件比较；不能把这些单项能力说成独占。

EAR 的比较上限是八份单声道 / 立体声音频，解码后的 PCM 会保留在内存。SpecView 的批量文件和压缩包流程、AudioLens 的 Raw / Kaldi / 多声道检查、audioscope 的残差分析和多格式导出，都有实际价值。本表不据此给出“唯一”“最快”“最小”或音质排名。

## 等参数 STFT 计算对比（`EAR v0.8.0 Rust` vs `EAR JS` vs `audio-preview 2.6.0`）

本轮沿用现有 **render.oouraSpectrogram.3s.w1024h80** 负载（**seed 19、幅值缩放 0.8、48 kHz 单声道、Hann 窗、FFT 1024、hop 80、预热 2 次、采样 10 次**），并扩展至 **3 秒（1,800 × 512 = 921,600 单元）**、**30 秒（18,000 × 512 = 9,216,000 单元）** 和 **60 秒（36,000 × 512 = 18,432,000 单元）**。于 **2026-12-15** 在 **Apple M5 Pro（18 核，macOS arm64）/ Node v24.9.0（`--expose-gc`）** 实测，对比 EAR 0.8.0（`6a2fdf3`，常驻 `rust/target/release/ear-engine` PID `33111` 走二进制 EARB stdio，以及 EAR 内置 Ooura JS 与旧版 Essentia WASM）与固定提交 [3edd1bc](https://github.com/sukumo28/vscode-audio-preview/blob/3edd1bc0761d026a2f24d96055ee7430365ba2aa/src/webview/services/analyzeService.ts) 的原版 **audio-preview 2.6.0**。

| 时长 / 单元数 | 引擎 | mean (ms) | median (ms) | p95 (ms) | 实时倍率 | 相对原版提速（mean） | 尾端非有限值 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **3 s**（`921,600`） | `audio-preview 2.6.0`（原版 JS） | 28.41 | 27.12 | 33.77 | 110.6× | 1.00× | 3,072（6 帧） |
| **3 s**（`921,600`） | EAR 0.8.0（旧版 Essentia WASM） | 167.44 | 166.80 | 176.75 | 18.0× | 0.17× | 0 |
| **3 s**（`921,600`） | EAR 0.8.0（Webview Ooura JS） | 23.14 | 22.93 | 26.10 | 130.9× | 1.23× | 0 |
| **3 s**（`921,600`） | **EAR 0.8.0 Rust `ear-engine`（冷启动）** | 6.49 | 6.65 | 8.58 | 451.0× | **4.38×** | 0 |
| **3 s**（`921,600`） | **EAR 0.8.0 Rust `ear-engine`（常驻热态）** | **3.52** | **3.16** | **5.28** | **950.4×** | **8.07×** | **0** |
| **30 s**（`9,216,000`） | `audio-preview 2.6.0`（原版 JS） | 288.83 | 276.93 | 346.01 | 108.3× | 1.00× | 3,072（6 帧） |
| **30 s**（`9,216,000`） | EAR 0.8.0（Webview Ooura JS） | 231.03 | 229.49 | 245.01 | 130.7× | 1.25× | 0 |
| **30 s**（`9,216,000`） | **EAR 0.8.0 Rust `ear-engine`（冷启动）** | 30.61 | 30.96 | 32.45 | 968.9× | **9.44×** | 0 |
| **30 s**（`9,216,000`） | **EAR 0.8.0 Rust `ear-engine`（常驻热态）** | **21.28** | **21.72** | **24.07** | **1,381.2×** | **13.57×** | **0** |
| **60 s**（`18,432,000`） | `audio-preview 2.6.0`（原版 JS） | 581.72 | 554.09 | 699.96 | 108.3× | 1.00× | 3,072（6 帧） |
| **60 s**（`18,432,000`） | EAR 0.8.0（Webview Ooura JS） | 463.68 | 462.28 | 477.10 | 129.8× | 1.25× | 0 |
| **60 s**（`18,432,000`） | **EAR 0.8.0 Rust `ear-engine`（冷启动）** | 59.53 | 58.52 | 65.81 | 1,025.2× | **9.77×** | 0 |
| **60 s**（`18,432,000`） | **EAR 0.8.0 Rust `ear-engine`（常驻热态）** | **42.15** | **40.85** | **46.86** | **1,468.9×** | **13.80×** | **0** |

其他两两均值倍率（Rust 常驻热态）：3 秒相对 EAR JS Ooura 快 **6.57×**、相对旧版 Essentia WASM 快 **47.55×**；30 秒相对 EAR JS 快 **10.86×**；60 秒相对 EAR JS 快 **11.00×**。冷启动耗时包含每次采样重新拉起 `ear-engine` 进程的开销。

**数值一致性与边界说明：** 本次包含完整端点。原版 `audio-preview 2.6.0` 在三组时长下末尾 6 帧均出现 **3,072 个非有限值**（尾端判断读取了缓冲区之后的采样）；EAR JS、旧版 Essentia 与 Rust `ear-engine` 的非有限值均为 **0**。原版 2.6.0 与 EAR JS Ooura 的所有有限值对逐字节一致（3 s / 30 s / 60 s 分别为 **918,528 / 9,212,928 / 18,428,928** 对）。由于 `ear-engine` 采用 `f32` 对称 Hann 窗与 `-160 dB` 下限（与 Essentia 口径一致），3 秒负载下与旧版 Essentia（`921,600` 单元）对比为 **`maxAbsDbDiff = 0.00042 dB`**、**`median = 0.000001 dB`**、**`p95 = 0.000004 dB`**；与采用 `f64` 周期 Hann 窗的 EAR JS Ooura 对比，三组时长的 `medianAbsDbDiff = 0.00986–0.00989 dB`，`p95 = 0.05156–0.05163 dB`，深零点处 `maxAbsDbDiff = 15.59 / 26.35 / 31.72 dB`。经检查 6 个竞品解包后的 VSIX，其余 5 款插件均为 DOM/Worker 耦合打包，未暴露独立离线 JS/WASM STFT 入口，因此等参数计算对比严格限定在固定版本的原版 `audio-preview 2.6.0`。

[v0.8.0 等参数 STFT 原始结果](metrics/v080-rust-vs-upstream-stft.json) · [v0.8.0 对比脚本](../bench/plugins/rustCompetitorStft.mjs) · [历史 v0.6.0 原版结果](metrics/repository-upstream-stft.json) · [历史适配器](../bench/plugins/repositoryUpstream.mjs) · [历史内部区间测试](metrics/upstream-stft.json)。

## 下载并运行正式插件包（VS Code 实机工作流）

于 **2026-12-15** 在同一台机器（**Apple M5 Pro / macOS arm64 / Node v24.9.0**）和同一版本 **VS Code 1.143.1** 下，将 **6 个竞品的固定版本 VSIX 完整下载、CRC 校验并安装运行**，与 **EAR 0.8.0** 进行同环境实测。每个插件及每种 EAR 后端配置均使用独立全新用户配置，禁用其他竞品插件；直接使用原始 Custom Editor、文件通信、解码器、Worker、播放图与渲染代码，不修改用户日常 VS Code/Cursor 配置。

EAR 0.8.0（`6a2fdf3`）在同一 VS Code 版本上分别测量了三组隔离配置：（1）**Rust `ear-engine` 宿主 STFT**（`fftBackend: 1`，经 `rustVerification.rustRunMatchedProcesses` 实证捕获子进程 PID `36200`）、（2）**旧版 Essentia WASM 宿主 STFT**（`fftBackend: 1` 且 `EAR_ENGINE_DISABLE=1`，确认 `ear-engine` 进程为 0）、（3）**默认 Webview Ooura JS**（`fftBackend: 0`，确认 `ear-engine` 进程为 0）。

真实 PCM16 WAV 沿用仓库 3 秒单声道 / 5 秒立体声种子并扩展 60 秒立体声（均为 48 kHz）。全部九组测试的 Webview 视口均为 **1382 × 877 CSS 像素、DPR 2**。首次打开（3 s 单声道）单独列出；热态就绪列为**三次关闭重开的中位数**，终点为原生图表就绪再经两个动画帧。播放沿用集成测试的 **15 秒**窗口，要求时钟前进且保持前台可见。全部九组均无异常完成（`status: completed`、`validVisible: true`、`clockEvidenceChanged: true`、`longTasks: 0`）。

| 插件 / 配置 | 首次打开（3 s） | 3 s 单声道就绪 | 5 s 立体声就绪 | 60 s 立体声就绪 | 播放 RAF p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| **EAR 0.8.0（Rust `ear-engine`，宿主 STFT）** | **222.6 ms** | **86.7 ms** | **87.4 ms** | **153.6 ms** | **9.3 ms** |
| EAR 0.8.0（旧版 Essentia WASM，宿主 STFT） | 423.8 ms | 235.6 ms | 395.2 ms | 412.9 ms | 9.2 ms |
| EAR 0.8.0（默认 Webview Ooura JS） | 230.4 ms | 110.4 ms | 119.5 ms | 144.6 ms | 9.3 ms |
| audio-preview 2.6.0 | 686.1 ms | 501.8 ms | 919.9 ms | 1,369.7 ms | 10.0 ms |
| Audio Player 0.1.4 | 220.1 ms | 76.3 ms | 78.7 ms | 102.7 ms | 9.9 ms |
| WaveExplorer 0.1.4 | 309.1 ms | 133.2 ms | 134.7 ms | 828.3 ms | 10.1 ms |
| SpecView 0.2.2 | 925.4 ms | 103.3 ms | 142.9 ms | 186.9 ms | 9.9 ms |
| audioscope 1.1.7 | 696.5 ms | 136.3 ms | 137.3 ms | 188.6 ms | 10.0 ms |
| AudioLens 1.10.0 | 267.7 ms | 76.0 ms | 85.9 ms | 248.2 ms | 10.3 ms |

在宿主 STFT 路径上，**EAR 0.8.0（Rust `ear-engine`）** 相对 **EAR 0.8.0（旧版 Essentia WASM）** 将端到端就绪延迟分别缩短 **2.72×（3 s）**、**4.52×（5 s）** 与 **2.69×（60 s）**（`86.7 / 87.4 / 153.6 ms` 对比 `235.6 / 395.2 / 412.9 ms`），首次打开提速 **1.90×**（`222.6 ms` 对比 `423.8 ms`）；相对原版 **audio-preview 2.6.0**（`501.8 / 919.9 / 1,369.7 ms`，首次打开 `686.1 ms`），热态端到端快 **5.79× / 10.52× / 8.92×**，首次打开快 **3.08×**。EAR 0.8.0（Rust）播放后 GC 测得的渲染进程 V8 堆为 **2.30 MiB**（`2,415,688 B`，不含 backing storage 与宿主/Worker 内存）。

**这是原生工作流数据，不是等 FFT 参数的速度排名。** 各插件默认窗长、hop、混声、按需计算与画布尺寸不同。Audio Player 仅显示波形（`76.3 / 78.7 / 102.7 ms`，首次打开 `220.1 ms`）；AudioLens 在 3 s / 5 s 热态打开略快（`76.0 / 85.9 ms`），而 EAR Rust 在首次打开（`222.6 ms` 对比 `267.7 ms`）与 60 s 负载（`153.6 ms` 对比 `248.2 ms`）更快；WaveExplorer 默认 Mel（60 秒 `828.3 ms`，renderer TaskDuration `11,399.4 ms`）；EAR 自带的 Webview Ooura JS 在 60 s 热态略快（`144.6 ms` 对比 `153.6 ms`），而 Rust 在首次打开、3 s 与 5 s 更快。所有竞品实测数据均如实保留在表中。EAR 与原版 audio-preview 均通过各自原生界面控件进入 STFT / Analyze。固定负载的计算对照请以上方等参数 STFT 表格为准。

RAF p95（全部九组在 120 Hz 显示器上为 `9.2–10.3 ms`）只衡量呈现帧间隔，不证明无音频卡顿、引擎精度或仪表刷新率。原始 JSON 同时记录了首次打开耗时、长任务、renderer TaskDuration 与 GC 后的 V8 堆和 backing storage；它们不含 Worker / 宿主 CPU，也不是整个编辑器的峰值 RAM。[v0.8.0 完整试次、进程实证、状态与首次打开记录](metrics/v080-editor-plugins.json) · [历史 v0.6.0 VS Code 1.111.0 试次](metrics/editor-plugins.json) · [历史快速重开生命周期修复记录](metrics/editor-lifecycle-fix.json)。

## 完整下载后的包体积

| 插件 | 实际 VSIX | 解包条目总量 | 文件数 |
| --- | ---: | ---: | ---: |
| **EAR 0.8.0（通用 VSIX）** | **2.42 MiB** | **7.66 MiB** | **57** |
| audio-preview 2.6.0 | 0.75 MiB | 1.78 MiB | 15 |
| Audio Player 0.1.4 | 0.81 MiB | 3.17 MiB | 24 |
| WaveExplorer 0.1.4 | 3.21 MiB | 3.41 MiB | 15 |
| SpecView 0.2.2 | 0.11 MiB | 0.25 MiB | 10 |
| audioscope 1.1.7 | 4.56 MiB | 10.74 MiB | 65 |
| AudioLens 1.10.0 | 0.24 MiB | 0.71 MiB | 28 |

所有体积均于 **2026-12-15** 依据完整下载的 VSIX 实际字节数测得，**逐文件 CRC 校验并保留 SHA-256**，不再只看 HEAD 响应（1 MiB = 1,048,576 字节）。**EAR 0.8.0 通用 VSIX** 压缩后 **2,532,496 B（2.42 MiB）**、解包后 **8,035,829 B（7.66 MiB）**（其中代码与 WASM 共 `7.27 MiB`，gzip 后 `2.10 MiB`），相比历史 v0.6.0 测试包（`3.44 MiB` / `9.86 MiB`）进一步缩小。**原生 sidecar 透明说明：** 可选的平台原生 Rust sidecar 可执行文件（`rust/target/release/ear-engine`，macOS arm64）体积为 **5,312,224 B（5.07 MiB）**，**未打包在通用 VSIX 归档内**；缺少该二进制时（如 VS Code 网页端），EAR 会无感回退至内置 JS/WASM 引擎。解包总量包含归档内所有文件，不等于编辑器运行内存或额外按需下载（SpecView 的首次分类模型另行下载）。多个插件体积小于 EAR，因此不作“同类最小”表述。[v0.8.0 包哈希与代码/WASM gzip 测量](metrics/v080-downloaded-packages.json) · [历史 v0.6.0 包审计](metrics/downloaded-packages-postfix.json) · [发布者版本快照](metrics/plugin-catalog.json)。

## 仓库 15 项 benchmark 全套结果

本套测试继续按未修改的 **15 个原有用例**、种子输入、预热次数、采样次数与门禁阈值执行（[测试源码](../bench/benchmark.ts)），对照锁定的 [bench/baseline.json](../bench/baseline.json)。**2026-12-15** 的 **EAR 0.8.0** 新鲜实测（**Apple M5 Pro / macOS arm64 / Node v24.9.0**，`--expose-gc`）：**15 项速度门禁与全部包体积门禁均通过**（`dist` 原始 **7,392.5 KiB**、`dist` gzip **2,131.2 KiB**、VSIX **2,473.1 KiB**）。[v0.8.0 原始结果](metrics/v080-repository-bench.json) · [测试流程与复现说明](../bench/plugins/README.md)。

| 原有用例 | mean (ms) | p95 (ms) | ops/s | 相对 16.67 ms | 净堆变化 KiB/op |
| --- | ---: | ---: | ---: | ---: | ---: |
| goertzelCqt.pazFrame4096 | 0.0890 | 0.0951 | 11,230 | 0.53% | 6.4 |
| quinticBSplineSmooth.300 | 0.0012 | 0.0021 | 831,031 | 0.01% | 0.8 |
| akimaResample.128to300 | 0.0061 | 0.0101 | 163,808 | 0.04% | 11 |
| liveBallistics.emaFrame300 | 0.0005 | 0.0005 | 1,926,374 | 0% | 0.7 |
| spectralPeakDisplay.frame300 | 0.0026 | 0.0032 | 389,580 | 0.02% | 10 |
| stereoPolarField.instant4096x64 | 0.0188 | 0.0274 | 53,323 | 0.11% | 26.8 |
| eqCanvasMath.curve300plus10band | 0.0717 | 0.0758 | 13,948 | 0.43% | 69.9 |
| phaseCorrelation.fft2048 | 0.0509 | 0.0608 | 19,656 | 0.31% | 69.4 |
| anim.fftFramePrep.1024to300 | 0.0479 | 0.0519 | 20,895 | 0.29% | 1.3 |
| pipeline.stftFrames.3s.w4096h1024 | 3.1465 | 6.6013 | 318 | 18.88% | 207.6 |
| pipeline.sequenceFeatures.3s.hop20ms | 0.7442 | 1.6608 | 1,344 | 4.46% | 87.9 |
| io.wavEncode.stereo5s48k | 2.5269 | 2.6077 | 396 | 15.16% | 74.6 |
| io.stftWireToSpectrogram.500x1024 | 0.5852 | 1.2263 | 1,709 | 3.51% | 842.1 |
| render.oouraSpectrogram.3s.w1024h80 | 23.4105 | 24.2932 | 43 | 140.46% | 4,831 |
| render.spectrogramTexFlatten.1755x2048 | 2.2915 | 3.1270 | 436 | 13.75% | 18.5 |

微秒级结果包含测试框架开销。“相对 16.67 ms”只是数值参考，不能要求整段离线分析每个动画帧都完成。净堆变化受 GC 影响，不是精确分配量或峰值内存。两个 pipeline 用例刻意使用 **stub Essentia**，只隔离分帧与控制开销；纹理展开测的是 CPU 上传缓冲准备，不是完整 GPU 绘制，不能据此宣传完整 FFT / F0 / GPU 性能或竞品排名。

**历史 v0.6.0 回归与数值验证归档：** 早期 v0.6.0 测试、B-spline / 极坐标内核优化、极坐标几何正确性验证（**373 组几何检查**、**132 组 B-spline 逐字节检查**、**4,096 组能量检查**）以及原生采样率比较引擎 DSP 检查原样保留：[v0.6.0 发版前最终完整结果](metrics/prerelease-benchmark.json) · [内核修复与门禁日志](metrics/benchmark-fixes.json) · [极坐标几何契约与数值检查](metrics/polar-geometry-validation.json) · [比较引擎 DSP 检查](metrics/comparison-dsp-current.json) · [八文件与新增比较工具记录](metrics/v060-capacity-and-tools.json)。

## 复现

```sh
# 1. 仓库 15 项回归基准与包体门禁
npm run bench -- --save /tmp/v080-repository-bench.json
npm run bench:size -- --save /tmp/v080-repository-bench.json
node bench/compare.mjs bench/baseline.json /tmp/v080-repository-bench.json

# 2. 等参数 STFT 计算对比：EAR v0.8.0（Rust ear-engine、Ooura JS、旧版 Essentia）vs audio-preview 2.6.0
node --expose-gc bench/plugins/rustCompetitorStft.mjs --save /tmp/v080-rust-vs-upstream-stft.json

# 3. 真实安装 VSIX 的 VS Code 工作流与包体积审计（独立临时配置目录）
node bench/plugins/prepare.mjs /tmp/ear-plugin-benchmark
node bench/plugins/editorBenchmark.mjs /tmp/ear-plugin-benchmark
node bench/plugins/packageAudit.mjs /tmp/ear-plugin-benchmark --save /tmp/v080-downloaded-packages.json
```

[完整准备方式、上游缓存准备和指标范围](../bench/plugins/README.md) · [Rust 后端完整性能报告](../bench/RUST_BACKEND_BENCHMARK.md)。原始截图与日志留在外部测试目录，文档在 `doc/metrics/` 下保存截图哈希与所有数值试次。原测试文件与锁定基线未修改；Cursor 没有单独实测，数据来自上述 VS Code 版本（`1.143.1`）。

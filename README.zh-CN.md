<div align="center">
  <img src="ear_audio.png" alt="EAR Audio Preview" width="110" />
  <h1>EAR Audio Preview</h1>
  <p>
    <strong>属于 IDE 的严肃监听系统</strong><br>
    <em>内嵌于 VS Code 与 Cursor 的专业级音频分析、对比与监听工作站。</em>
  </p>

  <p>
    <a href="https://marketplace.visualstudio.com/items?itemName=Eps-Acoustic-Revolution-Lab.ear-audio-preview">
      <img src="https://img.shields.io/visual-studio-marketplace/v/Eps-Acoustic-Revolution-Lab.ear-audio-preview?style=for-the-badge&label=VS%20Marketplace&color=007ACC&logo=visual-studio-code" alt="Marketplace" />
    </a>
    <a href="https://open-vsx.org/extension/Eps-Acoustic-Revolution-Lab/ear-audio-preview">
      <img src="https://img.shields.io/open-vsx/v/Eps-Acoustic-Revolution-Lab/ear-audio-preview?style=for-the-badge&label=Open%20VSX&color=C160EF&logo=eclipseide" alt="Open VSX" />
    </a>
    <a href="https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/actions/workflows/ci.yml">
      <img src="https://img.shields.io/github/actions/workflow/status/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/ci.yml?style=for-the-badge&label=CI%20Build&logo=github" alt="CI" />
    </a>
    <a href="https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-F59E0B.svg?style=for-the-badge" alt="License: MIT" />
    </a>
  </p>

  <p>
    <a href="https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/README.md">English</a> · <strong>简体中文</strong>
  </p>

  <p>
    <a href="#-快速开始">快速开始</a> ·
    <a href="#-核心工作流">核心工作流</a> ·
    <a href="#whats-new">版本更新 (v0.8.0)</a> ·
    <a href="#-macos-原生独立监听应用">macOS 应用</a> ·
    <a href="#-为什么选择-ear">核心优势</a> ·
    <a href="#-底层技术架构">底层架构</a> ·
    <a href="#-开发与贡献">开发指南</a>
  </p>
</div>

<!-- github-showcase:start -->
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/demos/ear-showcase.svg#still">
  <img src="assets/demos/ear-showcase.svg" alt="EAR Audio Preview 演示：WebGL2 时频谱图与 F0、8 轨联动对比与 AutoEq 耳机校准、实时 CQT 频谱与 180° 极坐标立体声场。" width="960">
</picture>
<!-- github-showcase:end -->

> [!TIP]
> **工程技术手记：** 我们在 [技术博客](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/blog/README.md) 中记录了 EAR 背后的核心算法与架构设计，涵盖从 CQT 频谱设计到 WebGL2 各向异性时频谱图渲染的完整实现。

---

## ⚡ 简介

**告别在代码编辑器与笨重的外部音频软件之间来回切换。**

**EAR Audio Preview** 将波形、GPU 加速时频谱图、实时立体声场分析与响度测量直接引入你的代码编辑器。无论是评估生成式音频模型输出、质检语音数据集、试听音效素材，还是审阅混音版本，所有操作均可在一个工作区内一站式完成。

<div align="center">

`🎛️ 8 轨并行对比` · `🌈 FFT + CQT 双模频谱` · `📊 LUFS / LRA / 真峰值` · `🎧 AutoEq 耳机校准` · `🔒 音频本地处理`

</div>

---

## 🚀 快速开始

### 1. 安装插件

在编辑器扩展面板搜索 **`EAR Audio Preview`**（已同步上架 [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Eps-Acoustic-Revolution-Lab.ear-audio-preview) 与 [Open VSX Registry](https://open-vsx.org/extension/Eps-Acoustic-Revolution-Lab/ear-audio-preview)），或通过终端直接安装：

```sh
code --install-extension Eps-Acoustic-Revolution-Lab.ear-audio-preview
# 或用于基于 Open VSX 的编辑器（如 VSCodium / Cursor）
codium --install-extension Eps-Acoustic-Revolution-Lab.ear-audio-preview
```

### 2. 一分钟上手

1. **打开与试听：** 点击音频文件并按 Space 即可播放。（若被其他编辑器接管，右键选择 **使用…重新打开编辑器 → Audio Preview**）。
2. **深度检视：** 在 **STFT** 视图中拖拽即可框选放大局部细节；切换至 **Live Spec** 观察实时频谱与立体声场；或打开 **Loudness** 计算响度、基频（$F_0$）与起音点（Onsets）时间线。
3. **多版本对比：** 在资源管理器中选中 **2–8 个单声道/立体声文件**，右键选择 **EAR Audio: Compare Files**。点击播放即可同步试听，配合单轨静音/聚焦控件快速进行试听与细节比对。

> [!NOTE]
> **快捷交互与支持格式：** 首次打开时内置引导将带你熟悉控件（随时点击工具栏的 `?` 重新查看）。在对比视图中，Ctrl/Cmd+拖拽 缩放时间轴，Shift+拖拽 缩放频率轴，**双击**重置视图；右键点击图表可切换布局与全屏模式。
> **支持格式：** `WAV` · `MP3` · `AAC` · `OGG` · `FLAC` · `OPUS` · `M4A` · `SPH`
> 📖 [完整用户指南](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/usage.md) · ⚙️ [配置项参考](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/configuration.md)

---

## 🎬 核心工作流

在同一工作区内完成全链路声学分析：用各向异性 WebGL2 时频谱图与波形排查瞬态细节，在联动时间轴上并行对比最多 **8 条轨道**并实时切换 AutoEq 耳机校准，同时通过 CQT 频谱、180° 极坐标声场与相位相关性监听立体声像。完整交互与工作流详见[用户指南](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/usage.md)。

### 覆盖全流程的声学检视工具

| 工作区模块 | 核心功能 |
| --- | --- |
| **🌊 STFT** | 检视高精度波形与 GPU 时频谱图；自由切换 `Linear`、`Log`、`Mel` 或 `Hybrid` 频率轴；支持多轨联动缩放与全屏细节排查。 |
| **📈 Live Spec** | 播放时实时观测 FFT/CQT 频谱、峰值保持（Peak Hold）、三种立体声矢量视图及分频段相位相关性。 |
| **🔊 Loudness** | 测量 `LUFS`、`LRA`、`PLR` 与 `True Peak`；在共享时间轴上同步追踪响度、基频（$F_0$）与起音点（Onsets）曲线。 |
| **✂️ Edit & Export** | 框选局部区域并导出为单文件或混音 WAV；支持自定义采样率、通道模式及 `PCM 8/16/24-bit` 或 `Float32` 位深。 |
| **🎧 Transport / Monitor** | 支持 `L / R / M / S` 通道监听、五频段独立 Solo 监听，内置 AutoEq 耳机校准配置检索与导入。 |

---

<a id="whats-new"></a>

<!-- release:zh:start -->
## v0.8.0 更新

- **Rust 离线 DSP 引擎（`ear-engine` 二进制 `EARB` Sidecar + 11 个 Crate + `ear-wasm`）。** 以常驻 Rust `ear-engine` 进程和 `EARB` 二进制 stdio 管道取代原有 Node.js Essentia/TS 离线热点链路（在 `vscode.dev` 浏览器环境或禁用时自动回退至 Essentia）。在 `darwin/arm64` 端到端实测中（`bench/rustBackendReport.json`）：多文件对比 STFT（30s）提速 **113.4×**（`740.6 ms → 6.53 ms`），序列 + 谐波分析（60s）提速 **43.8–45.7×**（`5,341 ms → 117.1 ms`），180s STFT 提速 **40.5×**（`2,581 ms → 63.7 ms`），F0 + 起音点提速 **21.9–31.9×**，首次 5s STFT 冷启动提速 **21.6×**（`133.1 ms → 6.16 ms`），对比实时频谱提速 **2.2–2.3×**。分块流式 STFT 将 300s 长音频峰值工作内存稳定在 `O(1)` **`~5.2–5.7 MB`**（对比整段 `277.0 MB` 降低约 **49×**），支持 `SIGKILL` 崩溃自动拉起（恢复误差 `0 dB`）且数值误差 `< 0.03 dB`。
- **独立原生 Rust macOS 监听应用（`EAR Monitor.app`）。** 新增纯 Rust（`#![forbid(unsafe_code)]`）原生 macOS 实时监听工作站（`apps/ear-macos-monitor/`），支持 CoreAudio / BlackHole 系统环回直监、无锁 `rtrb` 环形队列与 60 Hz 点阵像素硬件 UI。在 48 kHz / 128 frames 全链路实时回调实测均值仅 **`10.81 µs`**（p99 `14.54 µs`，占预算 **`0.41%`**）；完成 **100/100** 压测漏洞清零（`MAC-001`..`MAC-100`）；内置与扩展 1:1 对齐的独立 L/R/M/S 包络 Channel Stage、细粒 Sound Field 与连续相位相关曲线、原生设置面板（`Cmd+,`）、实时 AutoEq 频响编辑器（`Cmd+Shift+E`）以及 Apple HIG `824/1024` 规范图标。
- **单文件与多文件点阵视觉全面统一 + 细粒 Sound Field。** 将单文件与多文件对比视图统一至五级哑光工作室表面层级、三级硬件圆角与点阵示波器语言（消除对比视图侧边条杂乱感），Sound Field 升级为 **`100×50` / `96×96`** 高密度圆角微格，构建产物总 gzip 体积缩减 **`-17.3 KiB`**（最大 CSS 行数 `-48.2%`），全项目清零 `transition: all`，并通过 GPU `scaleX` 电平表消除对比视图空闲帧 DOM 变更。
- **TypeScript P0 离线性能修复与机械化 CI 门禁。** 针对 100 项离线性能审计完成多项 P0 即时优化（消除 IPC 双拷贝、SPHERE 二次解码、Ogg Opus 三次 CRC 扫描、冗余 EBU R128 遍历及导出 `Float32Array.from` 内存尖峰），并新增 `scripts/guards/` 与 Rust `ear-xtask` 门禁，自动化守护零注释、文件行数、循环嵌套深度、二进制 IPC、Crate DAG 与 Remote SSH 回放不变量。
<!-- release:zh:end -->

📜 [查看完整版本历史 (CHANGELOG)](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/CHANGELOG.md)

---

## 🏆 为什么选择 EAR？

在同时审阅多个音频结果时，你需要直观对比每个音源的频谱、声场与响度。以下是 EAR 与同类扩展的能力对比：

| 核心特性 | **EAR Audio Preview** | [audio-preview](https://marketplace.visualstudio.com/items?itemName=sukumo28.wav-preview) | [Audio Player](https://marketplace.visualstudio.com/items?itemName=huachao.audio-player) | [audioscope](https://marketplace.visualstudio.com/items?itemName=YongsooIm.audioscope) |
| :--- | :---: | :---: | :---: | :---: |
| **多轨同步对比与联动** | **✅ 8 轨并行 · 联动缩放** | 仅单文件 | 仅列表播放 | 双文件 A/B · 联动 |
| **时频谱图引擎 (STFT)** | **✅ WebGL2 · 各向异性渲染** | ✅ 基础视图 | 仅波形 | ✅ 基础视图 |
| **实时动态频谱仪** | **✅ FFT + CQT · 多轨叠加** | — | — | — |
| **立体声场与相位诊断**<br><sub>3 模式矢量示波器、分频段相位相关性、L/R 与 M/S 电平</sub> | **✅ 完整套件** | — | — | — |
| **响度测量与声学特征时间线**<br><sub>LUFS / LRA / 真峰值、基频 ($F_0$) 与起音点 (Onsets) 提取</sub> | **✅ 完整套件** | — | — | 仅 LUFS / 峰值 |
| **采样级对齐与客观残差度量**<br><sub>整数延迟与极性补偿、共享区 RMS 响度匹配、残差分析</sub> | **✅ 完整套件** | — | — | ✅ |
| **母带级监听路由矩阵**<br><sub>`L / R / M / S` 通道独立监听与五频段分频 Solo</sub> | **✅ 完整矩阵** | — | — | — |
| **参考级耳机频响校准**<br><sub>内置 AutoEq 数据库检索、配置导入与一键 Bypass</sub> | **✅ 内置 AutoEq** | — | — | — |
| **选区裁剪与多轨混音导出**<br><sub>支持重采样、多规格位深、混音并轨及写入耳机 EQ</sub> | **✅ 单轨 / 混音 / 写入 EQ** | 仅单文件选区 | — | 仅单文件选区 |
| **分析与监听链路分离**<br><sub>频段 Solo 或加载校准 EQ 不会影响底层客观测量数据</sub> | **✅ 独立 DSP 链路** | — | — | — |
| **一阶 Ambisonics 监听与原始声道视图**<br><sub>四声道文件手动 Stereo/Binaural 解码、WYZX/WXYZ 与 SN3D/N3D、原始通道图与 as-is 导出</sub> | **✅ FOA + 原样导出** | — | — | — |

✅ 支持 · — 对比版本未提供。详见 [版本与特性说明](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/comparison.zh-CN.md#能力对比)。

> **分析与监听分离：** 你可以将参考轨静音，同时在分析视图中保留其频谱曲线。通道切换、频段 Solo 和耳机 EQ 仅改变你的*听感*，不会影响底层的客观*测量数据*。应用“对齐（Align）”后，所有测量将自动基于对齐后的会话副本进行计算。

### ⚡ Rust 离线引擎性能实测倍率

v0.8.0 起，桌面端 Extension Host 离线分析默认由常驻纯 Rust `ear-engine` 进程通过二进制 `EARB` stdio 管道驱动（在 `vscode.dev` 或设置 `EAR_ENGINE_DISABLE=1` 时自动回退至 Essentia）。以下为 **`darwin/arm64`**（`Node v24.9.0`）上相对旧版 Node.js Essentia/TS 基线的端到端实测结果（[`bench/rustBackendReport.json`](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/bench/rustBackendReport.json)）：

| 实测场景 | 旧版 Essentia/TS（均值） | Rust `ear-engine`（均值） | 实测提速倍率 |
| :--- | ---: | ---: | ---: |
| **多文件对比 STFT（30s）**（`cmp_stft_30s`） | `740.62 ms` | `6.53 ms` | **快了 113.4×** |
| **多文件对比 STFT（10s）**（`cmp_stft_10s`） | `252.83 ms` | `3.09 ms` | **快了 81.8×** |
| **序列 + 谐波 Chroma/主旋律（30s / 60s）** | `2,695.13 / 5,341.15 ms` | `59.03 / 117.08 ms` | **快了 45.6–45.7×** |
| **单文件 STFT 时频谱图（180s）**（`stft_180s`） | `2,581.33 ms` | `63.67 ms` | **快了 40.5×** |
| **单文件 STFT 时频谱图（5s / 30s / 60s）** | `79.84 / 444.69 / 844.62 ms` | `2.64 / 11.52 / 24.70 ms` | **快了 30.2–38.6×** |
| **序列特征 F0 + 起音点（5s / 30s / 60s）** | `84.37 / 490.20 / 995.70 ms` | `3.85 / 16.88 / 31.26 ms` | **快了 21.9–31.9×** |
| **首次 5s STFT 冷启动**（含 Sidecar 拉起） | `133.05 ms` | `6.16 ms` | **快了 21.6×** |
| **多文件对比实时频谱（10s / 30s）**（切片窗口） | `0.97 / 0.83 ms` | `0.42 / 0.37 ms` | **快了 2.2–2.3×** |
| **分块流式 STFT 峰值内存（300s @ 48 kHz）** | `277.0 MB`（整段缓存） | `~5.2–5.7 MB`（`O(1)` 流式） | **峰值 RSS 降低约 49×** |

> *说明：以上数据在 Apple Silicon（`darwin/arm64`）上以旧版 Essentia/TS（`EAR_ENGINE_DISABLE=1`）为基线实测，实际倍率随硬件架构与音频时长略有差异；STFT 与对比分析最大数值误差 `< 0.03 dB`（中位 `≤ 0.00006 dB`），且支持 `SIGKILL` 崩溃自动恢复（误差 `0 dB`）。*

📊 [完整 Rust 后端性能测试报告](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/bench/RUST_BACKEND_BENCHMARK.md) · 🔬 [与 6 款音频插件的详细横评](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/comparison.zh-CN.md)

---

<a id="-macos-原生独立监听应用"></a>

## 🍎 macOS 原生独立监听应用（`EAR Monitor.app`）

想在 VS Code 之外直接监听系统声音、DAW 或浏览器音频？**EAR Monitor**（`apps/ear-macos-monitor/`）是一款纯 Rust（`#![forbid(unsafe_code)]`）编写的原生 macOS 实时音频监听工作站，与插件共享底层 DSP Crate 与黑曜石点阵硬件美学：

- **CoreAudio 与系统环回直监**：支持低延迟 CoreAudio 采集（麦克风、声卡或 **BlackHole** 虚拟环回监听系统/DAW 输出）、本地多格式音频直播（`WAV/FLAC/MP3/OGG/Opus/AAC/M4A/AIFF/SPH`）以及校准测试信号发生器。
- **母带级实时回调性能**：在 48 kHz / 128 frames 下运行全链路 HPF + LPF + 5 段 PEQ + 相位一致 LR4/AP2 五段分频 + 通道矩阵 + True-Peak 限幅，回调耗时均值仅 **`10.81 µs`**（p99 `14.54 µs`，占 `2,666.7 µs` 实时预算 **`0.41%`**），**100/100** 项压测漏洞已清零（[报告](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/apps/ear-macos-monitor/audit/MACOS_100_FIX_REPORT.md)）。
- **与插件 1:1 仪表对齐**：60 Hz 原生点阵界面，内置独立 L/R/M/S 包络 Channel Stage、细粒 Sound Field（`116×58` / `84×84` 圆角微格）+ 连续相位相关曲线、EBU R128 响度表、原生设置（`Cmd+,`）、实时 AutoEq 耳机校准编辑器（`Cmd+Shift+E`）以及 Apple HIG `824/1024` 规范图标。

### 下载或本地构建

- **GitHub Releases 下载**：前往 [Releases 页面](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/releases) 下载 `EAR-Monitor-v<version>-macos-arm64.zip`，解压后将 `EAR Monitor.app` 拖入 `/Applications`。*（当前为本地 ad-hoc 签名；首次启动请右键点击「打开」或在「隐私与安全性」中放行，并在使用 CoreAudio / BlackHole 采集时授予麦克风权限）。*
- **本地从源码构建**（macOS 12+，Rust 1.88+）：

```sh
./apps/ear-macos-monitor/scripts/bundle-macos-app.sh
open "apps/ear-macos-monitor/dist/EAR Monitor.app"
```

---

## 🔧 底层技术架构

### 🎨 保持瞬态清晰度的各向异性时频谱图

传统的双线性插值会模糊音频的起音瞬态。EAR 的 **WebGL2 渲染器**对时间轴与频率轴采取差异化处理：在时间轴上保持锐利边界以还原瞬态起音（Attacks），在频率轴上进行平滑插值以呈现细腻的谐波线条。配合自适应 FFT 窗长与多种窗函数，兼顾短促瞬态与持续基音的清晰度。

👉 [深入了解渲染器原理](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/blog/anisotropic-spectrogram-rendering.md)

### 🎹 契合人耳听感的频谱视图

支持在标准 FFT 分析与受 PAZ 启发的 **恒定 Q 变换（CQT）** 视图之间随时切换。CQT 模式提供变 Q 值频带、高解析度低频细节、可调频谱倾斜度（Tilt）与峰值保持，配合可配置的释放时间（Release），让动态音频的频谱变化清晰易读。

👉 [CQT 频谱仪设计手记](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/blog/cqt-spectrum-analyzer.md)

### ⏱️ 可逆的音频对齐

点击 **Align** 即可自动估算两个同采样率文件之间的整数样本延迟，确认后一键应用。算法默认在文件前 60 秒内搜索 `±2 秒` 的偏移窗口；应用后，回放、图表与导出均统一调用偏移后的会话副本，点击 **Reset** 即可随时还原至解码后的原始音频。（注：分数样本延迟与时钟漂移不在本功能处理范围内）。

👉 [对齐算法设计、边界案例与消融实验](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/blog/audio-alignment-dsp.md) · [使用说明](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/audio-alignment.md)

### 🧭 共享时间轴与原采样率独立分析

在多轨对比模式下，每条轨道均按其原始解码采样率独立计算，随后映射至统一的共享时间与频率坐标系，并采用统一的绝对 `dBFS` 色阶以便直接比对 STFT 能量。**音源分析**、**实时监听**与**音频导出**采用三条相互独立的 DSP 链路，调整监听方式不会影响客观测量结果；而应用时间对齐则会同步更新三条链路的会话音频源。

📚 [文档索引](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/README.md) · 🏗️ [系统架构](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/knowledge-base/architecture.md) · 🎛️ [音频 DSP 链路](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/knowledge-base/audio-dsp-chain.md) · 🔊 [实时监听实现](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/live-monitoring.md)

---

## 🗺️ 演进路线图

### ✅ 已发布

- [x] **基础架构：** 多格式 WASM 解码、WebGL2 时频谱图、立体声电平表与相位相关性。
- [x] **v0.2：** 四面板工作区、响度 / $F_0$ / 起音点时间线以及选区导出。
- [x] **v0.3：** 支持全局与工作区级别的 AutoEq 耳机频响校准。
- [x] **v0.4：** 类 PAZ 的 CQT 频谱分析与峰值保持。
- [x] **v0.5：** 各向异性时频谱图渲染与交互式新手引导。
- [x] **v0.6：** 8 文件并行播放、STFT 联动缩放与实时多源分析叠加。
- [x] **v0.6：** 独立文件响度/特征提取、共享监听控制面板与选区混音导出。
- [x] **v0.6：** 共享区域 RMS 匹配、同采样率残差测量及 WAV 导出可选写入耳机 EQ。
- [x] **v0.6：** 贯穿回放、分析与导出的可逆同采样率整数延迟对齐（含可选极性补偿）。
- [x] **v0.6.1：** 可选 Chroma 与主旋律时间线（[支持范围](doc/harmonic-analysis.md)）。
- [x] **v0.6.1：** 可选实时频谱质心、展宽和 85% 滚降频率（[说明](doc/live-monitoring.md)）。
- [x] **v0.6.1：** A/B/C 计权 RMS 的 dBFS 估计（[测量边界](doc/frequency-weighted-rms.md)）。
- [x] **v0.6.1：** F0、起音点与谐波分析的后台 Worker（[说明](doc/background-analysis.md)）。
- [x] **v0.7.0：** 四声道文件手动开启一阶 Ambisonics 监听，支持 Stereo/Binaural 解码、声道顺序与归一化（[说明](doc/foa-monitor.md)）。
- [x] **v0.7.0：** Waveform/STFT/编辑视图展示原始多声道，WAV 按原通道顺序原样导出（[说明](doc/raw-source-views.md)）。
- [x] **v0.7.0：** 离线分析使用选中解码结果，并改进重载、对比加载与宿主确认导出流程的可靠性。
- [x] **v0.7.1：** 五套低饱和度工作室配色主题、直操式极坐标声场与五段分频监听、全画布 Curve Correction、统一的点阵对比与双栏导出控制台、自适应像素涟漪加载及默认 Hybrid 频标。
- [x] **v0.8.0：** 11-Crate 纯 Rust 离线 DSP 引擎（`ear-engine` 二进制 `EARB` Sidecar，对比 STFT 最高提速 **113×** 与 `O(1)` 分块流式）、独立原生 Rust macOS 监听应用（`EAR Monitor.app`）、单/多文件统一黑曜石点阵视觉与细粒 Sound Field、TS P0 性能优化及机械化 CI 门禁。

📋 [版本历史](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/CHANGELOG.md) · 💡 [提交功能建议](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/issues)

---

## 💻 开发与贡献

仅需几步即可在本地启动开发环境：

```sh
git clone https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview.git
cd EAR-Audio-Preview
npm ci
npm run webpack-dev
```

按 F5 启动扩展开发宿主（Extension Development Host），随后打开任意音频文件即可调试。运行 `npm run ci` 可执行代码检查与打包验证，运行 `npm run vsix` 可构建可安装的 `.vsix` 扩展包。

欢迎提交 Bug 报告、功能建议与 Pull Request！

🐛 [提交 Issue](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/issues) · 🛠️ [开发与发布指南](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/development.md) · 🧪 [测试架构与指南](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/doc/testing.md)

---

## 📜 致谢与开源协议

由 **[Eps Acoustic Revolution Lab](https://github.com/Eps-Acoustic-Revolution-Lab)** 研发，基于 [sukumo28/vscode-audio-preview](https://github.com/sukumo28/vscode-audio-preview) 的 Custom Editor 架构演进构建。

**相关项目：** FOA 双耳监听使用了源自 [jinnsjj/pano-player](https://github.com/jinnsjj/pano-player) 的 Omnitone 1.3.0 脚本（VS Code 中的全景视频与空间音频播放器，带实时 FOA PowerMap 覆盖层，MIT 协议）。感谢该项目提供 CSP 兼容构建，详见 [third-party/omnitone/NOTICE.md](third-party/omnitone/NOTICE.md)。

**核心依赖库：**

`Rust (realfft / rustfft / symphonia / rayon / cpal / egui)` · `Ooura` · `Essentia.js` · `twgl.js` · `wasm-audio-decoders` · `loudness-worklet` · `ebur128-wasm`

本项目基于 **[MIT 协议](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/LICENSE)** 开源，第三方依赖库各自保留其原有开源协议。

## 独立可视化模块 SDK

在自己的应用中接入 EAR 的实时频谱、声场、相关性、电平表和描述符。SDK 与扩展共用这些渲染器，不包含扩展的播放器、主题选择器或导出界面。实验包独立版本为 **0.1.0**，尚未公开发布到 npm。本地安装和可运行示例见 [SDK 接入指南](packages/README.md)。

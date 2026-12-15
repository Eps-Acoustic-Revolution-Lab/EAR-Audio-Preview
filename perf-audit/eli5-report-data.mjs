export const eli5Sections = [
  {
    id: "sec-memory",
    num: "01",
    tag: "内存倍增与 IPC 传输",
    title: "大文件为什么越开越卡？一份音频被反复复印了 5–7 份",
    tldr: "现在打开音频像搬家时把整栋楼复制 6 份再一箱箱搬过走廊；Rust 改成文件留在原地按需切小块，前端只拿屏幕看得到的那一小片。",
    img: "./assets/diag_01_memory_ipc.jpg",
    imgAlt: "内存拷贝与 EARB 流式传输机制对比图",
    anchors: [
      "src/audioPreviewEditor.ts:49-72 (AudioPreviewDocument.readFile 全量常驻 _documentData)",
      "src/audioPreviewEditor.ts:409-421 (dd.slice 再套 new Uint8Array 双拷贝)",
      "src/webview/components/webview/webview.ts:734-742 (Float32Array.from 全量再拷贝)",
      "src/comparison/comparisonHost.ts:362-403 (多轨对比每轨整文件常驻)"
    ],
    restatement: [
      "现状路径：磁盘文件先经 fs.readFile 整份驻留在 Node Extension Host 的 AudioPreviewDocument._documentData；每次传 3 MB 分块给 Webview 时，dd.slice() 又外包一层 new Uint8Array() 形成双拷贝；Webview 拼回完整 Uint8Array 后解码成 PCM，再经 Float32Array.from() 复制进 AudioBuffer 与分析 Worker，且 retainContextWhenHidden: true 让切走的标签页继续占内存。",
      "Rust 路径：本地或 Remote SSH 侧的 ear-engine Sidecar 直接 mmap / symphonia 流式 seek 读盘，配合有界 LRU 缓存，只通过紧凑二进制帧 EARB 向 Webview 发送波形 LOD 峰值、当前视口 STFT 瓦片和播放分片。"
    ],
    problem: [
      "实测 50 MB 双拷贝比单拷贝慢 2.72x（5.25 ms / +78.1 MB RSS vs 1.93 ms / +21.6 MB RSS，PERF-001）。",
      "实测 300s 立体声 Float32Array.from() 拷贝比 TypedArray.slice 慢 1.78x，RSS 暴涨 +214 MB（PERF-006）。",
      "多轨对比最多 8 轨叠加 + 隐藏标签不释放，100 MB 音频常膨胀到 500 MB–1 GB+（PERF-002/003）。"
    ],
    rustFix: [
      "ear-engine（原生 Sidecar）按需流式解码与 seek，Node 侧不再持有 _documentData 全量字节。",
      "波形概览由 Rust 预先生成多级 LOD 金字塔（几十 KB），频谱按视口切瓦片传二进制 EARB 帧。",
      "单份有界 LRU（默认 64 MiB）统一管缓存，关闭标签立即 Drop 归还操作系统内存。"
    ],
    gain: "大文件峰值内存（Phase 2 Sidecar）：预计下降 60%–85%（由与文件时长线性正比变为近常量 + 播放缓冲）；IPC 拷贝耗时预计下降 70%–90%。",
    caveat: "若仅停留在 Phase 1（纯 WASM），浏览器仍需接收文件数据，内存降幅保守仅 30%–50%；且其中双拷贝（PERF-001）与 Float32Array.from（PERF-006）其实先改几行 TS 就能立减一半开销。"
  },
  {
    id: "sec-stft",
    num: "02",
    tag: "STFT / 序列特征 / 谐波分析",
    title: "Essentia WASM 为什么比纯 JS 还慢 6 倍？过桥费比干活还贵",
    tldr: "现在每一帧都要在 JS 和 WASM 之间反复打包、拆包、手动释放 3–6 次；Rust 把整段循环放进同一侧内存里复用缓冲区一口气算完。",
    img: "./assets/diag_02_essentia_stft.jpg",
    imgAlt: "Essentia 每帧跨界开销与 Rust 零分配管线对比图",
    anchors: [
      "src/shared/stftEssentiaCompute.ts:80-95 (每帧 arrayToVector / Windowing / Spectrum / vectorToArray / free)",
      "src/shared/sequenceFeatureCompute.ts:126-193 (YIN-FFT + Flux 每帧 4 次跨界)",
      "src/shared/harmonicFeatureCompute.ts:142-260 (整段未分块 Melodia + 每帧 6 次跨界)",
      "src/webview/services/analyzeService.ts (Ooura 路径每帧新分配数组 + 稠密 Mel 矩阵)"
    ],
    restatement: [
      "现状路径：JS 外层循环遍历每一帧，每帧把 Float32Array 拷贝成 Embind Vector，调用 Essentia 的 Windowing()（每帧重算窗权重）和 Spectrum()，再拷回 JS Float32Array 并手动 free；Emscripten 堆只涨不还。谐波分析还会整段未分块阻塞 4.78 秒。",
      "Rust 路径：外部只跨界调用 1 次；内部用预计算窗函数 LUT、线程局部 ScratchArena（零每帧堆分配）、realfft SIMD128/AVX2/NEON 与 Rayon 多核并行算完，一次性返回扁平 dB 瓦片或特征曲线。"
    ],
    problem: [
      "实测 60s STFT（W=4096, H=1024）：Essentia 耗时 880.29 ms（+43.8 MB RSS），比同输入纯 JS Ooura（145.40 ms）慢 6.05x（PERF-025/026）。",
      "实测 60s 谐波分析（HPCP + Melodia）：耗时 4,779.43 ms（较 5s 放大 11.85x，PERF-041/042）。",
      "实测 60s 序列特征（F0 + Onset）：耗时 1,000.81 ms，分配 15.9 MB（PERF-045）。",
      "实测 30s Ooura Mel 频谱比线性频谱慢 1.62x（稠密零矩阵乘法，PERF-033）。"
    ],
    rustFix: [
      "crates/ear-dsp 统一采用 realfft + rustfft 淘汰 4 套重复 FFT，预计算窗 LUT 与稀疏 Mel 三角区间。",
      "crates/ear-core::arena 提供线程局部 ScratchArena，STFT/F0/Onset/HPCP 全程零每帧堆分配。",
      "Native Sidecar 用 Rayon 按时间列多核并行；Web 端编译为单一 ear-wasm 池化 Worker（支持取消）。"
    ],
    gain: "相对当前 Essentia WASM：Native Sidecar 预计提速 8x–20x，WASM 预计提速 4x–8x。但客观对照当前纯 JS Ooura（145 ms）：Native 多核预计提速 2.5x–6x，单线程 WASM SIMD 预计仅 1.3x–2.5x。",
    caveat: "PitchMelodia 与 HPCP 属于复杂音乐信息检索算法，纯 Rust 重写存在数值微差风险，必须用现有黄金测试集对齐阈值；且 WebGL2 纹理上传与浏览器帧率上限不由 Rust 决定。"
  },
  {
    id: "sec-loudness",
    num: "03",
    tag: "响度扫描与 6 路解码碎片",
    title: "响度被主线程重复扫 3 遍，解码器拼了 6 套各管各的",
    tldr: "同一首歌在主线程里算完单声道左、单声道右又算立体声，Ogg Opus 还把全文件 CRC 校验跑三遍；Rust 统一成单流解码 + 单遍响度引擎。",
    img: "./assets/diag_03_loudness_decoders.jpg",
    imgAlt: "碎片化解码器与三遍响度扫描对比图",
    anchors: [
      "src/webview/services/loudnessService.ts:290-310, 407-414 (UI 线程冗余三遍 ebur128 扫描)",
      "src/webview/components/figureInteraction/figureInteractionComponent.ts:331-363 (悬停每帧同步跑三遍 WASM)",
      "src/webview/decoders/decoderFactory.ts:22-26 & sphereDecoder.ts:176-187 (SPHERE 同步解码 2 次 + 逐字节幂运算)",
      "src/webview/decoders/wasmDecoder.ts:39-56 (Ogg Opus 全文件跑 3 遍 CRC-32)"
    ],
    restatement: [
      "现状路径：decoderFactory.ts 拼了 6 套解码路径（mpg123、flac、ogg-vorbis、ogg-opus 三遍 CRC、aac、sphereDecoder 双次同步解码）；响度服务在 OfflineAudioContext 跑完后，又在 UI 主线程对同一 PCM 同步跑 Mono L、Mono R、Stereo LR 三遍 ebur128-wasm，悬停读数也每帧同步跑三遍。",
      "Rust 路径：crates/ear-codecs 用 symphonia + Opus + 纯 Rust sphere.rs 统一流式单遍解码与单遍 CRC；crates/ear-analysis::loudness 用流式 ebur128 在后台一次遍历同时产出 LUFS-M/S/I、LRA 和 4x True Peak。"
    ],
    problem: [
      "实测 300s 立体声冗余三遍 ebur128：耗时 2,038.94 ms、RSS +175.78 MB；60s 为纯立体声单遍的 2.16x（PERF-053/054）。",
      "实测悬停读数 60 帧耗时 162.45 ms（每帧鼠标移动卡住 UI 2.71 ms，PERF-057）。",
      "实测 10 MB Ogg Opus 三遍 CRC 耗时 64.55 ms vs 单遍 21.39 ms（慢 3.02x，PERF-016）。",
      "实测 30s 4ch 32-bit SPHERE 单次 157.82 ms，打开被同步解码 2 次即冻结 UI ~316 ms（PERF-013/014）。"
    ],
    rustFix: [
      "crates/ear-codecs 统一管理全部 8 种格式解析与流式 seek，彻底移除 4 个第三方 WASM 解码器与 Aurora/AAC JS。",
      "crates/ear-analysis::loudness 后台单遍流式扫描，同时给出各声道与立体声 True Peak、LUFS 曲线与 LRA，内存恒定在几十 MB。",
      "悬停读数直接查预计算块级峰值缓存或异步节流查询，不再阻塞 mousemove。"
    ],
    gain: "离线响度总耗时预计下降 60%–85%（单遍算法去重占 ~2x，脱离 OfflineAudioContext + 原生 SIMD 再贡献 ~2–3x）；SPHERE 解码预计提速 10x–20x（去掉双解码 + 移位替代 2**(i*8)）；Ogg CRC 直接提速 ~3x。",
    caveat: "symphonia 对极少数非标 M4A/AAC 变体或损坏头的容错可能与浏览器原生 decodeAudioData 存在差异，需保留 codec-compatibility 全套回归夹具并在 Web 端保留兜底策略。"
  },
  {
    id: "sec-export",
    num: "04",
    tag: "WAV 导出与多轨对比对齐",
    title: "导出衰减靠 JS 回调跑 576 万次，对比对齐每 26 万点强行睡觉",
    tldr: "导出时把整首歌一次性塞进大数组再逐样本回调，对齐缓冲又强行频繁 setTimeout(0) 空等；Rust 用分块流式量化和后台多核消除主线程卡顿。",
    img: "./assets/diag_04_export_comparison.jpg",
    imgAlt: "导出阻塞与对比对齐瓶颈对比图",
    anchors: [
      "src/webview/services/wavExportFormat.ts:148-154 (Float32Array.from(ch, v => v * gain))",
      "src/webview/encoder.ts:58-115 (UI 线程整文件 ArrayBuffer + 逐样本 DataView 写入)",
      "src/webview/comparison/alignmentClient.ts:146-163 (每 262k 样本强制 setTimeout(0))",
      "src/shared/audioAlignment.ts:106-144, 360-415 (3 遍残差扫描 + 重复构建 193-tap 核 + 第 4 套 FFT)"
    ],
    restatement: [
      "现状路径：过载保护导出用 Float32Array.from 带回调做增益缩放，随后 encoder.ts 在 UI 主线程一次性申请整文件 ArrayBuffer 并逐样本 DataView 写入；多轨对齐在复制缓冲时每 262k 样本强制让出事件循环，残差计算重复读内存 3 遍。",
      "Rust 路径：crates/ear-export 在后台分块原地 SIMD 增益并直接流式写盘（零 UI 阻塞、极小峰值内存）；crates/ear-analysis::alignment 复用统一 realfft 做 GCC-PHAT、单遍融合算残差、直接切片位移。"
    ],
    problem: [
      "实测 60s 立体声过载衰减导出：403.26 ms、堆峰 379.63 MB、RSS +157.72 MB（PERF-077）。",
      "实测 300s 立体声 16/24-bit WAV 编码：176.32 ms / 143.19 ms，RSS +164.81 MB，全程卡住 UI 线程（PERF-078/079）。",
      "实测 60s 对齐缓冲强制让出：26.73 ms vs 直接拷贝 0.89 ms（慢 29.92x，PERF-082）。",
      "实测 300s 残差 3 遍扫描耗时 65.64 ms（8,640 万次读取，PERF-064）；10s 对比 Essentia STFT 瓦片 133.37 ms（PERF-069）。"
    ],
    rustFix: [
      "crates/ear-export 分块（例如 64 KB/块）原地 SIMD 缩放与 16/24/32f 量化，Sidecar 模式直接流式写目标文件，无需回传整包 ArrayBuffer。",
      "crates/ear-analysis::alignment 合并为单遍残差与统一 realfft GCC-PHAT，长音频大延迟搜索放进 Rayon 后台线程。"
    ],
    gain: "过载衰减 + WAV 编码预计提速 6x–15x，导出峰值内存下降 80%–95%（流式写盘）；对齐计算预计提速 3x–6x，且 UI 线程卡顿归零。",
    caveat: "实话实说：PERF-077（改成普通 for 循环）和 PERF-082（去掉无谓 setTimeout(0)）在 TypeScript 里花 10 分钟就能拿到 10x–29x 收益；Rust 在这里的真正不可替代价值是「后台流式写盘不撑爆 Webview 内存」。"
  },
  {
    id: "sec-arch",
    num: "05",
    tag: "双目标架构与 Remote SSH 硬边界",
    title: "Rust 管重计算与磁盘，但播放和界面必须留在 Webview TS",
    tldr: "一套纯 Rust 算力内核同时编译给桌面 Sidecar 和浏览器 WASM；但绝不能把声卡播放搬进远端后端，否则 Remote SSH 直接没声音。",
    img: "./assets/diag_05_rust_architecture.jpg",
    imgAlt: "Rust 双目标架构与 Remote SSH 边界拓扑图",
    anchors: [
      "rust/crates/ear-core -> ear-protocol / ear-dsp / ear-codecs -> ear-spatial / ear-export / ear-analysis",
      "rust/crates/ear-engine (本地/Remote SSH Sidecar) + rust/crates/ear-wasm (Web/vscode.dev 回退)",
      "src/webview/services/playerService.ts (Web Audio 实时播放与监听图必须留在客户端)",
      "src/extensionHost/analysisTaskQueue.ts & stftWorkerClient.ts (替换全局串行锁与每次重建 Worker)"
    ],
    restatement: [
      "顶部纯 Rust 三层无环核心（Layer 0–2）不含任何 OS 或浏览器依赖，保证原生与 WASM 数值比特一致。",
      "左下 Extension Host 侧（本地或 Remote SSH 服务器）紧贴磁盘运行 ear-engine Native Sidecar，负责 mmap、Rayon 并行与 LRU 缓存；右下客户端 Webview 保留极薄 TS UI、本地 Web Audio 实时播放图（保证 Remote SSH 本地出声）以及一个常驻池化 ear-wasm Worker（供 vscode.dev 与纯网页回退）。"
    ],
    problem: [
      "当前 AnalysisTaskQueue 全局串行锁把所有标签页的 Host 分析堵在单线程 Node 上（PERF-095）。",
      "StftWorkerClient / SequenceWorkerClient 每次分析都重拉多 MB WASM、重编译 Essentia、跑完销毁（PERF-096/097）。",
      "4 套互不兼容的消息协议 + 6 个 webpack 入口导致维护与取消语义割裂。"
    ],
    rustFix: [
      "统一 JobId + AtomicBool 抢占式取消（每 <=2 ms 协作检查），消除旧任务拖死新缩放。",
      "Sidecar 独立进程崩溃隔离：极端畸形文件只会重启子进程，绝不拖崩 VS Code Extension Host。",
      "Web 端改为单池化常驻 ear-wasm Worker，避免每次请求重复下载/编译 WASM。"
    ],
    gain: "交互缩放响应稳定性显著提升（零 Worker 冷启动抖动、秒级取消）；崩溃隔离与跨标签并发吞吐提升 2x–4x（取决于 CPU 核数）。",
    caveat: "引入 Native Sidecar 会带来真实工程代价：VS Code Marketplace 需维护 4–5 套平台二进制（macOS arm64/x64、Linux x64/arm64、Windows x64）的 CI 构建与签名，且 Remote SSH 远端与客户端版本需同步。"
  },
  {
    id: "sec-governance",
    num: "06",
    tag: "代码库结构治理与 4 项硬约束",
    title: "不只换语言：194 个文件拆小、展平循环、清零注释并上 CI 机械门禁",
    tldr: "如果把 2,400 行巨石文件原样翻译成 Rust，照样难维护；先把架构边界、文件行数、循环深度和零注释焊进 CI 门禁，再分阶段迁移。",
    img: "./assets/diag_06_codebase_constraints.jpg",
    imgAlt: "代码库债务与机械门禁治理对比图",
    anchors: [
      "src/webview/comparison/comparisonApp.ts (2,398L, L1813 存在 4 层循环嵌套硬违规)",
      "src/webview/services/playerService.ts (1,881L, 382 行注释) & liveMonitoringBarComponent.ts (1,798L, 构造函数 1,553L)",
      "src/webview/services/analyzeSettingsService.ts (1,543L, 189 成员, fan-in 26) & webview.ts (1,450L, fan-out 46)",
      "4 处跨层泄漏 (sdk <-> webview/components, webview/utils -> components 等) + 3,134 行注释 + 23 处 eslint-disable"
    ],
    restatement: [
      "左侧现状基线（194 个非测试 .ts 文件、53,783 行）：11 个文件超 1,000 行占总代码 30%，1 处 4 层嵌套循环 + 16 处 3 层边界循环，3,134 行注释 + 23 处 eslint-disable，4 处跨层依赖泄漏与 4 套重复 FFT。",
      "右侧目标治理：通过 ear-xtask（Rust）与 ESLint/AST 脚本（TS）机械执行硬门禁——单文件 <=1,000 行（目标 150–450 行）、循环嵌套 <=3 层（目标 <=2 层）、0 注释与 0 eslint-disable（用 Newtype/Enum/自描述命名替代）、严格无环 DAG。"
    ],
    problem: [
      "19 个 >=700 行大文件集中了 42.2% 代码量，任意改动牵一发动全身。",
      "4 套重复 FFT（ooura / essentia / alignmentFft / sdk/core）与 6 套解码器让性能修补无法一次生效。",
      "依赖人工评审防退化不可持续，新写代码极易重新长出巨石函数与深层循环。"
    ],
    rustFix: [
      "Phase 0 先立机械门禁（check-file-lines / check-loop-depth / check-zero-comments / check-crate-dag + dependency-cruiser），旧债用棘轮名单只减不增。",
      "54 个纯算法文件进 Rust 核心 crate，4 个调度文件进 Sidecar，21 个碎片胶水直接退役，19 个超大 TS 文件按职责拆为 150–450 行原子模块。"
    ],
    gain: "打包入口从 6 个减至 3 个，彻底移除 essentia.js / ooura / ebur128-wasm / 4 个 WASM 解码器与死代码 decoder.cpp；研发回归排查范围缩小至单职责小文件。",
    caveat: "「零代码注释」对命名、类型设计（Newtype/Enum）与外部文档同步（doc/dsp-spec.md）要求更高；若一刀切删注释却不把隐含单位/数学边界编码进类型，反而会降低可读性，必须配 Phase 3 类型重构同步完成。"
  }
];

export const eli5DomainMatrix = [
  {
    domain: "1. IPC & Memory",
    count: "12 项 (8 P0)",
    baseline: "50MB 双拷贝慢 2.72x；300s 拷贝 RSS +214 MB；整文件多份常驻",
    rustAction: "ear-engine mmap/流式读盘 + EARB 二进制瓦片 + 有界 LRU",
    estWasm: "内存 -30% ~ -50%",
    estNative: "内存 -60% ~ -85% / IPC -70% ~ -90%",
    confidence: "高（基于内存拷贝次数消除）"
  },
  {
    domain: "2. Decoders",
    count: "12 项 (3 P0)",
    baseline: "SPHERE 双解码 ~316 ms；Ogg Opus 3x CRC 慢 3.02x；6 套解码碎片",
    rustAction: "ear-codecs（symphonia + Opus + sphere.rs）统一单遍流式",
    estWasm: "速度 2x ~ 5x（SPHERE 10x+）",
    estNative: "速度 3x ~ 10x（SPHERE 15x+）",
    confidence: "高（消除重复遍历与幂运算）"
  },
  {
    domain: "3. STFT & Spectrogram",
    count: "16 项 (9 P0)",
    baseline: "60s Essentia 880 ms（比 Ooura 慢 6.05x）；Ooura Mel 慢 1.62x",
    rustAction: "ear-dsp realfft + 窗 LUT + ScratchArena + 稀疏 Mel + Rayon",
    estWasm: "比 Essentia 4x ~ 8x / 比 Ooura 1.3x ~ 2.5x",
    estNative: "比 Essentia 8x ~ 20x / 比 Ooura 2.5x ~ 6x",
    confidence: "高（实测已暴露 6x 跨界损耗）"
  },
  {
    domain: "4. Sequence & Harmonic",
    count: "12 项 (4 P0)",
    baseline: "60s 谐波 4,779 ms（11.85x 放大）；60s F0/Onset 1,001 ms",
    rustAction: "ear-analysis 纯 Rust YIN/Flux/HPCP/Melodia 分块流式并行",
    estWasm: "速度 3x ~ 6x",
    estNative: "速度 6x ~ 15x（多核）",
    confidence: "中（需先完成算法数值对齐验证）"
  },
  {
    domain: "5. Loudness & True Peak",
    count: "11 项 (4 P0)",
    baseline: "300s 冗余三遍 2,039 ms / +176 MB；悬停 2.71 ms/帧卡 UI",
    rustAction: "ear-analysis::loudness 后台单遍流式 ebur128 + 块峰值缓存",
    estWasm: "速度 2.5x ~ 5x / 悬停 ~0 ms",
    estNative: "速度 4x ~ 10x / 内存恒定",
    confidence: "高（去重本身即省 >2x）"
  },
  {
    domain: "6. Comparison & Alignment",
    count: "13 项 (5 P0)",
    baseline: "对齐缓冲强制让出慢 29.9x；300s 残差 3 遍 65.6 ms；Essentia 瓦片 133 ms",
    rustAction: "ear-analysis::alignment 统一 realfft GCC-PHAT + 单遍融合残差",
    estWasm: "速度 2x ~ 5x（缓冲拷贝 20x+）",
    estNative: "速度 4x ~ 10x（多轨并行）",
    confidence: "高"
  },
  {
    domain: "7. FOA & Export",
    count: "10 项 (7 P0)",
    baseline: "60s 衰减导出 403 ms / 380 MB 峰；300s WAV24 143 ms / +165 MB",
    rustAction: "ear-export 分块原地 SIMD 缩放量化 + Sidecar 流式写盘",
    estWasm: "速度 5x ~ 10x / 零主线程卡顿",
    estNative: "速度 6x ~ 15x / 峰值内存 -80% ~ -95%",
    confidence: "高"
  },
  {
    domain: "8. Offline DSP Math",
    count: "8 项 (0 P0)",
    baseline: "CQT/B-Spline/Akima/加权 RMS（A 加权比 Z 慢 3.26x）/重复 FFT",
    rustAction: "ear-dsp 复用 scratch 与 SIMD 核，供单文件/对比/SDK 共用",
    estWasm: "速度 1.5x ~ 3x（局部收益温和）",
    estNative: "速度 2x ~ 5x（非首要大瓶颈）",
    confidence: "中（原本绝对耗时较小）"
  },
  {
    domain: "9. Worker & Lifecycle",
    count: "6 项 (4 P0)",
    baseline: "全局串行锁 + 每次请求冷启/重编译多 MB WASM + 取消割裂",
    rustAction: "统一 JobId 取消 + Sidecar 进程隔离 + 单池化常驻 ear-wasm Worker",
    estWasm: "冷启动抖动清零 / 取消延迟 <5 ms",
    estNative: "多标签并发 + 进程崩溃零波及 Host",
    confidence: "高（架构机制决定）"
  }
];

export const eli5QuickWins = [
  { id: "PERF-082", what: "alignmentClient.ts 去掉每 262k 样本的强制 setTimeout(0)", gain: "实测立省 29.9x（26.73ms -> 0.89ms）" },
  { id: "PERF-077", what: "wavExportFormat.ts 用普通 for 循环替代 Float32Array.from 回调", gain: "预计立省 10x–20x 与 ~78 MiB 临时分配" },
  { id: "PERF-001", what: "audioPreviewEditor.ts 去掉 dd.slice() 外层多余的 new Uint8Array()", gain: "实测立省 2.72x 与 ~56 MB RSS" },
  { id: "PERF-014", what: "decoderFactory.ts / webview.ts 去掉 SPHERE 文件的第二次重复解码", gain: "实测立省 2.0x（少卡 UI 158ms）" },
  { id: "PERF-016", what: "wasmDecoder.ts 合并 Ogg Opus 重复的 3 遍全文件 CRC-32 校验", gain: "实测立省 3.02x（64.55ms -> 21.39ms）" },
  { id: "PERF-053/054", what: "loudnessService.ts 去掉 UI 线程冗余三遍 True Peak 扫描", gain: "实测 300s 立省 ~2 秒主线程卡顿与 +176 MB RSS" }
];

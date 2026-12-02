# Documentation / 文档导航

[English overview](../README.md) · [中文概览](../README.zh-CN.md)

## Use EAR / 使用

- [User guide / 使用手册](usage.md)
- [Alignment usage and limits / 对齐用法与限制](audio-alignment.md)
- [Settings / 设置](configuration.md)
- [Live monitoring / 实时监听](live-monitoring.md)
- [FOA monitoring / 一阶 Ambisonics 监听](foa-monitor.md)
- [Raw multichannel views / 原始多声道视图](raw-source-views.md)
- [Background analysis / 离线分析](background-analysis.md)

## Release and comparisons / 发布与对比

- [v0.7.1 bilingual highlights / 双语更新摘要](releases/0.7.1.md)
- [v0.7.0 bilingual highlights / 双语更新摘要](releases/0.7.0.md)
- [v0.6.1 bilingual highlights / 双语更新摘要](releases/0.6.1.md)
- [v0.6.0 bilingual highlights / 双语更新摘要](releases/0.6.0.md)
- [Changelog / 更新历史](../CHANGELOG.md)
- [Extension comparison](comparison.md) · [插件能力与性能对比](comparison.zh-CN.md)

## Technical articles / 技术博客

[Blog index / 博客目录](blog/README.md) collects bilingual articles on alignment, CQT and spectrogram rendering. Product instructions stay in the user guide; historical experiments retain their input and validation boundaries.

[博客目录](blog/README.md)收录对齐、CQT 和频谱图渲染的中英文技术文章；操作说明放在使用手册，历史实验保留其输入条件与验证边界。

## Development / 开发

- [Development and release / 开发与发布流程](development.md)
- [Testing / 测试分组与验证](testing.md)
- [Architecture / 架构](knowledge-base/architecture.md)
- [Audio DSP / 音频处理](knowledge-base/audio-dsp-chain.md)
- [Module map / 模块目录](knowledge-base/module-map.md)
- [Package audit / 安装包审计](package-audit.md)

`metrics/` contains recorded verification results, not fresh measurements of every later revision. `releases/` is the canonical source for README release highlights. The complete pinned research snapshot is included under `research/audio-alignment/`; see [access instructions](blog/audio-alignment-research.md).

`metrics/` 保存历史验证结果，不表示之后每次修改都重新实测；`releases/` 是 README 更新摘要的统一来源。完整研究快照保存在 `research/audio-alignment/`，参见[获取说明](blog/audio-alignment-research.md)。

## Related projects / 相关项目

[jinnsjj/pano-player](https://github.com/jinnsjj/pano-player) — panoramic video and spatial audio player for VS Code with live FOA PowerMap overlays; source of the vendored Omnitone 1.3.0 script used by FOA binaural monitoring. See the [Omnitone provenance notice](../third-party/omnitone/NOTICE.md).

[jinnsjj/pano-player](https://github.com/jinnsjj/pano-player) 是 VS Code 中的全景视频与空间音频播放器，提供实时 FOA PowerMap 覆盖层；本项目 FOA 双耳监听所用的 Omnitone 1.3.0 脚本即来自该项目。参见 [Omnitone 来源声明](../third-party/omnitone/NOTICE.md)。

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  eli5Sections,
  eli5DomainMatrix,
  eli5QuickWins,
} from "./eli5-report-data.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const issuesPath = path.join(here, "issues.json");
const resultsPath = path.join(here, "results.json");
const reportDir = path.join(here, "report");
const outHtmlPath = path.join(reportDir, "ear-rust-eli5-report.html");

const issues = JSON.parse(fs.readFileSync(issuesPath, "utf8"));
const results = JSON.parse(fs.readFileSync(resultsPath, "utf8"));

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildStyles() {
  return `
  :root {
    --bg: #080e1a;
    --bg-card: #0f172a;
    --bg-soft: #141f38;
    --border: #233252;
    --text: #e2e8f0;
    --muted: #94a3b8;
    --cyan: #38bdf8;
    --emerald: #34d399;
    --amber: #fbbf24;
    --rose: #fb7185;
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    line-height: 1.6;
  }
  a { color: var(--cyan); text-decoration: none; }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.86em;
    background: rgba(56, 189, 248, 0.1);
    color: #bae6fd;
    padding: 0.1em 0.4em;
    border-radius: 5px;
  }
  .topbar {
    position: sticky;
    top: 0;
    z-index: 40;
    background: rgba(8, 14, 26, 0.92);
    backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--border);
    padding: 10px 24px;
    display: flex;
    gap: 14px;
    align-items: center;
    flex-wrap: wrap;
    font-size: 13px;
  }
  .topbar strong { color: #fff; margin-right: 8px; }
  .topbar a { color: var(--muted); padding: 4px 8px; border-radius: 6px; transition: 0.15s; }
  .topbar a:hover { color: #fff; background: var(--bg-soft); }
  .container { max-width: 1240px; margin: 0 auto; padding: 36px 24px 96px; }
  .hero {
    border: 1px solid var(--border);
    background: linear-gradient(135deg, #0d1629 0%, #111f3d 100%);
    border-radius: 18px;
    padding: 34px 36px;
    margin-bottom: 36px;
  }
  .hero-eyebrow { font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--cyan); margin-bottom: 8px; }
  .hero h1 { margin: 0 0 12px; font-size: clamp(24px, 3.2vw, 36px); line-height: 1.25; color: #fff; }
  .hero-lead { margin: 0 0 24px; color: #cbd5e1; font-size: 16px; max-width: 920px; }
  .kpi-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; }
  .kpi { background: rgba(8, 14, 26, 0.65); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; }
  .kpi-val { font-size: 26px; font-weight: 700; color: #fff; margin-bottom: 4px; }
  .kpi-val.cyan { color: var(--cyan); }
  .kpi-val.amber { color: var(--amber); }
  .kpi-val.emerald { color: var(--emerald); }
  .kpi-val.rose { color: var(--rose); }
  .kpi-sub { font-size: 13px; color: var(--muted); }
  .verdict-banner {
    margin-top: 20px;
    padding: 14px 18px;
    border-radius: 10px;
    border-left: 4px solid var(--amber);
    background: rgba(251, 191, 36, 0.08);
    color: #fef3c7;
    font-size: 14px;
  }
  .module-section {
    margin-bottom: 48px;
    padding: 28px;
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 18px;
  }
  .section-head { display: flex; gap: 16px; align-items: flex-start; margin-bottom: 12px; }
  .sec-num {
    font-size: 20px;
    font-weight: 800;
    color: var(--cyan);
    background: rgba(56, 189, 248, 0.12);
    border: 1px solid rgba(56, 189, 248, 0.35);
    border-radius: 10px;
    padding: 6px 12px;
    line-height: 1;
  }
  .sec-tag { font-size: 12px; color: var(--cyan); text-transform: uppercase; letter-spacing: 0.08em; }
  .section-head h2 { margin: 2px 0 0; font-size: clamp(19px, 2.2vw, 24px); color: #fff; }
  .tldr { margin: 0 0 18px; font-size: 15px; color: #cbd5e1; padding: 10px 14px; background: var(--bg-soft); border-radius: 10px; }
  .diagram-frame { margin: 0 0 18px; border-radius: 14px; overflow: hidden; border: 1px solid var(--border); background: #060b14; }
  .diagram-frame img { display: block; width: 100%; height: auto; cursor: zoom-in; }
  .diagram-frame figcaption { padding: 9px 14px; font-size: 12px; color: var(--muted); border-top: 1px solid var(--border); text-align: right; }
  .restate-box {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 14px;
    margin-bottom: 18px;
    padding: 14px 16px;
    background: rgba(20, 31, 56, 0.55);
    border: 1px solid var(--border);
    border-radius: 12px;
    font-size: 13px;
  }
  .restate-box h4 { margin: 0 0 8px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--cyan); }
  .restate-box p { margin: 0 0 8px; color: #cbd5e1; }
  .restate-box p:last-child { margin-bottom: 0; }
  .anchor-list { margin: 0; padding-left: 16px; color: #cbd5e1; }
  .anchor-list li { margin-bottom: 5px; }
  .quad-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 14px; }
  .q-card { border-radius: 12px; padding: 16px; border: 1px solid var(--border); background: rgba(8, 14, 26, 0.7); font-size: 13.5px; }
  .q-card h3 { margin: 0 0 10px; font-size: 14px; letter-spacing: 0.02em; }
  .q-card ul { margin: 0; padding-left: 18px; }
  .q-card li { margin-bottom: 6px; }
  .q-card p { margin: 0; }
  .q-problem { border-top: 3px solid var(--rose); }
  .q-problem h3 { color: var(--rose); }
  .q-rust { border-top: 3px solid var(--cyan); }
  .q-rust h3 { color: var(--cyan); }
  .q-gain { border-top: 3px solid var(--emerald); }
  .q-gain h3 { color: var(--emerald); }
  .q-caveat { border-top: 3px solid var(--amber); }
  .q-caveat h3 { color: var(--amber); }
  .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { padding: 12px 14px; text-align: left; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { background: var(--bg-soft); color: #fff; font-weight: 600; white-space: nowrap; }
  tr:last-child td { border-bottom: none; }
  .sub { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .num-wasm { color: var(--cyan); font-weight: 600; }
  .num-native { color: var(--emerald); font-weight: 600; }
  .reality-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; margin-bottom: 20px; }
  .reality-card { background: rgba(251, 113, 133, 0.06); border: 1px solid rgba(251, 113, 133, 0.3); border-radius: 12px; padding: 16px; font-size: 13.5px; }
  .reality-card h3 { margin: 0 0 8px; color: var(--rose); font-size: 15px; }
  .reality-card p { margin: 0; color: #e2e8f0; }
  .qw-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 10px; }
  .qw-item { display: flex; flex-direction: column; gap: 6px; background: rgba(52, 211, 153, 0.06); border: 1px solid rgba(52, 211, 153, 0.3); border-radius: 10px; padding: 12px 14px; font-size: 13px; }
  .qw-gain { color: var(--emerald); font-weight: 600; font-size: 12.5px; }
  .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; align-items: center; }
  .filters select, .filters input { background: var(--bg-soft); color: #fff; border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; font-size: 13px; }
  .filters input { flex: 1; min-width: 220px; }
  .count-pill { font-size: 13px; color: var(--cyan); padding: 6px 10px; background: rgba(56, 189, 248, 0.1); border-radius: 8px; }
  .badge { display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 5px; letter-spacing: 0.04em; width: fit-content; }
  .badge.p0 { background: rgba(251, 113, 133, 0.18); color: #fda4af; }
  .badge.p1 { background: rgba(251, 191, 36, 0.18); color: #fde68a; }
  .badge.p2 { background: rgba(148, 163, 184, 0.2); color: #cbd5e1; }
  .badge.measured { background: rgba(52, 211, 153, 0.18); color: #6ee7b7; }
  .badge.code { background: rgba(56, 189, 248, 0.18); color: #7dd3fc; }
  .issue-list { display: grid; gap: 10px; max-height: 760px; overflow-y: auto; padding-right: 4px; }
  .issue-row { background: rgba(8, 14, 26, 0.72); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; font-size: 13px; }
  .issue-top { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 6px; }
  .issue-title { font-weight: 600; color: #fff; }
  .issue-meta { color: var(--muted); font-size: 12px; margin-bottom: 6px; }
  .issue-detail { display: grid; gap: 4px; font-size: 12.5px; color: #cbd5e1; }
  .issue-detail strong { color: #e2e8f0; }
  .lightbox { position: fixed; inset: 0; background: rgba(4, 8, 16, 0.94); display: none; align-items: center; justify-content: center; z-index: 100; padding: 24px; cursor: zoom-out; }
  .lightbox.open { display: flex; }
  .lightbox img { max-width: 96vw; max-height: 92vh; border-radius: 12px; border: 1px solid var(--border); }
  footer { margin-top: 40px; padding-top: 20px; border-top: 1px solid var(--border); color: var(--muted); font-size: 12.5px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
`;
}

function renderSectionCard(s) {
  const anchorsHtml = s.anchors.map((a) => `<li><code>${escapeHtml(a)}</code></li>`).join("");
  const restateHtml = s.restatement.map((r) => `<p>${escapeHtml(r)}</p>`).join("");
  const probHtml = s.problem.map((p) => `<li>${escapeHtml(p)}</li>`).join("");
  const fixHtml = s.rustFix.map((f) => `<li>${escapeHtml(f)}</li>`).join("");
  return `
      <section class="module-section" id="${s.id}">
        <div class="section-head">
          <span class="sec-num">${s.num}</span>
          <div>
            <div class="sec-tag">${escapeHtml(s.tag)}</div>
            <h2>${escapeHtml(s.title)}</h2>
          </div>
        </div>
        <p class="tldr">${escapeHtml(s.tldr)}</p>
        <figure class="diagram-frame">
          <img src="${s.img}" alt="${escapeHtml(s.imgAlt)}" loading="lazy" data-zoomable="1" />
          <figcaption>点击图片可放大查看 · 全部标签与数字均核对自 <code>6330a9a</code> 源码与 <code>results.json</code></figcaption>
        </figure>
        <div class="restate-box">
          <div class="restate-col">
            <h4>对应源码锚点（核对入口）</h4>
            <ul class="anchor-list">${anchorsHtml}</ul>
          </div>
          <div class="restate-col">
            <h4>图中机制文字复述（防渲染误读）</h4>
            ${restateHtml}
          </div>
        </div>
        <div class="quad-grid">
          <div class="q-card q-problem">
            <h3>问题是什么（实测证据）</h3>
            <ul>${probHtml}</ul>
          </div>
          <div class="q-card q-rust">
            <h3>Rust 怎么解决</h3>
            <ul>${fixHtml}</ul>
          </div>
          <div class="q-card q-gain">
            <h3>预计提效（保守区间）</h3>
            <p>${escapeHtml(s.gain)}</p>
          </div>
          <div class="q-card q-caveat">
            <h3>客观边界 / Rust 解决不了什么</h3>
            <p>${escapeHtml(s.caveat)}</p>
          </div>
        </div>
      </section>
    `;
}

function buildClientScript(embeddedIssuesJson) {
  return `
const ISSUES = ${embeddedIssuesJson};
const listEl = document.getElementById("issue-list");
const catEl = document.getElementById("f-cat");
const sevEl = document.getElementById("f-sev");
const evEl = document.getElementById("f-ev");
const qEl = document.getElementById("f-q");
const countEl = document.getElementById("f-count");
const lb = document.getElementById("lightbox");
const lbImg = document.getElementById("lightbox-img");

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderList() {
  const cat = catEl.value;
  const sev = sevEl.value;
  const ev = evEl.value;
  const q = qEl.value.trim().toLowerCase();
  const filtered = ISSUES.filter((it) => {
    if (cat && it.category !== cat) return false;
    if (sev && it.severity !== sev) return false;
    if (ev && it.evidenceType !== ev) return false;
    if (q) {
      const hay = (it.id + " " + it.title + " " + it.file + " " + it.symbol + " " + it.rootCause + " " + it.rustFix).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  countEl.textContent = "显示 " + filtered.length + " / " + ISSUES.length;
  const htmlParts = [];
  for (const it of filtered) {
    const sevClass = it.severity.toLowerCase();
    const evClass = it.evidenceType === "MEASURED" ? "measured" : "code";
    const metricLine = it.observedMetrics
      ? "<div><strong>实测数据：</strong>" + esc(it.observedMetrics) + "</div>"
      : "<div><strong>证据说明：</strong>静态代码核验（浏览器 / VS Code Host 专属离线路径）</div>";
    htmlParts.push(
      '<article class="issue-row">' +
        '<div class="issue-top">' +
          '<span class="badge ' + sevClass + '">' + esc(it.id) + " · " + esc(it.severity) + "</span>" +
          '<span class="badge ' + evClass + '">' + esc(it.evidenceType) + "</span>" +
          '<span class="issue-title">' + esc(it.title) + "</span>" +
        "</div>" +
        '<div class="issue-meta">' + esc(it.category) + " · <code>" + esc(it.file) + ":" + it.startLine + "-" + it.endLine + "</code> · <code>" + esc(it.symbol) + "</code></div>" +
        '<div class="issue-detail">' +
          metricLine +
          "<div><strong>根因：</strong>" + esc(it.rootCause) + "</div>" +
          "<div><strong>Rust 方案：</strong>" + esc(it.rustFix) + "</div>" +
          "<div><strong>复现命令：</strong><code>" + esc(it.reproCommand) + "</code></div>" +
        "</div>" +
      "</article>"
    );
  }
  listEl.innerHTML = htmlParts.join("");
}

catEl.addEventListener("change", renderList);
sevEl.addEventListener("change", renderList);
evEl.addEventListener("change", renderList);
qEl.addEventListener("input", renderList);
renderList();

for (const img of document.querySelectorAll('img[data-zoomable="1"]')) {
  img.addEventListener("click", () => {
    lbImg.src = img.src;
    lb.classList.add("open");
  });
}
lb.addEventListener("click", () => lb.classList.remove("open"));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") lb.classList.remove("open");
});
`;
}

const sectionCardsHtml = eli5Sections.map(renderSectionCard).join("\n");
const matrixRowsHtml = eli5DomainMatrix
  .map(
    (m) => `
      <tr>
        <td><strong>${escapeHtml(m.domain)}</strong><div class="sub">${escapeHtml(m.count)}</div></td>
        <td>${escapeHtml(m.baseline)}</td>
        <td>${escapeHtml(m.rustAction)}</td>
        <td class="num-wasm">${escapeHtml(m.estWasm)}</td>
        <td class="num-native">${escapeHtml(m.estNative)}</td>
        <td>${escapeHtml(m.confidence)}</td>
      </tr>
    `
  )
  .join("\n");

const quickWinsHtml = eli5QuickWins
  .map(
    (q) => `
      <div class="qw-item">
        <span class="badge p0">${escapeHtml(q.id)}</span>
        <div class="qw-text">${escapeHtml(q.what)}</div>
        <div class="qw-gain">${escapeHtml(q.gain)}</div>
      </div>
    `
  )
  .join("\n");

const categories = Array.from(new Set(issues.map((i) => i.category)));
const catOptionsHtml = categories
  .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
  .join("");

const embeddedIssuesJson = JSON.stringify(issues).replace(/</g, "\\u003c");
const measuredCount = issues.filter((i) => i.evidenceType === "MEASURED").length;
const codeOnlyCount = issues.length - measuredCount;
const p0Count = issues.filter((i) => i.severity === "P0").length;
const p1Count = issues.filter((i) => i.severity === "P1").length;
const p2Count = issues.filter((i) => i.severity === "P2").length;

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>EAR Audio Preview — Rust 底层重构客观汇报（ELI5 机制图解版）</title>
<style>${buildStyles()}</style>
</head>
<body>
<nav class="topbar">
  <strong>EAR Audio Preview · Rust 评估汇报</strong>
  <a href="#sec-memory">01 内存与 IPC</a>
  <a href="#sec-stft">02 STFT 与谐波</a>
  <a href="#sec-loudness">03 响度与解码</a>
  <a href="#sec-export">04 导出与对齐</a>
  <a href="#sec-arch">05 双目标与边界</a>
  <a href="#sec-governance">06 代码治理</a>
  <a href="#sec-matrix">9 大模块总表</a>
  <a href="#sec-reality">冷静评估与免费提速</a>
  <a href="#sec-issues">100 项问题库</a>
</nav>

<main class="container">
  <header class="hero">
    <div class="hero-eyebrow">ELI5 Technical Briefing · Commit ${escapeHtml(results.meta.gitCommit)} (v0.7.1) · Node ${escapeHtml(results.meta.node)} (${escapeHtml(results.meta.platform)}/${escapeHtml(results.meta.arch)})</div>
    <h1>EAR Audio Preview 到底卡在哪里？Rust 能解决什么、解决不了什么？</h1>
    <p class="hero-lead">
      这份汇报用 6 张对照真实源码的机制图，逐个地方讲清当前版本的真实性能账单、Rust 双目标架构（<code>ear-core</code> + <code>ear-engine</code> / <code>ear-wasm</code>）如何拆弹、<strong>保守客观的提效区间</strong>，以及<strong>不要高估 Rust</strong> 的硬边界与工程成本。
    </p>
    <div class="kpi-row">
      <div class="kpi">
        <div class="kpi-val rose">${issues.length} 项</div>
        <div class="kpi-sub">已核验离线性能问题（${measuredCount} 项实测 / ${codeOnlyCount} 项代码核验；P0=${p0Count}, P1=${p1Count}, P2=${p2Count}）</div>
      </div>
      <div class="kpi">
        <div class="kpi-val cyan">78 用例</div>
        <div class="kpi-sub">可复现 Node 离线压测（含真实 Essentia WASM、ebur128-wasm、解码与导出）</div>
      </div>
      <div class="kpi">
        <div class="kpi-val amber">194 文件</div>
        <div class="kpi-sub">全仓 53,783 行非测试 TS 100% 盘点（11 个文件 &gt;1000 行，1 处 4 层循环，3,134 行注释）</div>
      </div>
      <div class="kpi">
        <div class="kpi-val emerald">58 / 194</div>
        <div class="kpi-sub">建议进 Rust 的核心模块（54 核心算法 + 4 Sidecar 调度）；其余 115 个保留为瘦身 TS 壳层</div>
      </div>
    </div>
    <div class="verdict-banner">
      <strong>先说冷静结论：</strong>Rust 对「大文件内存膨胀（-60% ~ -85%）、Essentia 跨界慢（4x–20x）、流式导出不卡 UI、崩溃隔离」收益极真实；但<strong>不要把它当万能药</strong>——至少 6 个实测 2x–30x 的大坑纯粹是现有 TS 写法问题（改几行 TS 立刻见效），而实时播放、DOM/Canvas 渲染、多平台 VSIX 打包成本和算法数值对齐都是 Rust 无法自动免除的。
    </div>
  </header>

  ${sectionCardsHtml}

  <section class="module-section" id="sec-matrix">
    <div class="section-head">
      <span class="sec-num">07</span>
      <div>
        <div class="sec-tag">全量 9 大模块客观汇总</div>
        <h2>每个地方预计提效多少？（明确区分 Phase 1 WASM 与 Phase 2 Sidecar）</h2>
      </div>
    </div>
    <p class="tldr">所有预估区间均刻意保持保守：明确区分「已实测基线」与「预估区间」，不拿最慢的 Essentia 倍率去夸大整个应用的体感提速。</p>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>离线模块</th>
            <th>当前实测 / 代码基线（6330a9a）</th>
            <th>Rust 落地动作</th>
            <th>Phase 1：纯 WASM 预估</th>
            <th>Phase 2：Native Sidecar 预估</th>
            <th>评估置信度</th>
          </tr>
        </thead>
        <tbody>${matrixRowsHtml}</tbody>
      </table>
    </div>
  </section>

  <section class="module-section" id="sec-reality">
    <div class="section-head">
      <span class="sec-num">08</span>
      <div>
        <div class="sec-tag">保持客观 · 不过度自信</div>
        <h2>Rust 解决不了的 5 件事、真实工程成本，以及不用等 Rust 就能白捡的提速</h2>
      </div>
    </div>
    <div class="reality-grid">
      <div class="reality-card">
        <h3>1. 解决不了 Remote SSH 的本地播放</h3>
        <p>Remote SSH 场景下 Extension Host 和 Rust Sidecar 跑在无声卡的远端服务器。Web Audio API 实时播放、HPF/LPF/PEQ 与 FOA 双耳渲染必须留在客户端 Webview TS 中。</p>
      </div>
      <div class="reality-card">
        <h3>2. 解决不了前端渲染与 DOM 巨石</h3>
        <p>Canvas2D 重绘、WebGL2 纹理上限、1,553 行巨型构造函数与 2,398 行 comparisonApp.ts 不会因为换了 Rust 就自动变快，必须同步做 Phase 3 的 TS 瘦身与拆分。</p>
      </div>
      <div class="reality-card">
        <h3>3. 解决不了不改协议时的 IPC 拷贝</h3>
        <p>如果 Host 仍把整段 300 秒 PCM 原样塞进 postMessage，哪怕算力全是 Rust 照样吃内存。内存大降的核心前提是「流式读盘 + EARB 二进制瓦片/LOD 协议」。</p>
      </div>
      <div class="reality-card">
        <h3>4. 算法数值对齐与边缘格式有真实风险</h3>
        <p>PitchMelodia、HPCP、YIN-FFT、M4A/AAC 边缘封装一旦由纯 Rust 替换 Essentia/浏览器解码，容易出现细微偏差，必须用黄金夹具逐项设公差回归，不能跳过验证。</p>
      </div>
      <div class="reality-card">
        <h3>5. 双语言 + 多平台 VSIX 维护成本上升</h3>
        <p>Phase 2 Native Sidecar 需要为 macOS/Linux/Windows × arm64/x64 打多平台 VSIX 并配置 CI 发布；团队以后需要同时维护 Rust 与 TypeScript 两套工具链。</p>
      </div>
    </div>
    <h3 style="margin: 18px 0 10px; color: var(--emerald); font-size: 16px;">先诚实指出：下面 6 个实测 P0 大坑，不写一行 Rust、先改 TS 就能白捡 2x–30x</h3>
    <div class="qw-grid">${quickWinsHtml}</div>
  </section>

  <section class="module-section" id="sec-issues">
    <div class="section-head">
      <span class="sec-num">09</span>
      <div>
        <div class="sec-tag">可核验证据库</div>
        <h2>全部 100 项离线性能问题交互查询（PERF-001 ~ PERF-100）</h2>
      </div>
    </div>
    <div class="filters">
      <select id="f-cat"><option value="">全部分类 (9)</option>${catOptionsHtml}</select>
      <select id="f-sev">
        <option value="">全部等级 (P0/P1/P2)</option>
        <option value="P0">仅 P0 (${p0Count})</option>
        <option value="P1">仅 P1 (${p1Count})</option>
        <option value="P2">仅 P2 (${p2Count})</option>
      </select>
      <select id="f-ev">
        <option value="">全部证据类型</option>
        <option value="MEASURED">仅 MEASURED 实测 (${measuredCount})</option>
        <option value="CODE_VERIFIED">仅 CODE_VERIFIED 代码核验 (${codeOnlyCount})</option>
      </select>
      <input id="f-q" type="search" placeholder="搜索 PERF 编号 / 文件名 / 函数名 / 关键词..." />
      <span class="count-pill" id="f-count">显示 100 / 100</span>
    </div>
    <div class="issue-list" id="issue-list"></div>
  </section>

  <footer>
    <div>基线来源：<code>perf-audit/results.json</code>（${escapeHtml(results.meta.date)}） · <code>perf-audit/issues.json</code> · <code>rust-refactor-blueprint.md</code></div>
    <div>本地复现：<code>bash perf-audit/reproduce.sh --quick</code></div>
  </footer>
</main>

<div class="lightbox" id="lightbox"><img id="lightbox-img" src="" alt="放大视图" /></div>
<script>${buildClientScript(embeddedIssuesJson)}</script>
</body>
</html>
`;

fs.mkdirSync(reportDir, { recursive: true });
fs.writeFileSync(outHtmlPath, html, "utf8");
console.log("Generated HTML report:", outHtmlPath, "bytes=", Buffer.byteLength(html, "utf8"));

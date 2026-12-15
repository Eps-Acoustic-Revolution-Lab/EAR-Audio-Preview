export interface BenchMetrics {
  id: string;
  suite: string;
  samples: number;
  warmup: number;
  meanMs: number;
  p95Ms: number;
  minMs: number;
  maxMs: number;
  opsPerSec: number;
  allocKbPerOp: number;
  heapPeakMb: number;
  rssBeforeMb: number;
  rssAfterMb: number;
  rssDeltaMb: number;
  extra?: Record<string, number | string>;
}

export interface BenchCase {
  id: string;
  suite: string;
  warmup: number;
  samples: number;
  quickSamples?: number;
  setup?: () => Promise<void> | void;
  fn: () => Promise<Record<string, number | string> | void> | Record<string, number | string> | void;
  teardown?: () => Promise<void> | void;
}

export interface SuiteReport {
  meta: {
    node: string;
    platform: string;
    arch: string;
    cpus: number;
    gcExposed: boolean;
    mode: string;
    date: string;
    gitCommit: string;
  };
  cases: Record<string, BenchMetrics>;
  ratios: Record<string, number>;
}

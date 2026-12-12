import type { MediaKind, ScanConfig } from '../types';

const DEFAULT_SCAN_CONFIG: ScanConfig = {
  mode: 'fast',
  kind: 'video',
  frame_count: 12,
  similarity_threshold: 0.85,
  max_workers: 6,
};

export function defaultScanConfig(kind: MediaKind): ScanConfig {
  if (kind === 'image') {
    return {
      mode: 'fast',
      kind: 'image',
      frame_count: 1,
      similarity_threshold: 0.85,
      max_workers: 6,
    };
  }
  return { ...DEFAULT_SCAN_CONFIG };
}

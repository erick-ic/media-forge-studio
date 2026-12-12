import type { ScanConfig } from '../types';

export const DEFAULT_SCAN_CONFIG: ScanConfig = {
  mode: 'fast',
  frame_count: 12,
  similarity_threshold: 0.85,
  max_workers: 6,
};

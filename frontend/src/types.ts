export interface UploadSource {
  type: 'upload';
  upload_id: string;
}

export type ScanSource = UploadSource;
export type FileOpenAction = 'open' | 'reveal' | 'source';

export interface ScanConfig {
  mode: 'fast';
  frame_count: number;
  similarity_threshold: number;
  max_workers: number;
}

export interface UploadResult {
  upload_id: string;
  file_count: number;
  total_size: number;
  files: Array<{ name: string; size: number; source_path: string | null }>;
}

export interface ScanJob {
  id: string;
  status: string;
  stage: string;
  total_files: number;
  processed_files: number;
  current_file: string | null;
  error: string | null;
  group_count: number;
  duplicate_file_count: number;
}

export interface ScanLog {
  message: string;
  level: string;
  time: string;
}

export interface LogItem extends ScanLog {
  id: string;
}

export interface GroupMember {
  file_id: string;
  name: string;
  path: string;
  source_path: string | null;
  size: number;
  duration: number;
  width: number;
  height: number;
  bitrate: number;
  codec: string;
  similarity: number;
  matched_layers: string[];
  is_recommended_keep: boolean;
  status: string;
  thumbnails: string[];
}

export interface DuplicateGroup {
  id: string;
  primary_layer: string;
  recommended_keep_id: string;
  members: GroupMember[];
}

export interface CleanupResult {
  file_id: string;
  status: string;
  destination: string | null;
  error: string | null;
}

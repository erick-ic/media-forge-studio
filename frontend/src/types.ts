export interface ScanSource {
  type: 'upload';
  upload_id: string;
}

export type FileOpenAction = 'open' | 'source';

export type MediaKind = 'video' | 'image';

export interface ScanConfig {
  mode: 'fast';
  kind: MediaKind;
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

export interface UploadProgress {
  upload_id: string;
  status: string;
  total_files: number;
  copied_files: number;
  total_bytes: number;
  copied_bytes: number;
  current_file: string | null;
  error: string | null;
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
  duration: number | null;
  width: number | null;
  height: number | null;
  bitrate: number | null;
  codec: string | null;
  format_name?: string | null;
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
  name: string;
  source_path: string | null;
  status: string;
  destination: string | null;
  error: string | null;
}

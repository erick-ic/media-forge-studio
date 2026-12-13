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

// ---- 媒体转换模式（视频 / 图片） ----

export type AppMode = 'dedup' | 'convert';

export type ConversionStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type EncoderKind = 'remux' | 'hw' | 'sw' | 'audio' | 'image';

export interface ImageProbeInfo {
  format: string | null;
  width: number;
  height: number;
  mode: string;
  has_alpha: boolean;
  frames: number;
}

export interface ImportProgress {
  stage: 'selecting' | 'probing';
  processed: number;
  total: number;
  percent: number;
  current_file: string | null;
}

export interface MediaProbe {
  path: string;
  name: string;
  size: number | null;
  duration: number | null;
  container: string | null;
  video: {
    codec: string | null;
    width: number | null;
    height: number | null;
    pix_fmt: string | null;
    fps: number | null;
    bitrate: number | null;
  } | null;
  audio: Array<{
    codec: string | null;
    channels: number | null;
    sample_rate: number | null;
    bitrate: number | null;
  }>;
  remux_eligible: boolean;
  image?: ImageProbeInfo | null;
}

export interface ConversionPreset {
  id: string;
  label: string;
  description: string;
  extension: string;
  encoder_kind: EncoderKind;
  media_kind: MediaKind;
  /** 预设推荐音频策略：copy / aac / null（无音频） */
  default_audio: 'copy' | 'aac' | null;
  supports_quality?: boolean;
  supports_lossless?: boolean;
  supports_alpha?: boolean;
  available: boolean;
}

export interface ConversionOptions {
  // 视频选项
  resolution?: number | null;
  quality?: number | null;
  audio?: 'copy' | 'aac' | 'mute' | null;
  start?: number | null;
  end?: number | null;
  // 图片选项
  max_side?: number | null;
  lossless?: boolean;
  keep_metadata?: boolean;
  background?: string;
}

export interface ConversionJob {
  id: string;
  media_kind?: MediaKind;
  source_path: string;
  output_path: string | null;
  output_exists?: boolean | null;
  preset_id: string;
  options: ConversionOptions;
  status: ConversionStatus;
  stage: string;
  progress: number | null;
  speed: number | null;
  eta_seconds: number | null;
  source_size: number | null;
  output_size: number | null;
  duration_sec: number | null;
  error: string | null;
  log_tail: Array<{ time: string; level: string; message: string }>;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface ConversionSettings {
  output_dir: string;
  image_output_dir: string;
  max_concurrent_hw: number;
  max_concurrent_sw: number;
  max_concurrent_image: number;
}

export interface SystemInfo {
  ffmpeg_path: string | null;
  ffmpeg_version: string | null;
  ffprobe_path: string | null;
  ffprobe_version: string | null;
  hardware_encoders: string[];
  pillow_version?: string | null;
  image_capabilities?: Record<string, boolean>;
  output_dir: string;
  image_output_dir?: string;
  max_concurrent_hw: number;
  max_concurrent_sw: number;
  max_concurrent_image?: number;
  disk_free_bytes: number | null;
  disk_total_bytes: number | null;
}

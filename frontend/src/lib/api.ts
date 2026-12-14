import type {
  CleanupResult,
  ConversionJob,
  ConversionOptions,
  ConversionPreset,
  ConversionSettings,
  DuplicateGroup,
  MediaKind,
  MediaProbe,
  NamingActionResult,
  NamingJob,
  NamingSettings,
  NamingStatusResponse,
  NamingVideoCandidate,
  ScanConfig,
  ScanJob,
  ScanSource,
  FileOpenAction,
  SystemInfo,
  TaskMode,
  UploadResult,
} from '../types';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function detailMessage(detail: unknown): string | null {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'msg' in item) {
          return String((item as { msg: unknown }).msg);
        }
        return JSON.stringify(item);
      })
      .join('；');
  }
  if (detail && typeof detail === 'object') return JSON.stringify(detail);
  return null;
}

async function ensureOk(response: Response) {
  if (response.ok) return;

  let message = `请求失败（HTTP ${response.status}）`;
  try {
    const body = await response.json();
    const detail = detailMessage(body?.detail);
    if (detail) message = detail;
    else if (typeof body?.message === 'string') message = body.message;
  } catch {
    // 非 JSON 错误响应保留 HTTP 状态提示。
  }
  throw new ApiError(message, response.status);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  await ensureOk(response);
  return response.json() as Promise<T>;
}

function jsonBody(value: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  };
}

export const api = {
  importNative(uploadId: string, kind: MediaKind) {
    return request<UploadResult>(
      `/uploads/native?upload_id=${encodeURIComponent(uploadId)}&kind=${encodeURIComponent(kind)}`,
      { method: 'POST' },
    );
  },

  uploadEventsPath(uploadId: string) {
    return `/api/uploads/${encodeURIComponent(uploadId)}/events`;
  },

  clearCaches() {
    return request<{ status: string; freed_bytes: number }>('/system/cache/cleanup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Media-Forge-Cache-Cleanup': 'confirm',
      },
      body: '{}',
    });
  },

  createScan(source: ScanSource, config: ScanConfig) {
    return request<{ job_id: string }>('/scans', jsonBody({ source, config }));
  },

  stopScan(jobId: string) {
    return request<{ status: string; cache_cleared: boolean }>(
      `/scans/${encodeURIComponent(jobId)}/stop`,
      { method: 'POST' },
    );
  },

  getScan(jobId: string) {
    return request<{ job: ScanJob }>(`/scans/${encodeURIComponent(jobId)}`);
  },

  getGroups(jobId: string) {
    return request<{ groups: DuplicateGroup[] }>(
      `/scans/${encodeURIComponent(jobId)}/groups`,
    );
  },

  cleanup(jobId: string, fileIds: string[]) {
    return request<{ results: CleanupResult[] }>(
      '/cleanup',
      jsonBody({ job_id: jobId, file_ids: fileIds, action: 'trash' }),
    );
  },

  openFile(jobId: string, fileId: string, action: FileOpenAction) {
    return request<{ status: string; action: string; path: string }>(
      `/scans/${encodeURIComponent(jobId)}/files/${encodeURIComponent(fileId)}/open?action=${action}`,
      { method: 'POST' },
    );
  },

  // ---- 媒体转换 / 压缩（视频 / 图片） ----

  getSystemInfo(kind?: MediaKind, mode: TaskMode = 'convert') {
    const params = new URLSearchParams();
    if (kind) params.set('kind', kind);
    if (mode !== 'convert') params.set('mode', mode);
    const query = params.toString() ? `?${params.toString()}` : '';
    return request<SystemInfo>(`/system/info${query}`);
  },

  getConversionPresets(kind?: MediaKind, mode: TaskMode = 'convert') {
    const params = new URLSearchParams();
    if (kind) params.set('kind', kind);
    params.set('mode', mode);
    return request<{ presets: ConversionPreset[] }>(`/conversions/presets?${params.toString()}`);
  },

  getConversionSettings() {
    return request<ConversionSettings>('/conversions/settings');
  },

  updateConversionSettings(patch: Partial<ConversionSettings>) {
    return request<ConversionSettings>(
      '/conversions/settings',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      },
    );
  },

  selectConversionOutputDir() {
    return request<{ path: string }>('/conversions/select-output-dir', { method: 'POST' });
  },

  importNativeForConversion(kind: MediaKind = 'video', importId?: string) {
    const params = new URLSearchParams({ kind });
    if (importId) params.set('import_id', importId);
    return request<{ files: MediaProbe[] }>(
      `/conversions/import-native?${params.toString()}`,
      { method: 'POST' },
    );
  },

  createConversionJobs(paths: string[], presetId: string, options: ConversionOptions) {
    return request<{ jobs: ConversionJob[]; errors: Array<{ path: string; error: string }> }>(
      '/conversions',
      jsonBody({ paths, preset_id: presetId, options }),
    );
  },

  getConversions(kind?: MediaKind, mode?: TaskMode) {
    const params = new URLSearchParams();
    if (kind) params.set('kind', kind);
    if (mode) params.set('mode', mode);
    const query = params.toString() ? `?${params.toString()}` : '';
    return request<{ jobs: ConversionJob[] }>(`/conversions${query}`);
  },

  getConversion(jobId: string) {
    return request<{ job: ConversionJob }>(`/conversions/${encodeURIComponent(jobId)}`);
  },

  cancelConversion(jobId: string) {
    return request<{ status: string }>(
      `/conversions/${encodeURIComponent(jobId)}/cancel`,
      { method: 'POST' },
    );
  },

  deleteConversion(jobId: string, deleteOutput = true) {
    return request<{ status: string }>(
      `/conversions/${encodeURIComponent(jobId)}?delete_output=${deleteOutput ? 'true' : 'false'}`,
      { method: 'DELETE' },
    );
  },

  revealConversion(jobId: string) {
    return request<{ status: string }>(
      `/conversions/${encodeURIComponent(jobId)}/reveal`,
      { method: 'POST' },
    );
  },

  // ---- 智能视频命名 ----

  getNamingStatus() {
    return request<NamingStatusResponse>('/naming/status');
  },

  updateNamingSettings(patch: Partial<NamingSettings>) {
    return request<NamingSettings>('/naming/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  pickLocalMediaForNaming(kind: MediaKind = 'video') {
    return request<{ cancelled: boolean; files: NamingVideoCandidate[] }>(
      `/naming/pick?kind=${encodeURIComponent(kind)}`,
      { method: 'POST' },
    );
  },

  inspectLocalMediaForNaming(paths: string[], kind: MediaKind = 'video') {
    return request<{ files: NamingVideoCandidate[] }>('/naming/inspect', jsonBody({ paths, kind }));
  },

  createNamingJobs(payload: {
    paths: string[];
    kind?: MediaKind;
    model?: string;
    language?: string;
    style?: string;
    auto_frame_count?: boolean;
    frame_count?: number;
    max_length?: number;
    template?: string;
    custom_prompt?: string;
  }) {
    return request<{ jobs: NamingJob[] }>('/naming/jobs', jsonBody(payload));
  },

  getNamingJobs(kind?: MediaKind) {
    const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    return request<{ jobs: NamingJob[] }>(`/naming/jobs${query}`);
  },

  updateNamingJobFilename(jobId: string, suggestedFilename: string) {
    return request<{ job: NamingJob }>(`/naming/jobs/${encodeURIComponent(jobId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suggested_filename: suggestedFilename }),
    });
  },

  cancelNamingJob(jobId: string) {
    return request<{ job: NamingJob }>(`/naming/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
  },

  stopAllNamingJobs(kind?: MediaKind) {
    const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    return request<{ stopped_count: number; jobs: NamingJob[] }>(`/naming/stop${query}`, {
      method: 'POST',
    });
  },

  retryNamingJob(jobId: string) {
    return request<{ job: NamingJob }>(`/naming/jobs/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
    });
  },

  applyNamingRenames(jobIds: string[], overrides: Record<string, string> = {}) {
    return request<{ results: NamingActionResult[] }>(
      '/naming/apply',
      jsonBody({ job_ids: jobIds, overrides }),
    );
  },

  undoNamingRenames(jobIds: string[]) {
    return request<{ results: NamingActionResult[] }>(
      '/naming/undo',
      jsonBody({ job_ids: jobIds }),
    );
  },

  revealNamingFile(jobId: string) {
    return request<{ status: string; path: string }>(
      `/naming/jobs/${encodeURIComponent(jobId)}/reveal`,
      { method: 'POST' },
    );
  },

  deleteNamingJob(jobId: string) {
    return request<{ status: string; job_id: string }>(
      `/naming/jobs/${encodeURIComponent(jobId)}`,
      { method: 'DELETE' },
    );
  },

  clearFinishedNamingJobs(kind?: MediaKind) {
    const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    return request<{ status: string; deleted_count: number }>(`/naming/jobs${query}`, {
      method: 'DELETE',
    });
  },
};

export function namingJobEventsPath(jobId: string) {
  return `/api/naming/jobs/${encodeURIComponent(jobId)}/events`;
}

export function conversionEventsPath(jobId: string) {
  return `/api/conversions/${encodeURIComponent(jobId)}/events`;
}

export function conversionImportEventsPath(importId: string) {
  return `/api/conversions/imports/${encodeURIComponent(importId)}/events`;
}

export function conversionDownloadPath(jobId: string) {
  return `/api/conversions/${encodeURIComponent(jobId)}/download`;
}

export function conversionPreviewPath(
  jobId: string,
  side: 'source' | 'output',
  frame = false,
) {
  const params = new URLSearchParams({ side });
  if (frame) params.set('frame', '1');
  return `/api/conversions/${encodeURIComponent(jobId)}/preview?${params.toString()}`;
}

export function getErrorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) {
    return '无法连接本地服务，请重新启动应用后再试。';
  }
  if (error instanceof Error) return error.message;
  return '操作失败，请稍后重试。';
}

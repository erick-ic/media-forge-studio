import type {
  CleanupResult,
  DuplicateGroup,
  MediaKind,
  ScanConfig,
  ScanJob,
  ScanSource,
  FileOpenAction,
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
        'X-Media-Dedup-Cache-Cleanup': 'confirm',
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
};

export function getErrorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) {
    return '无法连接本地服务，请重新启动应用后再试。';
  }
  if (error instanceof Error) return error.message;
  return '操作失败，请稍后重试。';
}

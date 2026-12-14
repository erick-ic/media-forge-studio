export function formatSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value.toFixed(index === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[index]}`;
}

/** 磁盘容量按十进制 1000 换算，与 macOS 访达和系统设置保持一致。 */
export function formatDiskSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1000)), units.length - 1);
  const value = bytes / 1000 ** index;
  return `${value.toFixed(index === 0 ? 0 : value >= 100 ? 1 : value >= 10 ? 1 : 2)} ${units[index]}`;
}

export function formatDuration(seconds: number | null | undefined) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remaining = total % 60;
  return hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remaining).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(remaining).padStart(2, '0')}`;
}

export function formatBitrate(bitrate: number | null | undefined) {
  if (bitrate == null || !Number.isFinite(bitrate) || bitrate <= 0) return '—';
  if (bitrate >= 1_000_000) return `${(bitrate / 1_000_000).toFixed(2)} Mbps`;
  if (bitrate >= 1_000) return `${Math.round(bitrate / 1_000)} Kbps`;
  return `${bitrate} bps`;
}

export function formatSimilarity(similarity: number) {
  const percent = similarity <= 1 ? similarity * 100 : similarity;
  return `${percent.toFixed(1)}%`;
}

export function formatLogTime(time: string) {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return time;
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

export function isSuccessfulStatus(status: string) {
  return ['completed', 'complete', 'succeeded', 'success'].includes(status);
}

export function isCancelledStatus(status: string) {
  return ['cancelled', 'canceled'].includes(status);
}

export function isFailedStatus(status: string) {
  return ['failed', 'interrupted', 'cancelled', 'canceled'].includes(status);
}

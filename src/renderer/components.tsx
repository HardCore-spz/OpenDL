import { useMemo } from 'react';
import { BrandMark, Icon, type IconName } from './icons';
import { categoryFromName, formatBytes, formatEta, formatSpeed, percent, statusText } from './format';
import type { Category, DownloadJob } from '../shared/types';

export type View =
  | { kind: 'all' }
  | { kind: 'unfinished' }
  | { kind: 'finished' }
  | { kind: 'category'; value: Category };

const CATEGORY_ICON: Record<Category, IconName> = {
  video: 'video',
  music: 'music',
  documents: 'documents',
  programs: 'programs',
  compressed: 'compressed',
  general: 'general',
};

const CATEGORY_NAMES: Array<{ value: Category; label: string }> = [
  { value: 'video', label: 'Video' },
  { value: 'music', label: 'Nhạc' },
  { value: 'documents', label: 'Tài liệu' },
  { value: 'programs', label: 'Chương trình' },
  { value: 'compressed', label: 'File nén' },
  { value: 'general', label: 'Khác' },
];

export interface ToolbarProps {
  job: DownloadJob | null;
  search: string;
  onSearch: (value: string) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onAdd: () => void;
  onStart: () => void;
  onPause: () => void;
  onRefreshUrl: () => void;
  onRemove: () => void;
  onDelete: () => void;
  onOpen: () => void;
  onShowFolder: () => void;
  onOptions: () => void;
}

export function Toolbar(props: ToolbarProps) {
  const { job } = props;
  const canResume = Boolean(job && (job.status === 'paused' || job.status === 'error' || job.status === 'queued'));
  const canPause = Boolean(job && (job.status === 'downloading' || job.status === 'queued' || job.status === 'connecting'));
  const canOpen = Boolean(job && job.status === 'complete');
  const canRefresh = Boolean(job && job.status !== 'complete');

  return (
    <header className="toolbar">
      <div className="brand">
        <BrandMark />
        <div className="brand-text">
          <strong>OpenDL</strong>
          <span>Trình tải xuống đa kết nối</span>
        </div>
      </div>
      <div className="toolbar-sep" />
      <button className="tool" onClick={props.onAdd} title="Thêm URL (Ctrl+N)">
        <Icon name="add" size={20} />
        <span>Thêm URL</span>
      </button>
      <button className="tool" disabled={!canResume && !canOpen} onClick={props.onStart} title="Bắt đầu / mở file">
        <Icon name="play" size={20} />
        <span>Bắt đầu</span>
      </button>
      <button className="tool" disabled={!canPause} onClick={props.onPause} title="Tạm dừng">
        <Icon name="pause" size={20} />
        <span>Tạm dừng</span>
      </button>
      <button className="tool" disabled={!canRefresh} onClick={props.onRefreshUrl} title="Làm mới link tải (giữ file .part tải tiếp khi link hết hạn)">
        <span style={{ fontSize: 16, lineHeight: '20px' }}>↻</span>
        <span>Đổi link</span>
      </button>
      <button className="tool" disabled={!job} onClick={props.onRemove} title="Bỏ khỏi danh sách (giữ file trên đĩa)">
        <Icon name="remove" size={20} />
        <span>Bỏ khỏi DS</span>
      </button>
      <button className="tool tool-danger" disabled={!job} onClick={props.onDelete} title="Xoá file vào Recycle Bin">
        <Icon name="trash" size={20} />
        <span>Xoá file</span>
      </button>
      <div className="toolbar-sep" />
      <button className="tool" disabled={!canOpen} onClick={props.onOpen} title="Mở file đã tải">
        <Icon name="open" size={20} />
        <span>Mở file</span>
      </button>
      <button className="tool" disabled={!job} onClick={props.onShowFolder} title="Mở thư mục chứa file">
        <Icon name="folder" size={20} />
        <span>Thư mục</span>
      </button>
      <div className="toolbar-spacer" />
      <input
        className="toolbar-search"
        type="search"
        value={props.search}
        onChange={(e) => props.onSearch(e.target.value)}
        placeholder="Tìm file, URL..."
        aria-label="Tìm kiếm tải xuống"
      />
      <button
        className="tool"
        onClick={props.onToggleTheme}
        title={props.theme === 'dark' ? 'Chuyển sang giao diện Sáng' : 'Chuyển sang giao diện Tối (Dark Theme)'}
      >
        <span style={{ fontSize: 16, lineHeight: '20px' }}>{props.theme === 'dark' ? '☀' : '☾'}</span>
        <span>{props.theme === 'dark' ? 'Sáng' : 'Tối'}</span>
      </button>
      <button className="tool" onClick={props.onOptions} title="Cấu hình (Ctrl+O)">
        <Icon name="settings" size={20} />
        <span>Tuỳ chọn</span>
      </button>
    </header>
  );
}

export interface SidebarProps {
  jobs: DownloadJob[];
  view: View;
  onChange: (view: View) => void;
}

export function Sidebar({ jobs, view, onChange }: SidebarProps) {
  const counts = useMemo(() => {
    const perCategory: Record<string, number> = {};
    let unfinished = 0;
    let finished = 0;
    for (const job of jobs) {
      const category = job.category ?? categoryFromName(job.fileName);
      perCategory[category] = (perCategory[category] ?? 0) + 1;
      if (job.status === 'complete') finished += 1;
      else unfinished += 1;
    }
    return { perCategory, unfinished, finished, all: jobs.length };
  }, [jobs]);

  const is = (kind: string, value?: string) =>
    view.kind === kind && (value === undefined || (view.kind === 'category' && view.value === value));

  return (
    <aside className="sidebar">
      <nav>
        <button className={`tree-row ${is('all') ? 'active' : ''}`} onClick={() => onChange({ kind: 'all' })}>
          <Icon name="all" />
          <span>Tất cả tải xuống</span>
          <em>{counts.all}</em>
        </button>
        <button
          className={`tree-row indent ${is('unfinished') ? 'active' : ''}`}
          onClick={() => onChange({ kind: 'unfinished' })}
        >
          <Icon name="unfinished" />
          <span>Chưa xong</span>
          <em>{counts.unfinished}</em>
        </button>
        <button
          className={`tree-row indent ${is('finished') ? 'active' : ''}`}
          onClick={() => onChange({ kind: 'finished' })}
        >
          <Icon name="finished" />
          <span>Đã xong</span>
          <em>{counts.finished}</em>
        </button>
      </nav>
      <div className="sidebar-title">Danh mục</div>
      <nav>
        {CATEGORY_NAMES.map((category) => (
          <button
            key={category.value}
            className={`tree-row ${is('category', category.value) ? 'active' : ''}`}
            onClick={() => onChange({ kind: 'category', value: category.value })}
          >
            <Icon name={CATEGORY_ICON[category.value]} />
            <span>{category.label}</span>
            <em>{counts.perCategory[category.value] ?? 0}</em>
          </button>
        ))}
      </nav>
      <div className="sidebar-foot">
        <span>Tải 8 kết nối/file</span>
        <span>Giữ file .part khi tạm dừng</span>
      </div>
    </aside>
  );
}

export interface JobTableProps {
  jobs: DownloadJob[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onActivate: (job: DownloadJob) => void;
}

export function JobTable({ jobs, selectedId, onSelect, onActivate }: JobTableProps) {
  if (jobs.length === 0) {
    return (
      <div className="empty">
        <BrandMark size={46} />
        <h3>Chưa có tải xuống nào</h3>
        <p>Nhấn “Thêm URL” hoặc kéo–thả một đường link vào cửa sổ để bắt đầu.</p>
      </div>
    );
  }

  return (
    <div className="table-wrap">
      <table className="jobs">
        <thead>
          <tr>
            <th className="col-name">Tên file</th>
            <th className="col-size">Kích thước</th>
            <th className="col-status">Trạng thái</th>
            <th className="col-eta">Còn lại</th>
            <th className="col-speed">Tốc độ</th>
            <th className="col-desc">Mô tả</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => {
            const category = job.category ?? categoryFromName(job.fileName);
            const progress = percent(job);
            return (
              <tr
                key={job.id}
                className={`${job.id === selectedId ? 'selected' : ''} status-${job.status}`}
                onClick={() => onSelect(job.id)}
                onDoubleClick={() => onActivate(job)}
                title={job.error ?? job.url}
              >
                <td className="col-name">
                  <span className={`file-icon cat-${category}`}>
                    <Icon name={CATEGORY_ICON[category]} size={15} />
                  </span>
                  <span className="file-name">{job.fileName || '(chưa xác định)'}</span>
                  {job.status !== 'complete' && job.totalBytes > 0 && (
                    <span className="row-progress">
                      <span style={{ width: `${progress}%` }} />
                    </span>
                  )}
                </td>
                <td className="col-size num">{job.totalBytes ? formatBytes(job.totalBytes) : '—'}</td>
                <td className={`col-status st-${job.status}`}>
                  {job.status === 'error' && <Icon name="alert" size={13} />}
                  {job.status === 'downloading' && <span className="pulse-dot" />}
                  {statusText(job)}
                </td>
                <td className="col-eta num">{formatEta(job)}</td>
                <td className="col-speed num">{formatSpeed(job.speed)}</td>
                <td className="col-desc" title={job.url}>
                  {job.description}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SegmentGrid({ job }: { job: DownloadJob }) {
  if (job.segments.length === 0) {
    return <div className="segments empty-segments">Chưa có thông tin kết nối — job chưa bắt đầu.</div>;
  }
  return (
    <div className="segments">
      {job.segments.map((segment) => {
        const length = segment.end >= 0 ? segment.end - segment.start + 1 : 0;
        const ratio = length > 0 ? Math.min(1, segment.done / length) : 0;
        const active = job.status === 'downloading' && (length === 0 || segment.done < length);
        return (
          <div
            key={segment.index}
            className={`segment ${active ? 'active' : ''} ${ratio >= 1 ? 'full' : ''}`}
            title={`Kết nối ${segment.index + 1}: ${formatBytes(segment.done)} / ${length ? formatBytes(length) : '?'}`}
          >
            <span style={{ width: `${ratio * 100}%` }} />
          </div>
        );
      })}
    </div>
  );
}

export function DetailsPanel({
  job,
  onCopy,
}: {
  job: DownloadJob | null;
  onCopy?: (label: string, value: string) => void;
}) {
  if (!job) {
    return (
      <section className="details details-empty">
        <span>Chọn một mục trong danh sách để xem chi tiết và trạng thái từng kết nối.</span>
      </section>
    );
  }
  const activeConnections = job.segments.filter((segment) => segment.end < 0 || segment.done < segment.end - segment.start + 1).length;
  const copy = (label: string, value?: string) => {
    if (!value || value === '—') return;
    onCopy?.(label, value);
  };
  const sourceText =
    job.kind === 'hls'
      ? `HLS — tải segment rồi ghép${job.note ? ` · ${job.note}` : ''}`
      : job.kind === 'ytdlp'
        ? `Media (${job.mediaExtractor || 'yt-dlp'})${job.note ? ` · ${job.note}` : ''}`
        : job.kind === 'relay'
          ? `Trình duyệt → OpenDL${job.note ? ` · ${job.note}` : ''}`
          : undefined;
  const etagText = job.etag ?? job.lastModified;

  return (
    <section className="details">
      <div className="details-info">
        <dl>
          <div>
            <dt>URL</dt>
            <dd
              className="ellipsis copyable"
              title={`Nhấn để sao chép: ${job.url}`}
              onClick={() => copy('URL', job.url)}
            >
              {job.url}
            </dd>
          </div>
          <div>
            <dt>Lưu tại</dt>
            <dd
              className={`ellipsis ${job.savePath ? 'copyable' : ''}`}
              title={job.savePath ? `Nhấn để sao chép: ${job.savePath}` : undefined}
              onClick={() => copy('đường dẫn lưu', job.savePath)}
            >
              {job.savePath || '—'}
            </dd>
          </div>
          <div>
            <dt>Đã tải</dt>
            <dd
              className="copyable"
              title="Nhấn để sao chép dung lượng"
              onClick={() =>
                copy(
                  'dung lượng',
                  `${formatBytes(job.bytesDone) || '0 B'}${job.totalBytes ? ` / ${formatBytes(job.totalBytes)}` : ''}`,
                )
              }
            >
              {formatBytes(job.bytesDone) || '0 B'}
              {job.totalBytes ? ` / ${formatBytes(job.totalBytes)}` : ''}
            </dd>
          </div>
          <div>
            <dt>Tải tiếp</dt>
            <dd>
              {job.kind === 'hls'
                ? 'Không (HLS tải lại từ đầu)'
                : job.kind === 'ytdlp'
                  ? 'Có (yt-dlp --continue)'
                  : job.resumeSupported
                    ? 'Có (Range + If-Range)'
                    : 'Không (một luồng)'}
            </dd>
          </div>
          {sourceText && (
            <div>
              <dt>Nguồn</dt>
              <dd className="ellipsis copyable" title={`Nhấn để sao chép: ${sourceText}`} onClick={() => copy('nguồn', sourceText)}>
                {sourceText}
              </dd>
            </div>
          )}
          <div>
            <dt>ETag</dt>
            <dd
              className={`ellipsis ${etagText ? 'copyable' : ''}`}
              title={etagText ? `Nhấn để sao chép: ${etagText}` : undefined}
              onClick={() => copy('ETag', etagText)}
            >
              {etagText ?? '—'}
            </dd>
          </div>
          {job.error && (
            <div>
              <dt>Lỗi</dt>
              <dd
                className="danger ellipsis copyable"
                title={`Nhấn để sao chép lỗi: ${job.error}`}
                onClick={() => copy('thông báo lỗi', job.error)}
              >
                {job.error}
              </dd>
            </div>
          )}
        </dl>
      </div>
      <div className="details-segments">
        <div className="segments-head">
          <span>Kết nối</span>
          <span>
            {job.status === 'downloading' ? `${activeConnections}/${job.segments.length} đang chạy` : `${job.segments.length} đoạn`}
          </span>
        </div>
        <SegmentGrid job={job} />
        <div className="segments-legend">
          <span><i className="dot done" /> xong</span>
          <span><i className="dot running" /> đang tải</span>
          <span><i className="dot idle" /> chờ</span>
        </div>
      </div>
    </section>
  );
}

export interface StatusBarProps {
  jobs: DownloadJob[];
  samples: number[];
  speedLimitKBps: number;
}

export function StatusBar({ jobs, samples, speedLimitKBps }: StatusBarProps) {
  const downloading = jobs.filter((job) => job.status === 'downloading');
  const queued = jobs.filter((job) => job.status === 'queued').length;
  const speed = jobs.reduce((sum, job) => sum + (job.status === 'downloading' ? job.speed : 0), 0);
  const connections = downloading.reduce(
    (sum, job) => sum + job.segments.filter((segment) => segment.end < 0 || segment.done < segment.end - segment.start + 1).length,
    0,
  );
  const totalDone = jobs.reduce((sum, job) => sum + job.bytesDone, 0);
  const path = buildSparkline(samples);

  return (
    <footer className="statusbar">
      <div className="status-left">
        <span>{downloading.length} đang tải</span>
        <span className="dim">·</span>
        <span>{queued} trong hàng đợi</span>
        <span className="dim">·</span>
        <span>{connections} kết nối</span>
      </div>
      <div className="status-mid">
        <svg className="spark" viewBox="0 0 160 24" preserveAspectRatio="none" aria-hidden="true">
          <path d={path.area} className="spark-area" />
          <path d={path.line} className="spark-line" />
        </svg>
        <strong>{formatSpeed(speed) || '0 B/s'}</strong>
      </div>
      <div className="status-right">
        <span>Đã tải: {formatBytes(totalDone) || '0 B'}</span>
        <span className="dim">·</span>
        <span>{speedLimitKBps > 0 ? `Giới hạn ${speedLimitKBps} KB/s` : 'Không giới hạn tốc độ'}</span>
      </div>
    </footer>
  );
}

function buildSparkline(samples: number[]): { line: string; area: string } {
  const values = samples.length > 1 ? samples : [0, 0];
  const max = Math.max(...values, 1);
  const step = 160 / (values.length - 1);
  const points = values.map((value, index) => {
    const x = index * step;
    const y = 22 - (value / max) * 20;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return {
    line: `M${points.join(' L')}`,
    area: `M0,24 L${points.join(' L')} L160,24 Z`,
  };
}

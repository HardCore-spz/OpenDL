import { useEffect, useState } from 'react';
import type { ExtensionInfo } from '../shared/types';

export interface ExtensionBridgeOps {
  extensionInfo: () => Promise<ExtensionInfo>;
  openExtensionFolder: () => Promise<{ ok: boolean; error?: string }>;
  openExtensionsPage: (browserId: string) => Promise<{ ok: boolean; error?: string }>;
  launchBrowserWithExtension: (browserId: string) => Promise<{ ok: boolean; error?: string }>;
}

export function ExtensionDialog({
  ops,
  onClose,
}: {
  ops: ExtensionBridgeOps;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<ExtensionInfo | null>(null);
  const [message, setMessage] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  useEffect(() => {
    ops
      .extensionInfo()
      .then(setInfo)
      .catch((err: unknown) => setMessage({ text: String(err), kind: 'err' }));
    // Chỉ đọc một lần khi mở hộp thoại.
  }, []);

  const run = async (label: string, action: () => Promise<{ ok: boolean; error?: string }>) => {
    try {
      const result = await action();
      setMessage(
        result.ok
          ? { text: `${label}: đã thực hiện`, kind: 'ok' }
          : { text: result.error ?? 'Không thực hiện được', kind: 'err' },
      );
    } catch (err) {
      setMessage({ text: String(err), kind: 'err' });
    }
  };

  return (
    <div className="modal-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal modal-wide" role="dialog" aria-label="Cài extension trình duyệt">
        <div className="modal-head">
          <h2>Cài extension trình duyệt</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Đóng">
            ✕
          </button>
        </div>

        <div className="modal-body">
          <p className="hint">
            OpenDL đã đóng gói sẵn extension “OpenDL – Tải video”. Chrome/Edge không cho ứng dụng tự bật
            extension (vì lý do bảo mật), nên chỉ cần 3 bước — xong một lần là dùng mãi.
          </p>

          <div className="ext-path">
            <span>Thư mục extension</span>
            <code>{info?.dir ?? '...'}</code>
            <button className="btn" onClick={() => void run('Mở thư mục', ops.openExtensionFolder)}>
              Mở thư mục
            </button>
          </div>

          <ol className="ext-steps">
            <li>Bấm “Mở trang Extensions” cho trình duyệt bạn đang dùng.</li>
            <li>Bật <strong>Developer mode</strong> → <strong>Load unpacked</strong> → chọn thư mục ở trên.</li>
            <li>Mở lại trang có video: panel “Tải video này” hiện ở góc dưới phải.</li>
          </ol>

          <div className="ext-browsers">
            {(info?.browsers ?? []).length === 0 && (
              <p className="hint">Không tìm thấy Chrome/Edge/Cốc Cốc — bạn vẫn có thể cài thủ công từ thư mục trên.</p>
            )}
            {(info?.browsers ?? []).map((browser) => (
              <div className="ext-browser" key={browser.id}>
                <div className="ext-browser-name">
                  <strong>{browser.name}</strong>
                  <span className="ellipsis" title={browser.path}>
                    {browser.path}
                  </span>
                </div>
                <button className="btn" onClick={() => void run('Mở trang Extensions', () => ops.openExtensionsPage(browser.id))}>
                  Mở trang Extensions
                </button>
                <button
                  className="btn primary"
                  onClick={() => void run('Mở kèm extension', () => ops.launchBrowserWithExtension(browser.id))}
                >
                  Mở kèm extension
                </button>
              </div>
            ))}
          </div>

          <p className="hint">
            “Mở kèm extension” chạy trình duyệt với cờ <code>--load-extension</code>. Chrome sẽ bỏ qua cờ này nếu
            trình duyệt đang chạy sẵn — khi đó hãy thoát hẳn Chrome rồi bấm lại, hoặc cài bằng 3 bước trên.
          </p>

          <p className="hint">
            Extension gửi link tới <code>http://127.0.0.1:{info?.port ?? 47823}</code>; app phải đang mở.
          </p>

          {message && <div className={`ext-message ${message.kind}`}>{message.text}</div>}
        </div>

        <div className="modal-foot">
          <span className="dim">Extension nằm trong thư mục cài của OpenDL</span>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            Xong
          </button>
        </div>
      </div>
    </div>
  );
}

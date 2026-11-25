# OpenDL

Trình quản lý tải xuống nhiều kết nối cho Windows, giao diện theo thói quen dùng IDM
(toolbar → cây danh mục → bảng tải → dải kết nối → thanh trạng thái).

## Lệnh

```bash
npm install
npm run dev        # build rồi mở app
npm test           # test engine (Range, resume, retry, queue, persistence)
npm run package    # build bộ cài NSIS + bản portable vào release/
```

## Tính năng

- Tải phân đoạn 1–8 kết nối/file, hàng đợi 1–8 file song song (hai cài đặt độc lập).
- Probe bằng `GET Range: bytes=0-0`: chỉ tách đoạn khi server trả `206` + `Content-Range` hợp lệ.
  Server trả `200` (bỏ qua Range) → tự chuyển sang tải một luồng, UI hiện "Tải tiếp: Không".
- Tải vào `<tên>.part`; checkpoint `fsync` file trước khi ghi `bytesDone` vào `jobs.json`.
- Resume bằng `If-Range` với ETag mạnh hoặc `Last-Modified`; nguồn đổi → tải lại từ đầu.
- Retry mạng/429/5xx có tôn trọng `Retry-After`; pause huỷ cả request đang chạy lẫn retry đã hẹn.
- **HLS (.m3u8)**: tự đọc master/media playlist, tải song song từng segment, giải mã AES-128,
  ghép lại và đóng gói MP4 bằng ffmpeg (`-c copy`); có audio rendition riêng thì mux video+audio.
  Không có ffmpeg vẫn ghép được fMP4, còn TS thì lưu `.ts`.
- **Extension trình duyệt** (`extension/`): panel “Tải video này” ngay trên trang có video/HLS,
  gửi link (kèm Referer/Cookie) sang app qua `127.0.0.1:47823`.
- **Bỏ khỏi DS** = bỏ khỏi danh sách, giữ file. **Xoá file** = đưa file vào Recycle Bin.
- Giới hạn tốc độ toàn cục, thư mục theo danh mục, bắt link clipboard (tuỳ chọn), khay hệ thống,
  khởi động cùng Windows, kéo–thả link vào cửa sổ.

## Nơi lưu dữ liệu

- Bản cài: `%APPDATA%\OpenDL\` (`jobs.json`, `settings.json`).
- Bản portable: chạy không cần cài. Nếu ghi được, dữ liệu nằm trong `OpenDL-data\` **cạnh file .exe**
  (mang theo USB được); nếu không ghi được thì quay về `%APPDATA%\OpenDL\`.
  Đặt file rỗng `portable.flag` cạnh `.exe` để buộc chế độ portable.
- File tải mặc định: `%USERPROFILE%\Downloads\OpenDL\<Danh mục>`.

## Extension (Chrome / Edge / Cốc Cốc)

Extension đã được **đóng gói sẵn trong app**: `resources\extension` cạnh `OpenDL.exe`
(bản dev: thư mục `extension/`).

1. Trong app: **Tuỳ chọn → Cài extension trình duyệt...** (hoặc menu **Tuỳ chọn → Cài extension…**).
2. Bấm **Mở trang Extensions** → bật **Developer mode** → **Load unpacked** → chọn thư mục app chỉ ra.
   Hoặc bấm **Mở kèm extension** để chạy trình duyệt với `--load-extension` (trình duyệt phải đang đóng).
3. Mở lại trang có video: panel **“Tải video này”** hiện ở góc dưới bên phải.

Cổng nhận link chỉ bind `127.0.0.1:47823` và chỉ chấp nhận `Origin: chrome-extension://…` /
`moz-extension://…`, nên trang web lạ không gửi được link.

## Giới hạn đã biết

- Chưa ký số nên Windows SmartScreen sẽ cảnh báo "Unknown publisher".
- Video phát bằng MSE/DRM hoặc có chữ ký (Netflix, YouTube) không lấy được link trực tiếp; HLS
  thường gặp ở site phim/truyền hình, còn YouTube thì không.
- HLS chưa hỗ trợ `SAMPLE-AES` (DRM) và chưa ghép phụ đề/VTT.
- Không có: torrent, FTP.
- Tốc độ phụ thuộc máy chủ; site chặn Range/nhiều kết nối sẽ báo lỗi rõ và không để lại file rác.

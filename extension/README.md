# OpenDL – extension bắt video

Khi lướt web, extension phát hiện video/HLS trong tab và hiện panel **“Tải video này”**
(góc dưới bên phải), gửi link sang app OpenDL đang chạy để tải.

## Cài (Chrome / Edge / Cốc Cốc)

1. Mở `chrome://extensions` (Edge: `edge://extensions`), bật **Developer mode**.
2. **Load unpacked** → chọn thư mục `extension/` này.
3. Mở app OpenDL trước (để cổng `127.0.0.1:47823` hoạt động), rồi mở trang có video.

## Cách hoạt động

- `background.js` nghe `webRequest` và ghi lại `.m3u8` / `.mp4` / `.webm`… theo từng tab
  (bỏ qua segment `.ts`/`.m4s` để không rác danh sách).
- `content.js` hiện panel khi tab có media; bấm **Tải video này** → gửi `{url, referer, cookie}`
  tới app. Với HLS, app tải playlist, tải song song các segment rồi ghép (có ffmpeg → MP4).
- `popup.js` liệt kê toàn bộ nguồn media của tab và trạng thái kết nối app.

## Bảo mật

- Cổng chỉ bind `127.0.0.1` và **chỉ chấp nhận Origin `chrome-extension://…`/`moz-extension://…`**.
  Trang web không tự đặt được Origin và POST JSON sẽ bị preflight chặn, nên site lạ không gửi được link.
- Cookie chỉ lấy được cookie không HttpOnly của trang hiện tại; nhiều CDN chỉ cần `Referer`.

## Giới hạn

- Video phát bằng MSE/DRM (Netflix, Spotify, YouTube có chữ ký) không lấy được link trực tiếp.
- Chưa có nút tải cho video blob trong trang; chỉ bắt được URL mà trình duyệt thực sự gọi.

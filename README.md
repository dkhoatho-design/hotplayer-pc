# HotPlayer — Hi-Fi Music & Media Center

Ứng dụng Desktop dành cho Windows giúp quản lý thư viện âm thanh Hi-Res, DSD, Video đa định dạng, phát nội dung YouTube, stream từ Google Drive / OneDrive và chuyển đổi mượt mà giữa **4 giao diện máy phát** mà không gián đoạn nhạc.

## Tính năng nổi bật

- **4 giao diện máy phát chuyển đổi tức thì (chung 1 hàng đợi & bộ giải mã):**
  1. **Modern Minimal**: Tối giản hiện đại, phổ âm thanh FFT Spectrum 60fps & thông số Signal Path.
  2. **Vinyl Turntable**: Đĩa than xoay 33⅓ RPM, kim đọc tự hạ/nhấc theo trạng thái phát, tùy chọn tiếng kim đĩa than analog.
  3. **Reel-to-Reel**: Hai cuộn băng NAB nhôm phay quay đồng bộ, màn hình OLED đếm thời gian, đôi đồng hồ kim **Analog VU Meter L/R** thật theo tín hiệu âm thanh.
  4. **Cassette Deck**: Băng cassette trong suốt với 2 bánh răng quay, thanh tiến trình băng từ, 4 màu vỏ băng tùy chỉnh & đôi VU Meter analog.
- **Quản lý thư viện & Bộ sưu tập (SQLite):**
  - Tự động đọc metadata kỹ thuật (Sample Rate, Bit Depth, Bitrate, ảnh bìa nhúng/thư mục) cho `DSF`, `DFF` (DSD64/128/256), `FLAC`, `WAV`, `AIFF`, `ALAC`, `APE`, `MP3`, `AAC/M4A`, `OGG/Opus`, `WMA` và Video (`MP4`, `MKV`, `MOV`, `AVI`, `WebM`, `TS`, kèm phụ đề `.srt`/`.vtt`).
  - **Smart Collections** tự động: `DSD Collection`, `Hi-Res 24-bit`, `Lossless Archive`, `Yêu thích`, `Nghe gần đây`.
  - Tạo, quản lý bộ sưu tập / playlist cá nhân.
- **Equalizer 10-Band Hi-Fi DSP**: Cân bằng âm thanh thời gian thực kèm 6 cấu hình mẫu audiophile.
- **YouTube IFrame Player**: Dán link hoặc Video ID để phát và lưu danh sách ngay trong ứng dụng.
- **Cloud Streaming (Google Drive & OneDrive)**: Hỗ trợ stream HTTP Range qua API v3 / Microsoft Graph và tự động phát hiện thư mục đồng bộ OneDrive/Google Drive trên Windows.

## Cách khởi chạy

1. Nhấn đúp vào **`AURELIA.bat`** để mở cửa sổ ứng dụng Desktop ngay lập tức.
2. *(Tùy chọn cho DSD / APE / MKV / WASAPI Exclusive DAC)*: Nhấn đúp **`install-engines.bat`** để cài đặt tự động **FFmpeg** và **mpv** qua Windows `winget`, sau đó mở lại AURELIA.

## Phím tắt

- `Space`: Phát / Tạm dừng
- `←` / `→`: Tua lùi / tiến 5 giây
- `1` / `2` / `3` / `4`: Đổi nhanh giữa Modern / Vinyl / Reel-to-Reel / Cassette

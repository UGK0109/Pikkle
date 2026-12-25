# 응전송 (EungSend) v2 — PC ↔ 폰·태블릿 Wi-Fi 파일 전송

같은 집 Wi-Fi에서 **PC의 큰 동영상·파일을 아이패드/아이폰/안드로이드로 바로 재생·저장**하고,
**폰의 사진·영상을 PC로 바로 보내는** 가벼운 Windows 프로그램(`응전송.exe`)입니다.
인터넷 연결 없이 동작하고, 파일 크기 제한이 없으며, 공유 파일을 복사하지 않습니다.

## v2 새 기능
1. **양쪽 실시간 진행 그래프** — 휴대폰에서 `저장`을 누르면 화면 아래에 큰 `%` + 막대 그래프 + 속도 스파크라인(그래프) +
   `MB / MB` + `MB/s` + 남은 시간 + `취소` 버튼이 뜹니다. PC 화면에도 `실시간 전송 현황`(진행률 막대 + `%` +
   속도 스파크라인)이 표시돼 다운로드·업로드·MP4 변환·ffmpeg 설치 진행률을 실시간으로 볼 수 있습니다.
   - 1.5 GB가 넘는 파일은 휴대기기 메모리(Blob)가 부족할 수 있어 **`진행률 보며 저장`** 과
     **`바로 저장 (대용량)`**(기기 기본 다운로드 폴더로 바로 받고 PC 화면 그래프에 진행률 표시) 중 선택할 수 있어요.
2. **똑똑한 MP4 변환 (H.264 + AAC + faststart)** — MKV·AVI 등은 휴대폰에서 안 열릴 수 있어요.
   이미 H.264/AAC MP4면 `✅ 바로 재생`으로 표시하고 변환을 건너뜁니다. 다른 형식은 **`🎬 MP4 변환`**을 누르면
   PC에서 MP4로 바꿔(1단계: 변환 % → 2단계: 다운로드 %) 바로 저장하거나 재생할 수 있고, 변환본은
   `<받은 폴더>/.eungsend_cache/`에 캐시되어 다시 변환하지 않습니다.
   - `ffmpeg`는 exe에 넣지 않아 응전송.exe는 ~20 MiB로 가볍습니다. PC 화면의 **`ffmpeg 자동 설치`** 버튼을 누르면
     공식 Windows 빌드(HTTPS)를 받아 `%LOCALAPPDATA%\EungSend\ffmpeg\bin`에 설치합니다(진행률 표시).
     설치 전에도 원본 저장은 100% 그대로 됩니다.
3. **폴더 정리** — 받은 폴더 안에 하위 폴더를 만들고(`＋ 새 폴더`), 휴대폰 업로드 시 **저장할 PC 폴더**를 고를 수 있어요.
   PC에서 `📁 폴더째 추가`한 공유 파일은 폴더 이름이 그룹 라벨로 휴대폰에 표시되고, 휴대폰 목록에서
   `📁 폴더` 칩으로 골라볼 수 있습니다. (아이폰·안드로이드 브라우저는 받은 파일을 항상 기기 기본 다운로드 폴더에 저장합니다 — OS 규정)

## 사용법
1. `응전송.exe` 더블클릭 → PC 화면에 QR 코드와 주소(`http://192.168.x.x:8765/`)가 표시됩니다.
2. 아이패드·폰 카메라로 QR을 찍거나 주소를 입력해 브라우저를 엽니다.
3. PC에서 **[＋ 파일 추가]** / **[📁 폴더째 추가]** → 폰 화면에 파일이 바로 나타납니다.
   - 영상: **[▶ 재생]** (HTML5 플레이어, 탐색(Range) 지원) · **[⬇ 저장]** · **[🎬 MP4 변환]**
   - 폰 → PC: **[⬆ 기기 → PC]** 탭 → 저장할 PC 폴더 선택 → **[여러 파일 선택]** → 진행률(%)·속도·남은 시간·그래프
4. 폰에서 보낸 파일은 PC의 `다운로드\응전송_받은파일` (또는 고른 하위 폴더)에 저장됩니다.

## 안전·보안
- 공유 목록에서 빼도 **PC 원본 파일은 절대 삭제되지 않습니다.**
- 파일 ID(무작위 12자)로만 접근하며 `../`, 절대경로, 드라이브 문자, 심볼릭 링크로 받은 폴더 밖에 접근할 수 없습니다.
- 하위 폴더 이름은 Windows 금지 문자를 정리하고 예약어(CON, NUL 등)·숨김 이름을 거부합니다.
- 필요하면 **[보안 PIN 사용 (4자리)]** — 켜면 폰에서 PIN을 입력해야 접속됩니다.
- 모든 UI(HTML/CSS/JS)는 서버에 내장되어 있어 외부 CDN·인터넷 없이 100% 오프라인 동작합니다.
  (ffmpeg 자동 설치는 사용자가 버튼을 눌렀을 때만 HTTPS로 공식 빌드를 받습니다.)

## 구성
| 파일 | 역할 |
|---|---|
| `server.py` | 핵심 서버 (stdlib `ThreadingHTTPServer`), Range 206 스트리밍, 스트리밍 업로드, 전송 진행률 추적(`/api/transfers`), 하위 폴더(`/api/folders`), 변환 작업 API(`/api/transcode`, `/api/jobs`, `/converted`), PIN 세션, 모바일 UI 제공 |
| `transcoder.py` | ffmpeg 자동 탐지·자동 설치(zip), ffprobe 스마트 프로브(호환성 판정), MP4 변환 작업 관리자 (stdlib 전용) |
| `ui.html` | 모바일 웹 UI (단일 파일, 외부 링크 0개) — 진행 그래프·취소·폴더 선택·MP4 변환 UI |
| `main.py` | PC GUI (tkinter + QR) · 실시간 전송 현황 스파크라인 · ffmpeg 설치 버튼 · 하위 폴더 관리 · LAN IP 자동 감지 · `--selftest` 자체 점검 |
| `test_server.py` | 로컬 서버 검증 38건 (stdlib unittest) |
| `test_ui_playwright.py` | 모바일 UI Playwright 검증 96건 (선택 — Playwright + ffmpeg 필요) |

## 개발자용
```bash
python main.py                        # PC GUI 실행 (기본 포트 8765, 사용 중이면 자동 대체)
python main.py --selftest report.json # 헤드리스 자체 점검 25건 (exe 안에서도 동작)
python test_server.py                 # 서버 검증 38건
python test_ui_playwright.py          # 모바일 UI 검증 96건 (playwright + ffmpeg 필요)
```
Windows 실행 파일 빌드: GitHub Actions `windows-latest`에서
`pyinstaller --onefile --windowed --name 응전송 --add-data "ui.html;." --add-data "transcoder.py;." --collect-submodules qrcode main.py`
(워크플로우: `downloads/build-windows-send.yml`)

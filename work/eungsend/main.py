#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""응전송 (EungSend) v2 — PC ↔ phone Wi-Fi file & video transfer desktop app.

Double-click 응전송.exe → pick shared files → scan QR (or type the URL) on your
iPad / iPhone / Android on the same Wi-Fi → stream videos or download / upload files.
v2 adds: live transfer progress graphs (both sides), smart MP4 transcoding with
one-click ffmpeg install, and receive subfolders.

--selftest [report.json] runs every check headlessly and writes a JSON report
(used by the GitHub Actions Windows build to verify the real .exe).
"""
from __future__ import annotations

import argparse
import base64
import http.client
import io
import ipaddress
import json
import os
import platform
import queue
import random
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import server as core  # noqa: E402

APP_TITLE = "응전송 — PC↔폰 Wi-Fi 전송"


def _run_flags() -> int:
    if os.name == "nt":
        return getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return 0


# ---------------------------------------------------------------------------
# LAN IP detection / QR
# ---------------------------------------------------------------------------
def detect_lan_ips() -> list[str]:
    """Return likely LAN IPv4 addresses, Wi-Fi/Ethernet private ones first."""
    found: list[str] = []

    def add(ip: str | None):
        if not ip:
            return
        try:
            a = ipaddress.ip_address(ip)
        except ValueError:
            return
        if a.version != 4 or a.is_loopback or a.is_link_local or a.is_unspecified or a.is_multicast:
            return
        if ip not in found:
            found.append(ip)

    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            add(info[4][0])
    except Exception:
        pass
    for target in ("8.8.8.8", "10.255.255.255", "192.168.0.1"):
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.2)
            s.connect((target, 80))
            add(s.getsockname()[0])
            s.close()
        except Exception:
            pass

    def score(ip: str):
        if ip.startswith("192.168."):
            return 0
        if ip.startswith("10."):
            return 1
        if ip.startswith("172."):
            return 2
        return 3

    found.sort(key=score)
    return found or ["127.0.0.1"]


def make_qr_image(url: str, size: int = 232):
    """Crisp QR code as a PIL RGB image (no external files, 100% offline)."""
    import qrcode
    from PIL import Image
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=2)
    qr.add_data(url)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#1e1b4b", back_color="#ffffff").get_image().convert("RGB")
    if img.size[0] != size:
        img = img.resize((size, size), Image.NEAREST)
    return img


def qr_png_bytes(url: str, size: int = 232) -> bytes:
    buf = io.BytesIO()
    make_qr_image(url, size).save(buf, format="PNG")
    return buf.getvalue()


def open_folder(path: Path):
    """Open a folder in the OS file manager."""
    p = str(path)
    try:
        if os.name == "nt":
            os.startfile(p)  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", p])
        else:
            subprocess.Popen(["xdg-open", p])
    except Exception:
        pass


# ---------------------------------------------------------------------------
# --selftest (headless; also runs inside the packaged windowed .exe)
# ---------------------------------------------------------------------------
def _safe_print(*a):
    try:
        if sys.stdout is not None:
            print(*a, flush=True)
    except Exception:
        pass


def run_selftest(report_path: str | None = None, ui_loader=None) -> int:
    ui_loader = ui_loader or core.load_ui_html
    checks: list[dict] = []
    t0 = time.time()

    def check(name: str, fn):
        try:
            detail = fn()
            checks.append({"name": name, "ok": True, "detail": detail if isinstance(detail, str) else json.dumps(detail, ensure_ascii=False)})
        except Exception as e:  # noqa: BLE001
            checks.append({"name": name, "ok": False, "detail": f"{type(e).__name__}: {e}"})

    def expect(cond, msg):
        if not cond:
            raise AssertionError(msg)

    tmp = Path(tempfile.mkdtemp(prefix="eungsend-selftest-"))
    shared_dir = tmp / "share"
    recv_dir = tmp / "받은파일"
    shared_dir.mkdir()
    recv_dir.mkdir()

    # 2.5 MB video-like binary with a Korean filename
    video_name = "테스트 영상 2026.mp4"
    video_path = shared_dir / video_name
    data = bytes((i * 37 + 11) & 0xFF for i in range(2_500_000))
    video_path.write_bytes(data)

    notes = None  # noqa: F841
    events: list[dict] = []
    state = core.ShareState(receive_dir=recv_dir, log_cb=lambda ev: events.append(ev))
    srv = core.EungServer(state, ui_loader=ui_loader, host="127.0.0.1", port=core.DEFAULT_PORT)
    port_holder: dict = {"port": None}
    stop_probe: dict = {}

    def conn():
        return http.client.HTTPConnection("127.0.0.1", port_holder["port"], timeout=20)

    def req(method: str, path: str, headers: dict | None = None, body: bytes | None = None):
        c = conn()
        try:
            c.request(method, path, body=body, headers=headers or {})
            r = c.getresponse()
            payload = r.read()
            return r.status, {k.lower(): v for k, v in r.getheaders()}, payload
        finally:
            c.close()

    def raw_http(path: str) -> tuple[int, str]:
        with socket.create_connection(("127.0.0.1", port_holder["port"]), timeout=10) as s:
            s.sendall(f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n".encode("ascii"))
            buf = b""
            while b"\r\n\r\n" not in buf and len(buf) < 65536:
                chunk = s.recv(4096)
                if not chunk:
                    break
                buf += chunk
        head = buf.split(b"\r\n\r\n", 1)[0].decode("latin-1", "replace")
        status_line = head.split("\r\n", 1)[0]
        return int(status_line.split(" ")[1]), head

    try:
        # ---- server start + port auto-fallback ----
        def _start():
            blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            blocker.bind(("127.0.0.1", 0))
            blocker.listen(1)
            busy_port = blocker.getsockname()[1]
            p = srv.start(host="127.0.0.1", port=busy_port)
            try:
                expect(p != busy_port, f"expected fallback port, got {p}")
                expect(srv.running, "server not running")
                port_holder["port"] = p
                return f"busy {busy_port} → bound {p}"
            finally:
                blocker.close()
        check("server_start_autofallback", _start)

        # ---- UI HTML ----
        def _ui():
            st, hd, body = req("GET", "/")
            html = body.decode("utf-8")
            expect(st == 200, f"status {st}")
            expect("응전송" in html, "title missing")
            expect("여러 파일 선택" in html, "upload picker missing")
            expect("X-Filename" in html, "upload header missing")
            expect("X-Folder" in html, "folder upload header missing")
            expect("진행률 보며 저장" in html, "large-file stream save choice missing")
            expect("AbortController" in html, "download cancel missing")
            expect("새 폴더" in html, "new folder UI missing")
            expect("ffmpeg" in html, "ffmpeg hint missing")
            expect("spark" in html, "progress sparkline graph missing")
            expect(re.search(r"<script[^>]*\ssrc\s*=", html, re.I) is None, "external script found")
            expect(re.search(r"<link[^>]*\shref\s*=", html, re.I) is None, "external link found")
            expect("http://" not in html and "https://" not in html, "external URL in UI")
            expect("eval(" not in html, "eval found")
            expect(len(html) > 8000, f"html too small: {len(html)}")
            return f"{len(html)} chars, no external refs"
        check("ui_html_offline", _ui)

        # ---- add shared file + list ----
        shared_id: dict = {}

        def _add():
            res = state.add_paths([str(video_path)])
            expect(res["added"] == 1, f"add result {res}")
            st, _, body = req("GET", "/api/files")
            expect(st == 200, f"status {st}")
            files = json.loads(body)["files"]
            match = [f for f in files if f["name"] == video_name]
            expect(len(match) == 1, "shared file not listed")
            f = match[0]
            expect(f["size"] == len(data), "size mismatch")
            expect(f["source"] == "shared" and f["category"] == "video" and f["playable"], f"meta {f}")
            shared_id["id"] = f["id"]
            return f"id={f['id']} size={f['size']} category={f['category']}"
        check("api_files_list", _add)

        # ---- Korean filename download (RFC 5987) ----
        def _download():
            st, hd, body = req("GET", f"/dl/{shared_id['id']}")
            expect(st == 200, f"status {st}")
            expect(body == data, "byte mismatch")
            cd = hd.get("content-disposition", "")
            enc = urllib.parse.quote(video_name, safe="")
            expect("attachment" in cd, cd)
            expect(f"filename*=UTF-8''{enc}" in cd, cd)
            expect(hd.get("content-length") == str(len(data)), "content-length")
            expect(hd.get("accept-ranges") == "bytes", "accept-ranges")
            return cd
        check("korean_download_rfc5987", _download)

        # ---- Range 206 ----
        def _range():
            st, hd, body = req("GET", f"/dl/{shared_id['id']}", {"Range": "bytes=100-199"})
            expect(st == 206, f"status {st}")
            expect(hd.get("content-range") == f"bytes 100-199/{len(data)}", str(hd.get("content-range")))
            expect(body == data[100:200], "range slice mismatch")
            expect(len(body) == 100, "range length")
            st2, hd2, body2 = req("GET", f"/dl/{shared_id['id']}", {"Range": "bytes=-16"})
            expect(st2 == 206 and body2 == data[-16:], "suffix range failed")
            st3, hd3, body3 = req("GET", f"/dl/{shared_id['id']}", {"Range": f"bytes={len(data)}-"})
            expect(st3 == 416 and "bytes */" in hd3.get("content-range", ""), f"416 failed: {st3}")
            return "bytes=100-199 → 206 exact; suffix & 416 OK"
        check("range_206", _range)

        # ---- inline stream + Range ----
        def _stream():
            st, hd, _ = req("HEAD", f"/stream/{shared_id['id']}")
            expect(st == 200, f"head status {st}")
            expect(hd.get("content-disposition", "").startswith("inline"), hd.get("content-disposition", ""))
            expect(hd.get("content-type") == "video/mp4", hd.get("content-type", ""))
            st2, hd2, body2 = req("GET", f"/stream/{shared_id['id']}", {"Range": "bytes=0-63"})
            expect(st2 == 206, f"status {st2}")
            expect(body2 == data[:64], "stream slice mismatch")
            expect(hd2.get("content-type") == "video/mp4", hd2.get("content-type", ""))
            return "inline video/mp4, Range → 206"
        check("stream_inline_206", _stream)

        # ---- streaming upload (raw body + X-Filename, Korean name) ----
        uploaded: dict = {}
        up_name = "폰에서 보낸 사진 (테스트).jpg"
        up_bytes = os.urandom(1_300_001)

        def _upload():
            st, hd, body = req("POST", "/api/upload",
                               {"X-Filename": urllib.parse.quote(up_name, safe=""),
                                "Content-Type": "application/octet-stream"},
                               up_bytes)
            expect(st == 201, f"status {st}: {body[:200]!r}")
            j = json.loads(body)
            expect(j["name"] == up_name and j["size"] == len(up_bytes), str(j))
            dest = recv_dir / up_name
            expect(dest.is_file() and dest.read_bytes() == up_bytes, "saved file mismatch")
            uploaded["id"] = j["id"]
            # listed as received and downloadable by id
            st2, _, b2 = req("GET", "/api/files")
            files = json.loads(b2)["files"]
            rec = [f for f in files if f["id"] == j["id"]]
            expect(rec and rec[0]["source"] == "received", "received not listed")
            st3, _, b3 = req("GET", f"/dl/{j['id']}")
            expect(st3 == 200 and b3 == up_bytes, "received download mismatch")
            return f"id={j['id']} name={j['name']} size={j['size']}"
        check("upload_streaming_korean", _upload)

        # ---- upload collision auto-rename ----
        def _collision():
            b = b"bin-data-" + os.urandom(2048)
            st, _, body = req("POST", "/api/upload", {"X-Filename": "upload.bin"}, b)
            expect(st == 201 and json.loads(body)["name"] == "upload.bin", body[:120])
            st2, _, body2 = req("POST", "/api/upload", {"X-Filename": "upload.bin"}, b)
            expect(st2 == 201 and json.loads(body2)["name"] == "upload (1).bin", body2[:120])
            expect((recv_dir / "upload.bin").is_file() and (recv_dir / "upload (1).bin").is_file(), "files missing")
            return "upload.bin → upload (1).bin"
        check("upload_collision_rename", _collision)

        # ---- upload filename traversal is neutralised ----
        def _up_traversal():
            st, _, body = req("POST", "/api/upload", {"X-Filename": urllib.parse.quote("../../evil-escape.txt", safe="")}, b"safe")
            expect(st == 201, f"status {st}")
            j = json.loads(body)
            expect(j["name"] == "evil-escape.txt", str(j))
            expect((recv_dir / "evil-escape.txt").is_file(), "not inside receive dir")
            expect(not (tmp.parent / "evil-escape.txt").exists(), "escaped receive dir!")
            return "saved as receive_dir/evil-escape.txt only"
        check("upload_name_traversal_blocked", _up_traversal)

        # ---- path traversal / unknown id rejected ----
        def _traversal():
            s1, _ = raw_http("/dl/../../etc/passwd")
            expect(s1 == 403, f"raw .. → {s1}")
            s2, _ = raw_http("/dl/%2e%2e%2fserver.py")
            expect(s2 == 403, f"encoded .. → {s2}")
            s3, _ = raw_http("/stream/..%5c..%5cserver.py")
            expect(s3 == 403, f"backslash .. → {s3}")
            s4, _ = raw_http("/dl/unknown1234")
            expect(s4 == 404, f"unknown id → {s4}")
            s5, _ = raw_http("/api/file/deadbeef")
            expect(s5 in (404, 405), f"unknown delete → {s5}")
            s6, _ = raw_http("/dl/..")
            expect(s6 in (403, 404), f"/dl/.. → {s6}")
            return "403 for ../ and encoded traversal, 404 for unknown ids"
        check("path_traversal_rejected", _traversal)

        # ---- DELETE: shared → unpublish only (original kept) ----
        def _delete_shared():
            st, _, body = req("DELETE", f"/api/file/{shared_id['id']}")
            expect(st == 200 and json.loads(body).get("removed") == "share", body[:120])
            expect(video_path.is_file(), "original file was deleted!")
            st2, _, _ = req("GET", f"/dl/{shared_id['id']}")
            expect(st2 == 404, f"still downloadable: {st2}")
            state.add_paths([str(video_path)])  # re-add for later checks
            return "unshared; original intact"
        check("delete_shared_keeps_original", _delete_shared)

        # ---- DELETE: received requires explicit confirm ----
        def _delete_recv():
            rid = uploaded["id"]
            st, _, body = req("DELETE", f"/api/file/{rid}")
            expect(st == 400 and json.loads(body).get("error") == "confirm_required", f"{st} {body[:120]}")
            expect((recv_dir / up_name).is_file(), "deleted without confirm!")
            st2, _, body2 = req("DELETE", f"/api/file/{rid}?delete=1")
            expect(st2 == 200 and json.loads(body2).get("removed") == "file", f"{st2} {body2[:120]}")
            expect(not (recv_dir / up_name).is_file(), "file still on disk")
            return "400 without confirm → 200 with delete=1"
        check("delete_received_requires_confirm", _delete_recv)

        # ---- PIN protection ----
        def _pin():
            state.set_pin("1234")
            st, _, _ = req("GET", "/api/files")
            expect(st == 401, f"unauth files → {st}")
            st1, _, _ = req("GET", f"/dl/{list(state.shared)[0]}")
            expect(st1 == 401, f"unauth dl → {st1}")
            st2, _, body2 = req("GET", "/api/status")
            j2 = json.loads(body2) if body2 else {}
            expect(st2 == 200 and j2.get("pinRequired") is True, f"status {st2}")
            st3, _, _ = req("POST", "/api/auth", {"Content-Type": "application/json"}, json.dumps({"pin": "9999"}).encode())
            expect(st3 == 401, f"wrong pin → {st3}")
            st4, hd4, _ = req("POST", "/api/auth", {"Content-Type": "application/json"}, json.dumps({"pin": "1234"}).encode())
            expect(st4 == 200, f"right pin → {st4}")
            sc = hd4.get("set-cookie", "")
            cookie = sc.split(";", 1)[0]
            expect("eungsend_session=" in cookie, f"cookie: {sc}")
            st5, _, _ = req("GET", "/api/files", {"Cookie": cookie})
            expect(st5 == 200, f"cookie files → {st5}")
            sid = list(state.shared)[0]
            st6, _, _ = req("GET", f"/stream/{sid}", {"Range": "bytes=0-9", "Cookie": cookie})
            expect(st6 == 206, f"cookie range → {st6}")
            st7, hd7, _ = req("GET", f"/dl/{sid}?pin=1234")
            expect(st7 == 200 and "eungsend_session=" in hd7.get("set-cookie", ""), f"query pin → {st7}")
            st8, _, _ = req("GET", f"/dl/{sid}?pin=0000")
            expect(st8 == 401, f"wrong query pin → {st8}")
            state.set_pin(None)
            st9, _, _ = req("GET", "/api/files")
            expect(st9 == 200, f"pin off → {st9}")
            return "401 without auth → 200 with cookie / ?pin=1234; off → 200"
        check("pin_protection", _pin)

        # ---- QR + LAN detection ----
        def _qr():
            url = f"http://192.168.0.10:{port_holder['port']}/"
            png = qr_png_bytes(url)
            expect(png[:8] == b"\x89PNG\r\n\x1a\n", "PNG signature")
            from PIL import Image
            img = Image.open(io.BytesIO(png))
            expect(min(img.size) >= 150 and min(img.size) == max(img.size), f"size {img.size}")
            ips = detect_lan_ips()
            expect(isinstance(ips, list) and len(ips) >= 1, "no ips")
            for ip in ips:
                ipaddress.ip_address(ip)
            return f"QR {img.size[0]}px PNG ({len(png)} B); ips={ips}"
        check("qr_and_lan_ip", _qr)

        # ---- events recorded ----
        def _events():
            kinds = [e.get("icon") for e in events]
            expect("⬇" in kinds and "⬆" in kinds and "▶" in kinds, f"events {kinds}")
            return f"{len(events)} events logged"
        check("transfer_events", _events)

        # ================= v2 checks =================

        # ---- folders: create / list / traversal block ----
        def _folders():
            stt, _, b = req("GET", "/api/folders")
            expect(stt == 200, f"status {stt}")
            j = json.loads(b)
            expect(j["ok"] and any(f["name"] == "" for f in j["folders"]), str(j))
            stt, _, b = req("POST", "/api/folders", {"Content-Type": "application/json"},
                            json.dumps({"name": "사이판_사진"}).encode())
            expect(stt == 200, f"create {stt}: {b[:160]!r}")
            j = json.loads(b)
            expect(j["name"] == "사이판_사진" and j["created"], str(j))
            expect((recv_dir / "사이판_사진").is_dir(), "folder not created")
            names = [f["name"] for f in j["folders"]]
            expect("사이판_사진" in names, names)
            for bad in ("../evil", "a/b", "a\\b", "C:\\evil", "CON", "..", ".hidden", "NUL"):
                stb, _, bb = req("POST", "/api/folders", {"Content-Type": "application/json"},
                                 json.dumps({"name": bad}).encode())
                expect(stb == 400, f"bad name {bad!r} → {stb} {bb[:120]!r}")
            expect(not (tmp / "evil").exists() and not (recv_dir.parent / "evil").exists(), "escaped!")
            # Windows-forbidden chars are sanitized
            stc, _, bc = req("POST", "/api/folders", {"Content-Type": "application/json"},
                             json.dumps({"name": "아이들:영상?"}).encode())
            expect(stc == 200 and json.loads(bc)["name"] == "아이들영상", bc[:160])
            return f"folders={names}"
        check("folders_create_list_block_traversal", _folders)

        # ---- upload into subfolder + list/download/delete + active folder ----
        def _upload_subfolder():
            payload = os.urandom(200_001)
            stt, _, b = req("POST", "/api/upload",
                            {"X-Filename": urllib.parse.quote("바다.jpg", safe=""),
                             "X-Folder": urllib.parse.quote("사이판_사진", safe=""),
                             "Content-Type": "application/octet-stream"}, payload)
            expect(stt == 201, f"status {stt}: {b[:160]!r}")
            j = json.loads(b)
            expect(j["folder"] == "사이판_사진", str(j))
            dest = recv_dir / "사이판_사진" / "바다.jpg"
            expect(dest.is_file() and dest.read_bytes() == payload, "subfolder save mismatch")
            stl, _, bl = req("GET", "/api/files")
            files = json.loads(bl)["files"]
            match = [f for f in files if f["id"] == j["id"]]
            expect(len(match) == 1 and match[0]["folder"] == "사이판_사진", "not listed with folder")
            std, _, bd = req("GET", f"/dl/{j['id']}")
            expect(std == 200 and bd == payload, "download mismatch")
            st2, _, b2 = req("POST", "/api/upload",
                             {"X-Filename": urllib.parse.quote("바다.jpg", safe=""),
                              "X-Folder": urllib.parse.quote("사이판_사진", safe="")}, payload)
            expect(st2 == 201 and json.loads(b2)["name"] == "바다 (1).jpg", b2[:140])
            expect(not (recv_dir / "바다.jpg").exists(), "leaked into root")
            stx, _, _ = req("POST", "/api/upload",
                            {"X-Filename": "x.txt", "X-Folder": urllib.parse.quote("../../evil", safe="")}, b"x")
            expect(stx == 400, f"X-Folder traversal → {stx}")
            expect(not (tmp / "evil").exists(), "escaped via X-Folder")
            stdel, _, bdel = req("DELETE", f"/api/file/{j['id']}?delete=1")
            expect(stdel == 200 and json.loads(bdel).get("removed") == "file", f"{stdel} {bdel[:120]}")
            expect(not dest.exists(), "subfolder file not deleted")
            sta, _, ba = req("POST", "/api/folders/active", {"Content-Type": "application/json"},
                             json.dumps({"name": "사이판_사진"}).encode())
            expect(sta == 200 and json.loads(ba)["active"] == "사이판_사진", ba[:120])
            stu, _, bu = req("POST", "/api/upload", {"X-Filename": "active.bin"}, b"active")
            expect(stu == 201 and (recv_dir / "사이판_사진" / "active.bin").is_file(), bu[:160])
            req("POST", "/api/folders/active", {"Content-Type": "application/json"}, b'{"name": ""}')
            stbad, _, _ = req("POST", "/api/folders/active", {"Content-Type": "application/json"},
                              json.dumps({"name": "../x"}).encode())
            expect(stbad == 400, f"active traversal → {stbad}")
            return f"id={j['id']} folder=사이판_사진 upload/list/download/delete OK"
        check("upload_into_subfolder_list_download_delete", _upload_subfolder)

        # ---- symlink escape blocked (skipped if OS refuses symlinks) ----
        def _symlink_block():
            outside = tmp / "outside-dir"
            outside.mkdir(exist_ok=True)
            link = recv_dir / "link_out"
            try:
                if link.is_symlink() or link.exists():
                    try:
                        link.unlink()
                    except Exception:
                        pass
                os.symlink(str(outside), str(link), target_is_directory=True)
            except (OSError, NotImplementedError, AttributeError) as e:
                return f"skipped (symlink not permitted: {type(e).__name__})"
            try:
                stl, _, bl = req("GET", "/api/folders")
                names = [f["name"] for f in json.loads(bl)["folders"]]
                expect("link_out" not in names, f"symlink listed: {names}")
                stx, _, _ = req("POST", "/api/upload", {"X-Filename": "x.txt", "X-Folder": "link_out"}, b"x")
                expect(stx == 400, f"upload via symlink → {stx}")
                expect(not (outside / "x.txt").exists(), "wrote outside receive root!")
                return "symlink dir hidden and rejected"
            finally:
                try:
                    link.unlink()
                except Exception:
                    pass
        check("symlink_escape_blocked", _symlink_block)

        # ---- live transfer progress API (/api/transfers) ----
        def _transfers():
            big = shared_dir / "big_progress.bin"
            big_data = os.urandom(32_000_000)
            big.write_bytes(big_data)
            state.add_paths([str(big)])
            bid = [f["id"] for f in state.list_files() if f["name"] == "big_progress.bin"][0]
            # (a) upload record done
            upl = b"u" * 300_000
            stu, _, _ = req("POST", "/api/upload", {"X-Filename": "transfer-up.bin"}, upl)
            expect(stu == 201, f"upload {stu}")
            stt, _, bt = req("GET", "/api/transfers?kind=upload")
            tl = json.loads(bt)["transfers"]
            up_rec = [t for t in tl if t["name"] == "transfer-up.bin"]
            expect(up_rec and up_rec[0]["status"] == "done" and up_rec[0]["total"] == len(upl), str(up_rec[:1]))
            # (b) slow download → live active progress (small client buffer so the server stays busy)
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            try:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 32768)
            except OSError:
                pass
            s.settimeout(10)
            s.connect(("127.0.0.1", port_holder["port"]))
            try:
                s.sendall(f"GET /dl/{bid} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n".encode("ascii"))
                buf = b""
                while b"\r\n\r\n" not in buf:
                    c = s.recv(4096)
                    if not c:
                        break
                    buf += c
                head, _, rest = buf.partition(b"\r\n\r\n")
                expect(b"200" in head.split(b"\r\n", 1)[0], head[:60])
                got = len(rest)
                s.settimeout(2)
                while got < 300_000:
                    c = s.recv(32_768)
                    if not c:
                        break
                    got += len(c)
                time.sleep(0.3)
                stt, _, bt = req("GET", f"/api/transfers?entry_id={bid}&kind=download")
                tl = json.loads(bt)["transfers"]
                active = [t for t in tl if t["status"] == "active"]
                expect(active, f"no active transfer: {tl}")
                a0 = active[0]
                expect(0 < a0["pct"] < 100 and a0["total"] == len(big_data), f"bad live pct {a0}")
                expect(a0["done"] > 0, "done bytes 0")
                while True:
                    c = s.recv(262_144)
                    if not c:
                        break
            finally:
                s.close()
            done_rec = None
            deadline = time.time() + 5
            while time.time() < deadline:
                stt, _, bt = req("GET", f"/api/transfers?entry_id={bid}&kind=download")
                tl = json.loads(bt)["transfers"]
                done_rec = next((t for t in tl if t["status"] == "done"), None)
                if done_rec:
                    break
                time.sleep(0.1)
            expect(done_rec and done_rec["pct"] == 100, f"download transfer not done: {tl}")
            # (c) client cancels mid-download → canceled status
            big2 = shared_dir / "cancel_progress.bin"
            big2.write_bytes(os.urandom(32_000_000))
            state.add_paths([str(big2)])
            cid = [f["id"] for f in state.list_files() if f["name"] == "cancel_progress.bin"][0]
            s2 = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            try:
                s2.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 32768)
            except OSError:
                pass
            s2.settimeout(10)
            s2.connect(("127.0.0.1", port_holder["port"]))
            s2.sendall(f"GET /dl/{cid} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n".encode("ascii"))
            s2.recv(65536)
            time.sleep(0.2)
            s2.close()
            cancel_rec = None
            deadline = time.time() + 5
            tl = []
            while time.time() < deadline:
                stt, _, bt = req("GET", f"/api/transfers?entry_id={cid}&kind=download")
                tl = json.loads(bt)["transfers"]
                cancel_rec = next((t for t in tl if t["status"] == "canceled"), None)
                if cancel_rec:
                    break
                time.sleep(0.1)
            expect(cancel_rec, f"cancel not detected: {tl}")
            return f"live pct={a0['pct']}%, done pct=100%, canceled ok"
        check("transfers_progress_api_live_done_cancel", _transfers)

        # ---- transcode progress parser ----
        def _progress_parse():
            import transcoder as tcmod
            expect(tcmod.parse_out_time("out_time_us=1500000") == 1_500_000, "us parse")
            expect(tcmod.parse_out_time("out_time_ms=2500000") == 2_500_000, "ms parse")
            expect(tcmod.parse_out_time("out_time=00:00:02.500000") == 2_500_000, "time parse")
            expect(tcmod.parse_out_time("progress=continue") is None, "progress line")
            expect(abs(tcmod.progress_pct(5_000_000, 10_000_000) - 50.0) < 0.01, "pct")
            expect(tcmod.progress_pct(20_000_000, 10_000_000) == 99.9, "pct clamp")
            return "out_time_us/ms/time + clamp OK"
        check("transcode_progress_parser", _progress_parse)

        # ---- heuristic probe + missing ffmpeg hint ----
        def _probe_heuristic():
            import transcoder as tcmod
            tc0 = tcmod.Transcoder(recv_dir, search_path=False, extra_dirs=[], home_dir=tmp / "emptyhome")
            info0 = tc0.info()
            expect(not info0["available"], f"expected no ffmpeg: {info0}")
            mp4h = tc0.probe(shared_dir / "x.mp4")
            mkvh = tc0.probe(shared_dir / "x.mkv")
            expect(mp4h["compatible"] is True and mp4h["heuristic"], str(mp4h))
            expect(mkvh["compatible"] is False and mkvh["heuristic"], str(mkvh))
            tc_saved = state.transcoder
            state.transcoder = tc0
            try:
                mkvp = shared_dir / "힌트용.mkv"
                mkvp.write_bytes(b"not a real video")
                state.add_paths([str(mkvp)])
                mkvid = [f["id"] for f in state.list_files() if f["name"] == "힌트용.mkv"][0]
                stt, _, bt = req("POST", f"/api/transcode/{mkvid}")
                j = json.loads(bt)
                expect(stt == 409 and j.get("error") == "ffmpeg_missing", f"{stt} {j}")
                expect("ffmpeg 자동 설치" in j.get("message", ""), str(j))
                std, _, bd = req("GET", f"/dl/{mkvid}")
                expect(std == 200 and bd == b"not a real video", "original download failed")
                _, _, bl = req("GET", "/api/files")
                expect(json.loads(bl)["ffmpeg"]["available"] is False, "ffmpeg flag")
            finally:
                state.transcoder = tc_saved
            return "heuristic mp4→compatible, mkv→convert; missing ffmpeg → 409 hint + original ok"
        check("transcode_heuristic_and_missing_ffmpeg", _probe_heuristic)

        # ---- real ffmpeg transcode end-to-end (if ffmpeg is on this machine) ----
        def _transcode_real():
            tc = state.transcoder
            ffmpeg = tc.find_binaries()["ffmpeg"] if tc else None
            if not ffmpeg:
                return "skipped (ffmpeg not installed on this machine)"
            work = tmp / "mk"
            work.mkdir(exist_ok=True)
            mkv = work / "변환 테스트.mkv"
            mp4 = work / "이미 호환.mp4"
            mk = [ffmpeg, "-y", "-loglevel", "error",
                  "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10",
                  "-f", "lavfi", "-i", "sine=frequency=440",
                  "-t", "2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                  "-c:a", "aac", str(mkv)]
            p = subprocess.run(mk, capture_output=True, timeout=60, creationflags=_run_flags())
            expect(p.returncode == 0 and mkv.is_file(), (p.stderr or b"")[-200:].decode("utf-8", "replace"))
            mp = [ffmpeg, "-y", "-loglevel", "error",
                  "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10",
                  "-f", "lavfi", "-i", "sine=frequency=440",
                  "-t", "1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                  "-c:a", "aac", "-movflags", "+faststart", str(mp4)]
            subprocess.run(mp, capture_output=True, timeout=60, creationflags=_run_flags())
            pr_mkv = tc.probe(mkv)
            pr_mp4 = tc.probe(mp4)
            expect(pr_mkv["compatible"] is False and pr_mkv["vcodec"] == "h264" and pr_mkv["acodec"] == "aac", str(pr_mkv))
            expect(pr_mp4["compatible"] is True and pr_mp4["vcodec"] == "h264" and pr_mp4["acodec"] == "aac", str(pr_mp4))
            expect(pr_mkv["heuristic"] is False, "real probe expected")
            # compatible mp4 → skip transcode
            state.add_paths([str(mp4)])
            mp4id = [f["id"] for f in state.list_files() if f["name"] == "이미 호환.mp4"][0]
            stc, _, bc = req("POST", f"/api/transcode/{mp4id}")
            jc = json.loads(bc)
            expect(stc == 200 and jc.get("compatible") is True and jc.get("job") is None, f"{stc} {jc}")
            # incompatible mkv → job → done → /converted serves 206 Range
            state.add_paths([str(mkv)])
            mkvid = [f["id"] for f in state.list_files() if f["name"] == "변환 테스트.mkv"][0]
            stt, _, bt = req("POST", f"/api/transcode/{mkvid}", {"Content-Type": "application/json"}, b"{}")
            j = json.loads(bt)
            expect(stt == 202 and j["job"]["id"], f"{stt} {j}")
            jid = j["job"]["id"]
            job = None
            deadline = time.time() + 90
            while time.time() < deadline:
                stg, _, bg = req("GET", f"/api/jobs/{jid}")
                job = json.loads(bg)["job"]
                if job["status"] not in ("running", "queued"):
                    break
                time.sleep(0.15)
            expect(job and job["status"] == "done", f"job: {job}")
            expect(job["pct"] == 100 and job["outputUrl"] == f"/converted/{mkvid}", str(job))
            cache = recv_dir / ".eungsend_cache" / f"{mkvid}.mp4"
            expect(cache.is_file() and cache.stat().st_size > 500, "cache mp4 missing")
            stv, hdv, bv = req("GET", f"/converted/{mkvid}")
            expect(stv == 200 and hdv["content-type"] == "video/mp4", f"{stv} {hdv.get('content-type')}")
            expect("attachment" in hdv["content-disposition"] and "filename*=UTF-8''" in hdv["content-disposition"],
                   hdv.get("content-disposition", ""))
            expect(bv[:12].find(b"ftyp") != -1, "not an mp4 container")
            stv2, hdv2, bv2 = req("GET", f"/converted/{mkvid}", {"Range": "bytes=0-63"})
            expect(stv2 == 206 and len(bv2) == 64 and hdv2["content-range"].startswith("bytes 0-63/"),
                   str(hdv2.get("content-range")))
            stv3, hdv3, _ = req("HEAD", f"/converted/{mkvid}?inline=1")
            expect(stv3 == 200 and hdv3["content-disposition"].startswith("inline;"), hdv3.get("content-disposition", ""))
            # second request → cached done job, no re-encode
            stc2, _, bc2 = req("POST", f"/api/transcode/{mkvid}")
            j2 = json.loads(bc2)
            expect(stc2 == 202 and j2.get("cached") is True and j2["job"]["status"] == "done", str(j2)[:240])
            stj, _, bj = req("GET", "/api/jobs")
            expect(any(x["id"] == jid for x in json.loads(bj)["jobs"]), "job list missing")
            return f"mkv→mp4 done, cache={core.human_size(cache.stat().st_size)}, 206 Range OK, cached re-run OK"
        check("transcode_job_real_ffmpeg_and_range", _transcode_real)

        # ---- transcode cancel → immediate temp cleanup ----
        def _transcode_cancel():
            tc = state.transcoder
            ffmpeg = tc.find_binaries()["ffmpeg"] if tc else None
            if not ffmpeg:
                return "skipped (ffmpeg not installed)"
            work = tmp / "mk2"
            work.mkdir(exist_ok=True)
            mkv = work / "취소 테스트.mkv"
            subprocess.run([ffmpeg, "-y", "-loglevel", "error",
                            "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=25",
                            "-t", "6", "-c:v", "mpeg4", "-q:v", "5", str(mkv)],
                           capture_output=True, timeout=120, creationflags=_run_flags())
            expect(mkv.is_file(), "fixture missing")
            state.add_paths([str(mkv)])
            mkv_id = [f["id"] for f in state.list_files() if f["name"] == "취소 테스트.mkv"][0]
            stt, _, bt = req("POST", f"/api/transcode/{mkv_id}", {"Content-Type": "application/json"}, b"{}")
            j = json.loads(bt)
            expect(stt == 202, f"{stt} {bt[:160]!r}")
            jid = j["job"]["id"]
            std, _, bd = req("DELETE", f"/api/jobs/{jid}")
            jd = json.loads(bd)
            expect(std == 200 and jd["job"]["status"] == "canceled", f"{std} {jd['job'].get('status')}")
            cache = recv_dir / ".eungsend_cache"
            leftovers = [p.name for p in cache.glob(f"{mkv_id}.*.part.mp4")] if cache.is_dir() else []
            expect(not leftovers, f"partial temp left: {leftovers}")
            expect(not (cache / f"{mkv_id}.mp4").exists(), "canceled job left final mp4")
            st2, _, b2 = req("DELETE", f"/api/jobs/{jid}")
            expect(st2 == 200 and json.loads(b2)["job"]["status"] == "canceled", b2[:160])
            return "canceled job → partial temp cleaned immediately"
        check("transcode_cancel_cleanup", _transcode_cancel)

        # ---- ffmpeg install from zip (fake binaries; no network needed) ----
        def _ffmpeg_install_zip():
            import zipfile
            import transcoder as tcmod
            zpath = tmp / "fake_ffmpeg.zip"
            with zipfile.ZipFile(zpath, "w") as z:
                z.writestr("ffmpeg-build/bin/ffmpeg.exe", "#!/bin/sh\necho 'ffmpeg version 9.9-fake'\n")
                z.writestr("ffmpeg-build/bin/ffprobe.exe", "#!/bin/sh\necho 'ffprobe version 9.9-fake'\n")
                z.writestr("ffmpeg-build/README.txt", "fake")
            tc2 = tcmod.Transcoder(recv_dir, search_path=False, extra_dirs=[], home_dir=tmp / "fakehome")
            if os.name == "nt":
                # a shell script is not a runnable .exe on Windows → verification must fail cleanly
                failed = False
                try:
                    tc2.install_from_zip(zpath)
                except RuntimeError as e:
                    failed = True
                    expect("실행 확인" in str(e) or "ffmpeg" in str(e), str(e))
                expect(failed, "expected verification failure for a non-EXE fake on Windows")
                return "zip extraction OK; non-EXE fake rejected cleanly (Windows)"
            res = tc2.install_from_zip(zpath)
            expect(res["ok"] and "9.9-fake" in res["version"], str(res))
            expect(Path(res["ffmpeg"]).is_file() and Path(res["ffprobe"]).is_file(), "extracted files missing")
            info2 = tc2.info()
            expect(info2["available"], f"not detected after install: {info2}")
            # HTTPS-only guard + clear offline error message
            try:
                tc2.install_ffmpeg(urls=["http://example.invalid/ffmpeg.zip"], timeout=2)
                raise AssertionError("http url should be rejected")
            except RuntimeError as e:
                expect("다운로드 실패" in str(e), str(e))
            return f"extracted+verified version={res['version']}"
        check("ffmpeg_install_from_zip", _ffmpeg_install_zip)

    finally:
        try:
            stop_probe["httpd"] = srv.httpd
            stop_probe["thread"] = srv.thread
            srv.stop()
        except Exception:
            pass
        try:
            if getattr(state, "transcoder", None) is not None:
                state.transcoder.close()
        except Exception:
            pass
        try:
            shutil.rmtree(tmp, ignore_errors=True)
        except Exception:
            pass

    # ---- server fully stopped ----
    def _stopped():
        expect(not srv.running, "still running")
        h = stop_probe.get("httpd")
        expect(h is not None, "server was never started")
        expect(h.socket.fileno() == -1, "listening socket still open")
        th = stop_probe.get("thread")
        expect(th is None or not th.is_alive(), "serve thread still alive")
        expect(srv.bound_port is None, "bound port not cleared")
        port = port_holder["port"]
        if port:
            # The stopped port must not keep serving our app. Refused or timed
            # out both mean stopped (Windows retries/drops loopback SYNs to a
            # closed port for ~2 s, so a timeout is normal there); only an
            # actual 응전송 HTTP answer would mean it is still up.
            try:
                s = socket.create_connection(("127.0.0.1", port), timeout=1)
            except OSError:
                pass
            else:
                try:
                    s.settimeout(1.5)
                    s.sendall(b"GET /api/status HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
                    data = s.recv(1024)
                except OSError:
                    data = b""
                finally:
                    s.close()
                expect(b"EungSend" not in data, f"port {port} still answering HTTP: {data[:60]!r}")
        return f"stopped (listening socket closed, port {port} no longer serves)"
    check("server_stop", _stopped)

    passed = sum(1 for c in checks if c["ok"])
    report = {
        "ok": all(c["ok"] for c in checks),
        "app": core.APP_NAME,
        "version": core.VERSION,
        "passed": passed,
        "failed": len(checks) - passed,
        "total": len(checks),
        "elapsed_ms": int((time.time() - t0) * 1000),
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "frozen": bool(getattr(sys, "frozen", False)),
        "checks": checks,
    }
    text = json.dumps(report, ensure_ascii=False, indent=1)
    target = Path(report_path) if report_path else (Path.cwd() / "eungsend-selftest.json")
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    except Exception as e:  # noqa: BLE001
        _safe_print("could not write report:", e)
    _safe_print(text)
    return 0 if report["ok"] else 1


# ---------------------------------------------------------------------------
# PC Desktop GUI (tkinter)
# ---------------------------------------------------------------------------
def run_gui(args) -> int:
    import tkinter as tk
    import tkinter.font as tkfont
    from tkinter import filedialog, messagebox, simpledialog, ttk
    from PIL import ImageTk

    root = tk.Tk()
    root.title(APP_TITLE)
    root.geometry("680x980")
    root.minsize(600, 840)

    # Korean font with sensible fallbacks
    fams = set(tkfont.families(root))
    base_font = "TkDefaultFont"
    for cand in ("Malgun Gothic", "맑은 고딕", "Apple SD Gothic Neo", "Noto Sans CJK KR",
                 "NanumGothic", "Arial"):
        if cand in fams:
            base_font = cand
            break

    def F(size=10, weight="normal"):
        return (base_font, size, weight)

    style = ttk.Style(root)
    try:
        style.theme_use("clam")
    except Exception:
        pass
    BG = "#f4f6fb"
    root.configure(bg=BG)
    style.configure(".", font=F(10), background=BG)
    style.configure("TFrame", background=BG)
    style.configure("Card.TFrame", background="#ffffff", relief="flat")
    style.configure("TLabel", background=BG, foreground="#151a2d")
    style.configure("Card.TLabel", background="#ffffff", foreground="#151a2d")
    style.configure("Sub.TLabel", background=BG, foreground="#5b6478", font=F(9))
    style.configure("CardSub.TLabel", background="#ffffff", foreground="#5b6478", font=F(9))
    style.configure("Title.TLabel", background=BG, foreground="#1e1b4b", font=F(18, "bold"))
    style.configure("Url.TLabel", background="#ffffff", foreground="#4338ca", font=F(13, "bold"))
    style.configure("TButton", font=F(10), padding=(10, 6))
    style.configure("Accent.TButton", font=F(11, "bold"), padding=(12, 9))
    style.configure("Treeview", font=F(9), rowheight=25)
    style.configure("Treeview.Heading", font=F(9, "bold"))
    style.configure("TCheckbutton", background=BG)
    style.configure("TCombobox", font=F(9))

    ev_q: queue.Queue = queue.Queue()
    state = core.ShareState(receive_dir=core.default_receive_dir(), log_cb=lambda ev: ev_q.put(ev))
    ui = core.EungServer(state, ui_loader=core.load_ui_html, host="0.0.0.0", port=args.port)
    ips = detect_lan_ips()

    # ---------- header ----------
    hdr = ttk.Frame(root, padding=(14, 10, 14, 2))
    hdr.pack(fill="x")
    ttk.Label(hdr, text="📡 응전송", style="Title.TLabel").pack(side="left")
    ttk.Label(hdr, text="  PC ↔ 폰·태블릿  Wi-Fi 파일 전송  v2", style="Sub.TLabel").pack(side="left", pady=(8, 0))

    # ---------- QR + URL card ----------
    card = ttk.Frame(root, style="Card.TFrame", padding=10)
    card.pack(fill="x", padx=14, pady=(4, 8))
    qr_label = tk.Label(card, bg="#ffffff", text="QR", width=20, height=10)
    qr_label.pack(side="left", padx=(0, 12))
    right = ttk.Frame(card, style="Card.TFrame")
    right.pack(side="left", fill="both", expand=True)

    ttk.Label(right, text="폰·태블릿에서 이 주소를 여세요 (같은 Wi-Fi)", style="CardSub.TLabel").pack(anchor="w")
    url_var = tk.StringVar(value="서버 중지됨")
    url_lbl = ttk.Label(right, textvariable=url_var, style="Url.TLabel", wraplength=330, justify="left")
    url_lbl.pack(anchor="w", pady=(4, 8))

    row_ip = ttk.Frame(right, style="Card.TFrame")
    row_ip.pack(fill="x", pady=(0, 8))
    ttk.Label(row_ip, text="내 PC 주소:", style="CardSub.TLabel").pack(side="left")
    ip_var = tk.StringVar(value=ips[0])
    ip_box = ttk.Combobox(row_ip, textvariable=ip_var, values=ips, width=16, state="readonly")
    ip_box.pack(side="left", padx=(6, 0))

    row_btn = ttk.Frame(right, style="Card.TFrame")
    row_btn.pack(fill="x")
    copy_btn = ttk.Button(row_btn, text="📋 주소 복사", style="Accent.TButton")
    copy_btn.pack(side="left", fill="x", expand=True)

    # ---------- server / security row ----------
    ctl = ttk.Frame(root, padding=(14, 0))
    ctl.pack(fill="x", pady=(0, 6))
    srv_btn = ttk.Button(ctl, text="■ 서버 중지", style="Accent.TButton")
    srv_btn.pack(side="left")
    status_var = tk.StringVar(value="○ 서버 중지됨")
    status_lbl = ttk.Label(ctl, textvariable=status_var, style="Sub.TLabel")
    status_lbl.pack(side="left", padx=(10, 0))

    pin_var = tk.BooleanVar(value=False)
    pin_chk = ttk.Checkbutton(ctl, text="보안 PIN 사용 (4자리)", variable=pin_var)
    pin_chk.pack(side="right")
    pin_lbl_var = tk.StringVar(value="")
    pin_lbl = ttk.Label(ctl, textvariable=pin_lbl_var, style="Sub.TLabel")
    pin_lbl.pack(side="right", padx=(0, 8))

    # ---------- shared files ----------
    frm_files = ttk.Frame(root, padding=(14, 0))
    frm_files.pack(fill="both", expand=True)
    ttk.Label(frm_files, text="공유 목록 (PC → 기기)  ·  원본 파일은 복사·이동되지 않아요", style="Sub.TLabel").pack(anchor="w")

    btns = ttk.Frame(frm_files)
    btns.pack(fill="x", pady=(4, 4))
    add_btn = ttk.Button(btns, text="＋ 파일 추가")
    add_btn.pack(side="left", fill="x", expand=True, padx=(0, 4))
    addf_btn = ttk.Button(btns, text="📁 폴더째 추가")
    addf_btn.pack(side="left", fill="x", expand=True, padx=4)
    rm_btn = ttk.Button(btns, text="－ 선택 빼기")
    rm_btn.pack(side="left", fill="x", expand=True, padx=4)
    clr_btn = ttk.Button(btns, text="목록 비우기")
    clr_btn.pack(side="left", fill="x", expand=True, padx=(4, 0))

    tf = ttk.Frame(frm_files)
    tf.pack(fill="both", expand=True)
    tree = ttk.Treeview(tf, columns=("name", "folder", "size", "src"), show="headings", height=6, selectmode="extended")
    tree.heading("name", text="파일 이름")
    tree.heading("folder", text="폴더")
    tree.heading("size", text="크기")
    tree.heading("src", text="구분")
    tree.column("name", width=270, anchor="w")
    tree.column("folder", width=120, anchor="w")
    tree.column("size", width=80, anchor="e")
    tree.column("src", width=70, anchor="center")
    sb = ttk.Scrollbar(tf, orient="vertical", command=tree.yview)
    tree.configure(yscrollcommand=sb.set)
    tree.pack(side="left", fill="both", expand=True)
    sb.pack(side="right", fill="y")

    # ---------- receive folder + subfolder ----------
    frm_recv = ttk.Frame(root, padding=(14, 8, 14, 0))
    frm_recv.pack(fill="x")
    recv_row = ttk.Frame(frm_recv)
    recv_row.pack(fill="x")
    recv_var = tk.StringVar(value=f"받은 폴더: {state.receive_dir}")
    ttk.Label(recv_row, textvariable=recv_var, style="Sub.TLabel").pack(side="left")
    chg_btn = ttk.Button(recv_row, text="받은 폴더 변경")
    chg_btn.pack(side="right")
    open_btn = ttk.Button(recv_row, text="📂 열기")
    open_btn.pack(side="right", padx=(0, 6))

    sub_row = ttk.Frame(frm_recv)
    sub_row.pack(fill="x", pady=(4, 0))
    ttk.Label(sub_row, text="받을 하위 폴더:", style="Sub.TLabel").pack(side="left")
    folder_names: list[str] = []
    folder_labels: list[str] = []
    folder_var = tk.StringVar()
    folder_box = ttk.Combobox(sub_row, textvariable=folder_var, values=[], width=24, state="readonly")
    folder_box.pack(side="left", padx=(6, 6))
    new_folder_btn = ttk.Button(sub_row, text="＋ 새 폴더")
    new_folder_btn.pack(side="left")

    # ---------- ffmpeg row ----------
    frm_ff = ttk.Frame(root, padding=(14, 6, 14, 0))
    frm_ff.pack(fill="x")
    ff_var = tk.StringVar(value="")
    ff_lbl = ttk.Label(frm_ff, textvariable=ff_var, style="Sub.TLabel")
    ff_lbl.pack(side="left")
    ff_btn = ttk.Button(frm_ff, text="ffmpeg 자동 설치", width=18)
    ff_btn.pack(side="right")

    # ---------- live transfers ----------
    frm_xfer = ttk.Frame(root, padding=(14, 8, 14, 0))
    frm_xfer.pack(fill="x")
    ttk.Label(frm_xfer, text="실시간 전송 현황  ·  다운로드 / 업로드 / MP4 변환", style="Sub.TLabel").pack(anchor="w")
    xf_name_var = tk.StringVar(value="대기 중 — 전송이 시작되면 여기에 표시돼요")
    ttk.Label(frm_xfer, textvariable=xf_name_var, font=F(10, "bold")).pack(anchor="w", pady=(2, 0))
    bar_canvas = tk.Canvas(frm_xfer, height=16, bg="#e3e7f3", highlightthickness=0, bd=0)
    bar_canvas.pack(fill="x", pady=(4, 2))
    xf_meta_var = tk.StringVar(value="")
    ttk.Label(frm_xfer, textvariable=xf_meta_var, style="Sub.TLabel").pack(anchor="w")
    spark_canvas = tk.Canvas(frm_xfer, height=54, bg="#ffffff", highlightthickness=1, highlightbackground="#dfe4f0")
    spark_canvas.pack(fill="x", pady=(4, 0))

    # ---------- log ----------
    frm_log = ttk.Frame(root, padding=(14, 6, 14, 0))
    frm_log.pack(fill="x")
    ttk.Label(frm_log, text="전송 기록", style="Sub.TLabel").pack(anchor="w")
    log_box = tk.Listbox(frm_log, height=5, font=F(9), activestyle="none", bg="#ffffff",
                         fg="#151a2d", highlightthickness=1, highlightbackground="#dfe4f0")
    log_box.pack(fill="x", pady=(4, 4))

    ttk.Label(root, text="처음 실행 시 Windows 방화벽 창이 뜨면 '개인 네트워크 허용'을 눌러 주세요.",
              style="Sub.TLabel", anchor="center").pack(fill="x", pady=(2, 8))

    # ---------- logic ----------
    ff_busy = {"v": False}

    def current_url() -> str:
        if not ui.running:
            return ""
        return f"http://{ip_var.get()}:{ui.bound_port}/"

    def refresh_qr():
        url = current_url()
        try:
            img = make_qr_image(url, 200)
            photo = ImageTk.PhotoImage(img)
            qr_label.configure(image=photo, text="")
            qr_label.image = photo  # keep reference
        except Exception:
            qr_label.configure(image="", text="QR 실패")

    def update_url_display():
        if ui.running:
            url_var.set(current_url())
            status_var.set(f"● 서버 실행 중 · 포트 {ui.bound_port}")
            srv_btn.configure(text="■ 서버 중지")
            refresh_qr()
        else:
            url_var.set("서버 중지됨")
            status_var.set("○ 서버 중지됨")
            srv_btn.configure(text="▶ 서버 시작")
            qr_label.configure(image="", text="중지됨")

    def refresh_list():
        sel = set(tree.selection())
        for iid in tree.get_children():
            tree.delete(iid)
        for f in state.list_files():
            iid = f["id"]
            tree.insert("", "end", iid=iid, values=(
                ("📥 " if f["source"] == "received" else "📄 ") + f["name"],
                f.get("folder") or "기본",
                core.human_size(f["size"]),
                "받은 파일" if f["source"] == "received" else "공유",
            ))
        for iid in sel:
            if tree.exists(iid):
                tree.selection_add(iid)

    def refresh_folders():
        info = state.list_folders()
        folder_names.clear()
        folder_labels.clear()
        for f in info["folders"]:
            folder_names.append(f["name"])
            folder_labels.append(f["label"] + (f" ({f['count']})" if f["count"] else ""))
        folder_box.configure(values=folder_labels)
        act = info.get("active") or ""
        idx = folder_names.index(act) if act in folder_names else 0
        folder_box.current(idx)

    def refresh_ffmpeg_status(override_text: str | None = None):
        tc = state.transcoder
        if override_text:
            ff_var.set(override_text)
            return
        info = tc.info() if tc else {"available": False, "version": ""}
        if info.get("available"):
            ver = f" (v{info['version']})" if info.get("version") else ""
            ff_var.set(f"🎬 동영상 MP4 변환: ✅ ffmpeg 준비됨{ver}")
            ff_btn.configure(text="✅ 설치됨", state="disabled")
        else:
            ff_var.set("🎬 동영상 MP4 변환: 미설치 — MKV·AVI를 MP4로 바꾸려면 설치하세요")
            ff_btn.configure(text="ffmpeg 자동 설치", state="normal")

    def append_log(text: str):
        line = f"{time.strftime('%H:%M:%S')}  {text}"
        log_box.insert("end", line)
        if log_box.size() > 300:
            log_box.delete(0, log_box.size() - 300)
        log_box.see("end")

    def start_server():
        try:
            port = ui.start(host="0.0.0.0", port=args.port)
            if port != args.port:
                append_log(f"ℹ 포트 {args.port} 사용 중 → {port} 로 대체")
            update_url_display()
            append_log(f"● 서버 시작: {current_url()}")
        except Exception as e:
            messagebox.showerror("서버 시작 실패", f"서버를 시작하지 못했어요.\n{e}")

    def stop_server():
        if ui.running:
            ui.stop()
        update_url_display()
        append_log("○ 서버 중지됨")

    def toggle_server():
        if ui.running:
            stop_server()
        else:
            start_server()

    def copy_url():
        url = current_url()
        if not url:
            return
        root.clipboard_clear()
        root.clipboard_append(url)
        root.update()
        append_log(f"📋 주소 복사됨: {url}")

    def add_files():
        paths = filedialog.askopenfilenames(title="공유할 파일 선택 (원본은 그대로 둡니다)")
        if not paths:
            return
        res = state.add_paths(list(paths))
        append_log(f"＋ 파일 {res['added']}개 추가" + (f" ({res['skipped']}개 건너뜀)" if res["skipped"] else ""))
        refresh_list()

    def add_folder():
        folder = filedialog.askdirectory(title="공유할 폴더 선택 (폴더 이름이 모바일의 📁 그룹 라벨이 됩니다)")
        if not folder:
            return
        res = state.add_folder(folder)
        append_log(f"＋ 폴더 '{res.get('group', '')}'에서 {res['added']}개 추가 (파일 {res['found']}개 발견)")
        refresh_list()

    def remove_selected():
        sel = list(tree.selection())
        if not sel:
            return
        for iid in sel:
            if iid.startswith("r"):
                if not messagebox.askyesno("받은 파일 삭제", "폰에서 받은 파일을 받은 폴더에서도 삭제할까요?"):
                    continue
                if state.delete_received(iid):
                    append_log("🗑 받은 파일 삭제됨")
            else:
                state.remove_shared(iid)
                append_log("－ 공유 목록에서 뺌 (원본 파일 유지)")
        refresh_list()

    def clear_list():
        if not state.shared:
            return
        if messagebox.askokcancel("공유 목록 비우기", "공유 목록만 비웁니다.\nPC의 원본 파일은 그대로 남아 있어요."):
            n = state.clear_shared()
            append_log(f"－ 공유 목록 {n}개 비움 (원본 유지)")
            refresh_list()

    def active_folder_path() -> Path:
        act = state.active_folder or ""
        if act:
            p = state._safe_subdir(act)
            if p is not None and p.is_dir():
                return p
        return state.receive_dir

    def open_recv():
        target = active_folder_path()
        target.mkdir(parents=True, exist_ok=True)
        open_folder(target)

    def change_recv():
        folder = filedialog.askdirectory(title="받은 파일을 저장할 폴더 선택", initialdir=str(state.receive_dir))
        if not folder:
            return
        new = state.set_receive_dir(folder)
        recv_var.set(f"받은 폴더: {new}")
        append_log(f"📂 받은 폴더 변경: {new}")
        refresh_folders()
        refresh_list()

    def on_folder_selected(_e=None):
        idx = folder_box.current()
        if idx < 0 or idx >= len(folder_names):
            return
        name = folder_names[idx]
        try:
            state.set_active_folder(name)
        except Exception as e:
            messagebox.showerror("하위 폴더", str(e))
            return
        append_log(f"📁 받을 하위 폴더: {name or '기본 (받은파일)'}")

    def new_folder():
        name = simpledialog.askstring("새 폴더", "받은 폴더 안에 만들 하위 폴더 이름\n(예: 사이판_사진, 아이들_영상)",
                                      parent=root)
        if name is None:
            return
        try:
            res = state.create_folder(name.strip())
        except Exception as e:
            messagebox.showerror("새 폴더", str(e))
            return
        try:
            state.set_active_folder(res["name"])
        except Exception:
            pass
        refresh_folders()
        append_log(f"📁 새 폴더 '{res['name']}' → 받을 폴더로 선택됨")
        refresh_list()

    def on_ffmpeg_done(ev: dict):
        ff_busy["v"] = False
        refresh_ffmpeg_status()
        if ev.get("ok"):
            ver = ev.get("version") or ""
            append_log(f"✅ ffmpeg 설치 완료{f' (v{ver})' if ver else ''} — 이제 MKV·AVI를 MP4로 변환할 수 있어요")
            messagebox.showinfo("ffmpeg 설치 완료",
                                f"ffmpeg 설치가 끝났어요{f' (v{ver})' if ver else ''}.\n"
                                "이제 폰에서 MKV·AVI를 눌러 MP4로 변환할 수 있습니다.")
        else:
            append_log(f"⚠ ffmpeg 설치 실패: {ev.get('error', '')}")
            messagebox.showerror("ffmpeg 설치 실패",
                                 f"ffmpeg를 설치하지 못했어요.\n\n{ev.get('error', '')}\n\n"
                                 "인터넷 연결이나 방화벽을 확인한 뒤 다시 시도해 주세요.")

    def install_ffmpeg_clicked():
        if ff_busy["v"] or state.transcoder is None:
            return
        ff_busy["v"] = True
        ff_btn.configure(state="disabled", text="설치 중…")
        refresh_ffmpeg_status("🎬 동영상 MP4 변환: ⏳ ffmpeg 자동 설치 중… (약 90~130MB, 진행률은 아래 실시간 현황에 표시)")
        append_log("⏳ ffmpeg 자동 설치 시작 — 인터넷에서 다운로드합니다")

        def worker():
            try:
                res = state.transcoder.install_ffmpeg()
                ev_q.put({"action": "ffmpeg_done", "ok": True, "version": res.get("version", "")})
            except Exception as e:  # noqa: BLE001
                ev_q.put({"action": "ffmpeg_done", "ok": False, "error": str(e)})
        threading.Thread(target=worker, daemon=True, name="ffmpeg-install").start()

    def new_pin() -> str:
        return f"{random.randint(1000, 9999)}"

    def on_pin_toggle():
        if pin_var.get():
            pin = new_pin()
            state.set_pin(pin)
            pin_lbl_var.set(f"PIN: {pin}")
            append_log(f"🔒 PIN 보호 켜짐 — PIN {pin}")
        else:
            state.set_pin(None)
            pin_lbl_var.set("")
            append_log("🔓 PIN 보호 꺼짐")

    # bindings
    srv_btn.configure(command=toggle_server)
    copy_btn.configure(command=copy_url)
    add_btn.configure(command=add_files)
    addf_btn.configure(command=add_folder)
    rm_btn.configure(command=remove_selected)
    clr_btn.configure(command=clear_list)
    open_btn.configure(command=open_recv)
    chg_btn.configure(command=change_recv)
    new_folder_btn.configure(command=new_folder)
    ff_btn.configure(command=install_ffmpeg_clicked)
    pin_chk.configure(command=on_pin_toggle)
    folder_box.bind("<<ComboboxSelected>>", on_folder_selected)
    ip_box.bind("<<ComboboxSelected>>", lambda _e: (update_url_display()))
    tree.bind("<Double-1>", lambda _e: None)

    # ---------- live transfer panel helpers ----------
    KIND_LABEL = {"download": "다운로드", "upload": "업로드", "transcode": "MP4 변환", "install": "ffmpeg 설치"}
    STATUS_LABEL = {"active": "진행 중", "done": "완료", "error": "실패", "canceled": "취소됨"}
    xfer_hist: dict[str, list] = {}

    def draw_bar(pct: float):
        bar_canvas.delete("all")
        w = max(1, bar_canvas.winfo_width())
        h = 16
        bar_canvas.create_rectangle(0, 0, w, h, fill="#e3e7f3", outline="")
        fillw = int(w * max(0.0, min(100.0, pct)) / 100.0)
        if fillw > 0:
            bar_canvas.create_rectangle(0, 0, fillw, h, fill="#4338ca", outline="")

    def draw_spark(hist: list):
        spark_canvas.delete("all")
        w = max(1, spark_canvas.winfo_width())
        h = 54
        spark_canvas.create_line(0, h - 3, w, h - 3, fill="#c7cde4")
        if not hist or len(hist) < 2:
            return
        mx = max(hist) or 1.0
        n = len(hist)
        slots = 48
        step = w / float(slots - 1)
        start = slots - n if n <= slots else 0
        pts = []
        for i, v in enumerate(hist[-slots:]):
            x = (start + i) * step
            y = h - 6 - (max(0.0, v) / mx) * (h - 14)
            pts.extend([x, y])
        if len(pts) < 4:
            return
        poly = [pts[0], h] + pts + [pts[-2], h]
        spark_canvas.create_polygon(*poly, fill="#dde0ff", outline="")
        spark_canvas.create_line(*pts, fill="#4338ca", width=2, smooth=True)

    def poll_transfers():
        try:
            items = state.list_transfers()
            actives = [t for t in items if t["status"] == "active"]
            primary = actives[0] if actives else (items[0] if items else None)
            if primary:
                tid = primary["id"]
                hist = xfer_hist.setdefault(tid, [])
                hist.append(float(primary.get("speed") or 0.0))
                if len(hist) > 48:
                    hist.pop(0)
                if len(xfer_hist) > 12:
                    for k in list(xfer_hist):
                        if k != tid and not any(a["id"] == k for a in actives):
                            xfer_hist.pop(k, None)
                mark = "▶ " if primary["status"] == "active" else "✓ "
                extra = f"  (+{len(actives) - 1}개 더 진행 중)" if len(actives) > 1 else ""
                xf_name_var.set(mark + primary["name"] + extra)
                kind_label = KIND_LABEL.get(primary["kind"], primary["kind"])
                eta = ""
                if primary["status"] == "active" and primary.get("eta") is not None:
                    eta = f" · 남은 시간 {int(primary['eta'])}초"
                mbps = float(primary.get("speed") or 0.0) / (1024.0 * 1024.0)
                xf_meta_var.set(
                    f"{kind_label} · {primary['pct']:.1f}% · {mbps:.1f} MB/s{eta} · "
                    f"{core.human_size(primary['done'])} / {core.human_size(primary['total'])} · "
                    f"{STATUS_LABEL.get(primary['status'], primary['status'])}")
                draw_bar(primary["pct"])
                draw_spark(hist)
            else:
                xf_name_var.set("대기 중 — 전송이 시작되면 여기에 표시돼요")
                xf_meta_var.set("")
                draw_bar(0)
                draw_spark([])
        except Exception:
            pass
        root.after(250, poll_transfers)

    def poll_events():
        try:
            dirty = False
            while True:
                ev = ev_q.get_nowait()
                if ev.get("action") == "ffmpeg_done":
                    on_ffmpeg_done(ev)
                    continue
                client = f" · {ev.get('client')}" if ev.get("client") else ""
                append_log(f"{ev.get('icon', '•')} {ev.get('text', '')}{client}")
                dirty = True
        except queue.Empty:
            pass
        if dirty:
            refresh_list()
            refresh_folders()
        root.after(300, poll_events)

    def on_close():
        try:
            if state.transcoder is not None:
                state.transcoder.close()
        except Exception:
            pass
        try:
            ui.stop()
        except Exception:
            pass
        try:
            root.destroy()
        except Exception:
            pass

    root.protocol("WM_DELETE_WINDOW", on_close)
    root.bind("<Control-o>", lambda _e: add_files())
    root.bind("<F5>", lambda _e: (refresh_list(), refresh_folders()))

    refresh_list()
    refresh_folders()
    refresh_ffmpeg_status()
    if not args.no_autostart:
        start_server()
    else:
        update_url_display()
    root.after(300, poll_events)
    root.after(250, poll_transfers)
    root.mainloop()
    return 0


# ---------------------------------------------------------------------------
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="응전송", description="응전송 — PC ↔ 폰 Wi-Fi 파일 전송")
    ap.add_argument("--selftest", nargs="?", const="", default=None,
                    help="자체 점검 후 결과 JSON을 저장하고 종료 (예: --selftest report.json)")
    ap.add_argument("--port", type=int, default=core.DEFAULT_PORT, help="HTTP 포트 (기본 8765)")
    ap.add_argument("--no-autostart", action="store_true", help="서버를 자동 시작하지 않음")
    args = ap.parse_args(argv)
    if args.selftest is not None:
        return run_selftest(args.selftest or None)
    return run_gui(args)


if __name__ == "__main__":
    sys.exit(main())

# -*- coding: utf-8 -*-
"""Local verification suite for 응전송 v2 (stdlib only).

Run:  python test_server.py [-v]
Covers: Korean filename RFC 5987 download, Range 206/416, inline stream,
streaming upload + collision rename, chunked upload, path traversal rejection,
share unpublish vs received delete, PIN auth (cookie + ?pin), port fallback,
QR generation, LAN IP detection and clean server shutdown.
v2 additions: receive subfolders (create/list/sanitize/traversal/symlink),
upload into subfolder, active folder, shared folder group labels, live transfer
progress API (/api/transfers), transcoder probe heuristics + progress parser,
real ffmpeg transcode job end-to-end (progress, cache, /converted Range 206,
cancel temp cleanup) and ffmpeg zip install (fake binaries).
"""
from __future__ import annotations

import http.client
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import server as core  # noqa: E402

VIDEO_NAME = "테스트 영상 2026.mp4"
VIDEO_DATA = bytes((i * 31 + 7) & 0xFF for i in range(300_000))


class EungServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix="eungsend-test-"))
        cls.share_dir = cls.tmp / "share"
        cls.recv_dir = cls.tmp / "받은파일"
        cls.share_dir.mkdir()
        cls.recv_dir.mkdir()
        cls.video = cls.share_dir / VIDEO_NAME
        cls.video.write_bytes(VIDEO_DATA)
        cls.docx = cls.share_dir / "보고서.docx"
        cls.docx.write_bytes(b"PK\x03\x04doc")
        cls.events = []
        cls.state = core.ShareState(receive_dir=cls.recv_dir, log_cb=cls.events.append)
        cls.srv = core.EungServer(cls.state, ui_loader=core.load_ui_html, host="127.0.0.1", port=core.DEFAULT_PORT)
        cls.port = cls.srv.start(host="127.0.0.1", port=core.DEFAULT_PORT)
        res = cls.state.add_paths([str(cls.video), str(cls.docx)])
        assert res["added"] == 2, res
        cls.files = {f["name"]: f for f in cls.state.list_files()}
        cls.vid_id = cls.files[VIDEO_NAME]["id"]

    @classmethod
    def tearDownClass(cls):
        cls.srv.stop()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    # -- helpers ----------------------------------------------------------
    def req(self, method, path, headers=None, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            c.request(method, path, body=body, headers=headers or {})
            r = c.getresponse()
            payload = r.read()
            return r.status, {k.lower(): v for k, v in r.getheaders()}, payload
        finally:
            c.close()

    def raw(self, data: bytes) -> bytes:
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as s:
            s.sendall(data)
            s.settimeout(5)
            buf = b""
            try:
                while True:
                    chunk = s.recv(65536)
                    if not chunk:
                        break
                    buf += chunk
            except socket.timeout:
                pass
        return buf

    def raw_status(self, path: str) -> int:
        resp = self.raw(f"GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n".encode("ascii"))
        return int(resp.split(b" ", 2)[1].decode())

    # -- tests ------------------------------------------------------------
    def test_01_index_html_offline(self):
        st, hd, body = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn("text/html", hd["content-type"])
        html = body.decode("utf-8")
        self.assertIn("응전송", html)
        self.assertIn("여러 파일 선택", html)
        self.assertNotIn("http://", html)
        self.assertNotIn("https://", html)
        self.assertNotRegex(html, r"<script[^>]+src\s*=")
        self.assertNotRegex(html, r"<link[^>]+href\s*=")
        self.assertNotIn("eval(", html)

    def test_02_api_files(self):
        st, _, body = self.req("GET", "/api/files")
        self.assertEqual(st, 200)
        j = json.loads(body)
        names = {f["name"] for f in j["files"]}
        self.assertIn(VIDEO_NAME, names)
        v = [f for f in j["files"] if f["name"] == VIDEO_NAME][0]
        self.assertEqual(v["category"], "video")
        self.assertTrue(v["playable"])
        self.assertEqual(v["source"], "shared")
        self.assertEqual(v["size"], len(VIDEO_DATA))
        d = [f for f in j["files"] if f["name"] == "보고서.docx"][0]
        self.assertEqual(d["category"], "doc")

    def test_03_korean_filename_rfc5987(self):
        st, hd, body = self.req("GET", f"/dl/{self.vid_id}")
        self.assertEqual(st, 200)
        self.assertEqual(body, VIDEO_DATA)
        cd = hd["content-disposition"]
        enc = urllib.parse.quote(VIDEO_NAME, safe="")
        self.assertTrue(cd.startswith("attachment;"), cd)
        self.assertIn(f"filename*=UTF-8''{enc}", cd)
        self.assertEqual(hd["content-length"], str(len(VIDEO_DATA)))
        self.assertEqual(hd["accept-ranges"], "bytes")
        self.assertEqual(hd["content-type"], "video/mp4")

    def test_04_range_206(self):
        st, hd, body = self.req("GET", f"/dl/{self.vid_id}", {"Range": "bytes=100-199"})
        self.assertEqual(st, 206)
        self.assertEqual(hd["content-range"], f"bytes 100-199/{len(VIDEO_DATA)}")
        self.assertEqual(hd["content-length"], "100")
        self.assertEqual(body, VIDEO_DATA[100:200])

    def test_05_range_open_ended_and_suffix(self):
        st, hd, body = self.req("GET", f"/dl/{self.vid_id}", {"Range": "bytes=299900-"})
        self.assertEqual(st, 206)
        self.assertEqual(body, VIDEO_DATA[299900:])
        self.assertEqual(hd["content-range"], f"bytes 299900-{len(VIDEO_DATA) - 1}/{len(VIDEO_DATA)}")

        st, hd, body = self.req("GET", f"/dl/{self.vid_id}", {"Range": "bytes=-32"})
        self.assertEqual(st, 206)
        self.assertEqual(body, VIDEO_DATA[-32:])

    def test_06_range_invalid_416(self):
        st, hd, _ = self.req("GET", f"/dl/{self.vid_id}", {"Range": f"bytes={len(VIDEO_DATA)}-"})
        self.assertEqual(st, 416)
        self.assertEqual(hd["content-range"], f"bytes */{len(VIDEO_DATA)}")
        st, hd, _ = self.req("GET", f"/dl/{self.vid_id}", {"Range": "bytes=500-100"})
        self.assertEqual(st, 416)

    def test_07_head_download(self):
        st, hd, body = self.req("HEAD", f"/dl/{self.vid_id}")
        self.assertEqual(st, 200)
        self.assertEqual(body, b"")
        self.assertEqual(hd["content-length"], str(len(VIDEO_DATA)))

    def test_08_stream_inline(self):
        st, hd, _ = self.req("HEAD", f"/stream/{self.vid_id}")
        self.assertEqual(st, 200)
        self.assertTrue(hd["content-disposition"].startswith("inline;"))
        self.assertEqual(hd["content-type"], "video/mp4")
        st, hd, body = self.req("GET", f"/stream/{self.vid_id}", {"Range": "bytes=1024-4095"})
        self.assertEqual(st, 206)
        self.assertEqual(body, VIDEO_DATA[1024:4096])
        self.assertEqual(hd["content-range"], f"bytes 1024-4095/{len(VIDEO_DATA)}")

    def test_09_stream_pdf_and_image_mime(self):
        pdf = self.share_dir / "문서.pdf"
        jpg = self.share_dir / "사진.JPG"
        pdf.write_bytes(b"%PDF-1.4 test")
        jpg.write_bytes(b"\xff\xd8\xff\xe0jpeg")
        self.state.add_paths([str(pdf), str(jpg)])
        files = {f["name"]: f for f in self.state.list_files()}
        _, hd, _ = self.req("HEAD", f"/stream/{files['문서.pdf']['id']}")
        self.assertEqual(hd["content-type"], "application/pdf")
        _, hd2, _ = self.req("HEAD", f"/stream/{files['사진.JPG']['id']}")
        self.assertEqual(hd2["content-type"], "image/jpeg")
        self.assertEqual(files["사진.JPG"]["category"], "image")

    def test_10_stream_upload_korean(self):
        name = "폰에서 보낸 동영상 (최종).mov"
        payload = os.urandom(800_000)
        st, _, body = self.req("POST", "/api/upload",
                               {"X-Filename": urllib.parse.quote(name, safe=""),
                                "Content-Type": "application/octet-stream"}, payload)
        self.assertEqual(st, 201, body[:200])
        j = json.loads(body)
        self.assertEqual(j["name"], name)
        self.assertEqual(j["size"], len(payload))
        self.assertTrue((self.recv_dir / name).is_file())
        self.assertEqual((self.recv_dir / name).read_bytes(), payload)
        # listed + downloadable
        files = {f["name"]: f for f in self.state.list_files()}
        self.assertIn(name, files)
        self.assertEqual(files[name]["source"], "received")
        st2, _, dl = self.req("GET", f"/dl/{files[name]['id']}")
        self.assertEqual(st2, 200)
        self.assertEqual(dl, payload)
        # no temp .part left
        self.assertEqual([p.name for p in self.recv_dir.glob("*.part")], [])

    def test_11_upload_collision_auto_rename(self):
        b1 = b"first-" + os.urandom(1000)
        b2 = b"second-" + os.urandom(1000)
        st1, _, r1 = self.req("POST", "/api/upload", {"X-Filename": "cluster.bin"}, b1)
        st2, _, r2 = self.req("POST", "/api/upload", {"X-Filename": "cluster.bin"}, b2)
        st3, _, r3 = self.req("POST", "/api/upload", {"X-Filename": "cluster.bin"}, b1)
        self.assertEqual((st1, st2, st3), (201, 201, 201))
        self.assertEqual(json.loads(r1)["name"], "cluster.bin")
        self.assertEqual(json.loads(r2)["name"], "cluster (1).bin")
        self.assertEqual(json.loads(r3)["name"], "cluster (2).bin")
        self.assertEqual((self.recv_dir / "cluster (1).bin").read_bytes(), b2)

    def test_12_upload_b64_header_and_chunked(self):
        name = "base64이름.txt"
        import base64
        st, _, body = self.req("POST", "/api/upload",
                               {"X-Filename-B64": base64.b64encode(name.encode()).decode()}, b"hello")
        self.assertEqual(st, 201)
        self.assertEqual(json.loads(body)["name"], name)
        # chunked transfer encoding
        payload = b"chunked-upload-body-" * 100
        chunked = b"%x\r\n%s\r\n0\r\n\r\n" % (len(payload), payload)
        req = (b"POST /api/upload HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n"
               b"X-Filename: chunked.bin\r\nConnection: close\r\n\r\n" + chunked)
        resp = self.raw(req)
        self.assertTrue(resp.startswith(b"HTTP/1.1 201"), resp[:80])
        self.assertEqual((self.recv_dir / "chunked.bin").read_bytes(), payload)

    def test_13_upload_missing_name_or_body(self):
        st, _, _ = self.req("POST", "/api/upload", {}, b"data")
        self.assertEqual(st, 400)
        st, _, _ = self.req("POST", "/api/upload", {"X-Filename": "noname.txt"})
        self.assertEqual(st, 411)

    def test_14_upload_name_traversal_blocked(self):
        st, _, body = self.req("POST", "/api/upload",
                               {"X-Filename": urllib.parse.quote("../../../outside.txt", safe="")}, b"x")
        self.assertEqual(st, 201)
        self.assertEqual(json.loads(body)["name"], "outside.txt")
        self.assertTrue((self.recv_dir / "outside.txt").is_file())
        self.assertFalse((self.tmp / "outside.txt").exists())
        self.assertFalse((self.tmp.parent / "outside.txt").exists())
        # windows-illegal chars stripped
        st, _, body = self.req("POST", "/api/upload",
                               {"X-Filename": urllib.parse.quote('C:\\temp\\a<b>c:d|e?.txt', safe="")}, b"y")
        self.assertEqual(st, 201)
        nm = json.loads(body)["name"]
        self.assertEqual(nm, "abcde.txt")

    def test_15_path_traversal_rejected(self):
        self.assertEqual(self.raw_status("/dl/../../etc/passwd"), 403)
        self.assertEqual(self.raw_status("/dl/%2e%2e%2fserver.py"), 403)
        self.assertEqual(self.raw_status("/stream/..%5c..%5cserver.py"), 403)
        self.assertEqual(self.raw_status("/dl/..%2f..%2fserver.py"), 403)
        self.assertEqual(self.raw_status("/dl/doesnotexist"), 404)
        self.assertEqual(self.raw_status("/stream/doesnotexist"), 404)
        self.assertEqual(self.raw_status("/api/file/doesnotexist"), 404)
        self.assertEqual(self.raw_status("/etc/passwd"), 404)
        self.assertEqual(self.raw_status("/dl/" + self.vid_id + "/extra"), 404)
        # id with slash-encoded junk cannot resolve
        self.assertEqual(self.raw_status("/dl/%2e%2e"), 403)

    def test_16_delete_shared_only_unpublishes(self):
        tmp_file = self.share_dir / "임시 공유.txt"
        tmp_file.write_text("keep me", encoding="utf-8")
        self.state.add_paths([str(tmp_file)])
        fid = [f["id"] for f in self.state.list_files() if f["name"] == "임시 공유.txt"][0]
        st, _, body = self.req("DELETE", f"/api/file/{fid}")
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["removed"], "share")
        self.assertTrue(tmp_file.is_file())  # original untouched
        self.assertEqual(self.req("GET", f"/dl/{fid}")[0], 404)
        self.assertNotIn(fid, [f["id"] for f in self.state.list_files()])

    def test_17_delete_received_needs_confirm(self):
        (self.recv_dir / "지울파일.bin").write_bytes(b"bye")
        rid = [f["id"] for f in self.state.list_files() if f["name"] == "지울파일.bin"][0]
        st, _, body = self.req("DELETE", f"/api/file/{rid}")
        self.assertEqual(st, 400)
        self.assertEqual(json.loads(body)["error"], "confirm_required")
        self.assertTrue((self.recv_dir / "지울파일.bin").is_file())
        st, _, body = self.req("DELETE", f"/api/file/{rid}?delete=1")
        self.assertEqual(st, 200)
        self.assertFalse((self.recv_dir / "지울파일.bin").exists())

    def test_18_pin_protection(self):
        self.state.set_pin("4821")
        try:
            st, _, body = self.req("GET", "/api/files")
            self.assertEqual(st, 401)
            self.assertTrue(json.loads(body)["pinRequired"])
            self.assertEqual(self.req("GET", f"/dl/{self.vid_id}")[0], 401)
            self.assertEqual(self.req("GET", f"/stream/{self.vid_id}")[0], 401)
            self.assertEqual(self.req("DELETE", f"/api/file/{self.vid_id}")[0], 401)
            self.assertEqual(self.req("POST", "/api/upload", {"X-Filename": "x.bin"}, b"x")[0], 401)
            # / and /api/status stay public
            self.assertEqual(self.req("GET", "/")[0], 200)
            st, _, sb = self.req("GET", "/api/status")
            self.assertEqual(st, 200)
            self.assertEqual(json.loads(sb), {"ok": True, "app": "응전송", "version": core.VERSION,
                                              "pinRequired": True, "authed": False})
            # wrong pin
            st, _, _ = self.req("POST", "/api/auth", {"Content-Type": "application/json"},
                                json.dumps({"pin": "0000"}).encode())
            self.assertEqual(st, 401)
            # right pin → cookie
            st, hd, body = self.req("POST", "/api/auth", {"Content-Type": "application/json"},
                                    json.dumps({"pin": "4821"}).encode())
            self.assertEqual(st, 200)
            cookie = hd["set-cookie"].split(";", 1)[0]
            self.assertTrue(cookie.startswith("eungsend_session="))
            self.assertIn("HttpOnly", hd["set-cookie"])
            st, _, _ = self.req("GET", "/api/files", {"Cookie": cookie})
            self.assertEqual(st, 200)
            st, hd, body = self.req("GET", f"/stream/{self.vid_id}", {"Cookie": cookie, "Range": "bytes=0-9"})
            self.assertEqual(st, 206)
            self.assertEqual(body, VIDEO_DATA[:10])
            # query pin works and sets cookie
            st, hd, _ = self.req("GET", f"/dl/{self.vid_id}?pin=4821")
            self.assertEqual(st, 200)
            self.assertIn("eungsend_session=", hd.get("set-cookie", ""))
            self.assertEqual(self.req("GET", f"/dl/{self.vid_id}?pin=1111")[0], 401)
            # bad cookie → 401
            self.assertEqual(self.req("GET", "/api/files", {"Cookie": "eungsend_session=bogus"})[0], 401)
            # logout
            st, _, _ = self.req("POST", "/api/logout", {"Cookie": cookie})
            self.assertEqual(st, 200)
            self.assertEqual(self.req("GET", "/api/files", {"Cookie": cookie})[0], 401)
        finally:
            self.state.set_pin(None)
        self.assertEqual(self.req("GET", "/api/files")[0], 200)

    def test_19_upload_in_receive_folder_not_duplicated(self):
        # a file dropped directly into the receive folder shows up automatically
        (self.recv_dir / "직접 넣은 파일.mp4").write_bytes(b"abc")
        files = [f for f in self.state.list_files() if f["name"] == "직접 넣은 파일.mp4"]
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0]["source"], "received")
        res = self.state.add_paths([str(self.recv_dir / "직접 넣은 파일.mp4")])
        self.assertEqual(res["added"], 0)

    def test_20_events_logged(self):
        icons = [e["icon"] for e in self.events]
        for ic in ("⬇", "▶", "⬆", "✖", "🗑"):
            self.assertIn(ic, icons, icons)

    def test_21_unknown_route_and_methods(self):
        self.assertEqual(self.req("GET", "/nope")[0], 404)
        self.assertEqual(self.req("POST", "/api/files")[0], 404)
        st, hd, _ = self.req("OPTIONS", "/api/files")
        self.assertEqual(st, 204)

    def test_22_zz_server_stops_cleanly(self):
        # uses a separate server instance so the class-level server stays usable for other tests
        st2 = core.ShareState(receive_dir=self.recv_dir)
        s2 = core.EungServer(st2, ui_loader=core.load_ui_html, host="127.0.0.1", port=0 or core.DEFAULT_PORT)
        # busy-port auto fallback
        blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        busy = blocker.getsockname()[1]
        try:
            p = s2.start(host="127.0.0.1", port=busy)
            self.assertNotEqual(p, busy)
            self.assertTrue(s2.running)
            self.assertIsNotNone(s2.url())
            httpd, thread = s2.httpd, s2.thread
            s2.stop()
            self.assertFalse(s2.running)
            self.assertIsNone(s2.httpd)
            # the listening socket itself is closed and its serve loop has ended
            self.assertEqual(httpd.socket.fileno(), -1)
            self.assertFalse(thread.is_alive())
            # and the port is free again: a fresh socket can bind it.
            # (Not by connect(): on Windows a closed loopback port keeps
            # retrying the SYN for ~2 s and CI runners can drop it, so a
            # refused/timed-out connect is slow and platform dependent.)
            deadline = time.time() + 3.0
            last_err = None
            while True:
                probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                try:
                    probe.bind(("127.0.0.1", p))
                    probe.close()
                    break
                except OSError as e:
                    last_err = e
                    probe.close()
                    if time.time() >= deadline:
                        self.fail(f"port {p} was not released after stop(): {last_err}")
                    time.sleep(0.05)
        finally:
            blocker.close()
            s2.stop()

    def test_23_received_folder_default_path(self):
        p = core.default_receive_dir()
        self.assertEqual(p.name, "응전송_받은파일")
        self.assertEqual(p.parent.name in ("Downloads", Path.home().name), True)

    def test_24_qr_and_lan_helpers(self):
        import main as app
        png = app.qr_png_bytes("http://192.168.0.5:8765/")
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        from PIL import Image
        import io
        img = Image.open(io.BytesIO(png))
        self.assertEqual(img.size, (232, 232))
        ips = app.detect_lan_ips()
        self.assertTrue(ips)
        for ip in ips:
            self.assertFalse(ip.startswith("127."))
            self.assertFalse(ip.startswith("169.254."))

    # ------------------------------------------------------------------ v2
    def _raw_download_socket(self, path: str, rcvbuf: int = 32768):
        """Open a download with a tiny receive buffer so the server stays busy mid-stream."""
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, rcvbuf)
        except OSError:
            pass
        s.settimeout(10)
        s.connect(("127.0.0.1", self.port))
        s.sendall(f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n".encode("ascii"))
        return s

    def test_25_folders_create_list_sanitize(self):
        st, _, body = self.req("GET", "/api/folders")
        self.assertEqual(st, 200)
        j = json.loads(body)
        self.assertTrue(j["ok"])
        self.assertIn("", [f["name"] for f in j["folders"]])
        st, _, body = self.req("POST", "/api/folders", {"Content-Type": "application/json"},
                               json.dumps({"name": "사이판_사진"}).encode())
        self.assertEqual(st, 200, body[:200])
        j = json.loads(body)
        self.assertEqual(j["name"], "사이판_사진")
        self.assertTrue(j["created"])
        self.assertTrue((self.recv_dir / "사이판_사진").is_dir())
        self.assertIn("사이판_사진", [f["name"] for f in j["folders"]])
        # duplicate create is idempotent
        st, _, body = self.req("POST", "/api/folders", {"Content-Type": "application/json"},
                               json.dumps({"name": "사이판_사진"}).encode())
        self.assertEqual(st, 200)
        self.assertFalse(json.loads(body)["created"])
        # Windows-forbidden characters are sanitized
        st, _, body = self.req("POST", "/api/folders", {"Content-Type": "application/json"},
                               json.dumps({"name": "아이들:영상?"}).encode())
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["name"], "아이들영상")
        # hidden cache folder is never listed
        (self.recv_dir / ".eungsend_cache").mkdir(exist_ok=True)
        st, _, body = self.req("GET", "/api/folders")
        names = [f["name"] for f in json.loads(body)["folders"]]
        self.assertNotIn(".eungsend_cache", names)

    def test_26_folders_traversal_blocked(self):
        for bad in ("../evil", "a/b", "a\\b", "C:\\evil", "D:", "CON", "nul", "..", ".hidden",
                    "COM1", "x\x00y"):
            st, _, _ = self.req("POST", "/api/folders", {"Content-Type": "application/json"},
                                json.dumps({"name": bad}).encode())
            self.assertEqual(st, 400, f"{bad!r} → {st}")
        self.assertFalse((self.tmp / "evil").exists())
        self.assertFalse((self.recv_dir.parent / "evil").exists())
        for bad in ("../x", "a/b", "없는폴더"):
            st, _, _ = self.req("POST", "/api/folders/active", {"Content-Type": "application/json"},
                                json.dumps({"name": bad}).encode())
            self.assertEqual(st, 400, f"active {bad!r} → {st}")
        st, _, _ = self.req("POST", "/api/upload",
                            {"X-Filename": "x.txt", "X-Folder": urllib.parse.quote("../../evil", safe="")}, b"x")
        self.assertEqual(st, 400)
        st, _, _ = self.req("POST", "/api/upload",
                            {"X-Filename": "x.txt", "X-Folder": urllib.parse.quote("a/b", safe="")}, b"x")
        self.assertEqual(st, 400)
        self.assertFalse((self.tmp / "evil").exists())
        # sanitize_folder_name helper directly
        self.assertEqual(core.sanitize_folder_name(""), "")
        self.assertIsNone(core.sanitize_folder_name(".."))
        self.assertEqual(core.sanitize_folder_name("  여행:사진  "), "여행사진")

    def test_27_upload_into_subfolder_and_delete(self):
        payload = os.urandom(150_000)
        st, _, body = self.req("POST", "/api/upload",
                               {"X-Filename": urllib.parse.quote("바다.jpg", safe=""),
                                "X-Folder": urllib.parse.quote("사이판_사진", safe="")}, payload)
        self.assertEqual(st, 201, body[:200])
        j = json.loads(body)
        self.assertEqual(j["folder"], "사이판_사진")
        dest = self.recv_dir / "사이판_사진" / "바다.jpg"
        self.assertTrue(dest.is_file())
        self.assertEqual(dest.read_bytes(), payload)
        self.assertFalse((self.recv_dir / "바다.jpg").exists())
        # listed with folder + downloadable
        files = {f["id"]: f for f in self.state.list_files()}
        self.assertEqual(files[j["id"]]["folder"], "사이판_사진")
        st, _, data = self.req("GET", f"/dl/{j['id']}")
        self.assertEqual(st, 200)
        self.assertEqual(data, payload)
        # collision is renamed inside the subfolder only
        st, _, body2 = self.req("POST", "/api/upload",
                                {"X-Filename": urllib.parse.quote("바다.jpg", safe=""),
                                 "X-Folder": urllib.parse.quote("사이판_사진", safe="")}, payload)
        self.assertEqual(st, 201)
        self.assertEqual(json.loads(body2)["name"], "바다 (1).jpg")
        self.assertFalse((self.recv_dir / "바다.jpg").exists())
        # delete with confirm
        st, _, _ = self.req("DELETE", f"/api/file/{j['id']}")
        self.assertEqual(st, 400)
        st, _, body3 = self.req("DELETE", f"/api/file/{j['id']}?delete=1")
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body3)["removed"], "file")
        self.assertFalse(dest.exists())

    def test_28_active_folder_default_upload(self):
        st, _, body = self.req("POST", "/api/folders/active", {"Content-Type": "application/json"},
                               json.dumps({"name": "사이판_사진"}).encode())
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["active"], "사이판_사진")
        try:
            st, _, body = self.req("GET", "/api/folders")
            self.assertEqual(json.loads(body)["active"], "사이판_사진")
            st, _, body = self.req("POST", "/api/upload", {"X-Filename": "active.bin"}, b"active-bytes")
            self.assertEqual(st, 201)
            self.assertEqual(json.loads(body)["folder"], "사이판_사진")
            self.assertTrue((self.recv_dir / "사이판_사진" / "active.bin").is_file())
        finally:
            st, _, body = self.req("POST", "/api/folders/active", {"Content-Type": "application/json"},
                                   b'{"name": ""}')
            self.assertEqual(st, 200)
            self.assertEqual(json.loads(body)["active"], "")
        st, _, _ = self.req("POST", "/api/upload", {"X-Filename": "root-after.bin"}, b"root")
        self.assertEqual(st, 201)
        self.assertTrue((self.recv_dir / "root-after.bin").is_file())

    def test_29_symlink_folder_blocked(self):
        outside = self.tmp / "outside"
        outside.mkdir(exist_ok=True)
        link = self.recv_dir / "link_out"
        try:
            if link.is_symlink() or link.exists():
                link.unlink()
            os.symlink(str(outside), str(link), target_is_directory=True)
        except (OSError, NotImplementedError, AttributeError) as e:
            self.skipTest(f"symlink not permitted: {e}")
        link_file = self.recv_dir / "link_file.txt"
        try:
            st, _, body = self.req("GET", "/api/folders")
            names = [f["name"] for f in json.loads(body)["folders"]]
            self.assertNotIn("link_out", names)
            st, _, _ = self.req("POST", "/api/upload", {"X-Filename": "x.txt", "X-Folder": "link_out"}, b"x")
            self.assertEqual(st, 400)
            self.assertFalse((outside / "x.txt").exists())
            (outside / "secret.txt").write_text("secret", encoding="utf-8")
            os.symlink(str(outside / "secret.txt"), str(link_file))
            names = [f["name"] for f in self.state.list_files()]
            self.assertNotIn("link_file.txt", names)
        finally:
            for p in (link, link_file):
                try:
                    p.unlink()
                except Exception:
                    pass

    def test_30_shared_folder_group_label(self):
        grp = self.tmp / "사이판_그룹"
        grp.mkdir(exist_ok=True)
        (grp / "g1.jpg").write_bytes(b"jpg1")
        (grp / "g2.jpg").write_bytes(b"jpg2")
        res = self.state.add_folder(grp)
        self.assertEqual(res["added"], 2)
        self.assertEqual(res["group"], "사이판_그룹")
        files = {f["name"]: f for f in self.state.list_files()}
        self.assertEqual(files["g1.jpg"]["folder"], "사이판_그룹")
        self.assertEqual(files["g2.jpg"]["folder"], "사이판_그룹")
        self.assertTrue((grp / "g1.jpg").is_file())  # original untouched, no copy
        rf = [f for f in self.state.list_files() if f["name"] == "root-after.bin"][0]
        self.assertEqual(rf["folder"], "")

    def test_31_transfers_upload_record(self):
        payload = b"z" * 123_456
        st, _, _ = self.req("POST", "/api/upload", {"X-Filename": "progress-up.bin"}, payload)
        self.assertEqual(st, 201)
        st, _, body = self.req("GET", "/api/transfers?kind=upload")
        self.assertEqual(st, 200)
        rec = [t for t in json.loads(body)["transfers"] if t["name"] == "progress-up.bin"]
        self.assertEqual(len(rec), 1)
        self.assertEqual(rec[0]["status"], "done")
        self.assertEqual(rec[0]["total"], len(payload))
        self.assertEqual(rec[0]["pct"], 100.0)

    def test_32_transfers_live_download_and_cancel(self):
        big = self.share_dir / "big_progress.bin"
        big_data = os.urandom(32_000_000)
        big.write_bytes(big_data)
        self.state.add_paths([str(big)])
        bid = [f["id"] for f in self.state.list_files() if f["name"] == "big_progress.bin"][0]
        s = self._raw_download_socket(f"/dl/{bid}")
        try:
            buf = b""
            while b"\r\n\r\n" not in buf:
                c = s.recv(4096)
                if not c:
                    break
                buf += c
            head, _, rest = buf.partition(b"\r\n\r\n")
            self.assertIn(b"200", head.split(b"\r\n", 1)[0])
            got = len(rest)
            while got < 300_000:
                c = s.recv(32_768)
                if not c:
                    break
                got += len(c)
            time.sleep(0.3)
            st, _, body = self.req("GET", f"/api/transfers?entry_id={bid}&kind=download")
            tl = json.loads(body)["transfers"]
            active = [t for t in tl if t["status"] == "active"]
            self.assertTrue(active, tl)
            a0 = active[0]
            self.assertGreater(a0["pct"], 0)
            self.assertLess(a0["pct"], 100)
            self.assertEqual(a0["total"], len(big_data))
            self.assertGreater(a0["done"], 0)
            while True:
                c = s.recv(262_144)
                if not c:
                    break
        finally:
            s.close()
        done_rec = None
        deadline = time.time() + 5
        while time.time() < deadline:
            _, _, body = self.req("GET", f"/api/transfers?entry_id={bid}&kind=download")
            done_rec = next((t for t in json.loads(body)["transfers"] if t["status"] == "done"), None)
            if done_rec:
                break
            time.sleep(0.1)
        self.assertIsNotNone(done_rec)
        self.assertEqual(done_rec["pct"], 100.0)
        # cancel mid-download → canceled status
        big2 = self.share_dir / "cancel_progress.bin"
        big2.write_bytes(os.urandom(32_000_000))
        self.state.add_paths([str(big2)])
        cid = [f["id"] for f in self.state.list_files() if f["name"] == "cancel_progress.bin"][0]
        s2 = self._raw_download_socket(f"/dl/{cid}")
        s2.recv(65536)
        time.sleep(0.2)
        s2.close()
        cancel_rec = None
        deadline = time.time() + 5
        while time.time() < deadline:
            _, _, body = self.req("GET", f"/api/transfers?entry_id={cid}&kind=download")
            cancel_rec = next((t for t in json.loads(body)["transfers"] if t["status"] == "canceled"), None)
            if cancel_rec:
                break
            time.sleep(0.1)
        self.assertIsNotNone(cancel_rec, "client abort was not tracked as canceled")

    def test_33_transcoder_heuristic_and_parser(self):
        import transcoder as tcmod
        self.assertEqual(tcmod.parse_out_time("out_time_us=1500000"), 1_500_000)
        self.assertEqual(tcmod.parse_out_time("out_time_ms=2500000"), 2_500_000)
        self.assertEqual(tcmod.parse_out_time("out_time=00:01:02.500000"), 62_500_000)
        self.assertIsNone(tcmod.parse_out_time("progress=continue"))
        self.assertAlmostEqual(tcmod.progress_pct(5_000_000, 10_000_000), 50.0)
        self.assertEqual(tcmod.progress_pct(20_000_000, 10_000_000), 99.9)
        tc0 = tcmod.Transcoder(self.recv_dir, search_path=False, extra_dirs=[], home_dir=self.tmp / "nohome")
        self.assertFalse(tc0.info()["available"])
        mp4h = tc0.probe(self.share_dir / "a.mp4")
        mkvh = tc0.probe(self.share_dir / "a.mkv")
        self.assertTrue(mp4h["compatible"] and mp4h["heuristic"])
        self.assertFalse(mkvh["compatible"] and mkvh["heuristic"])

    def test_34_transcode_real_ffmpeg_end_to_end(self):
        ff = shutil.which("ffmpeg")
        if not ff:
            self.skipTest("ffmpeg not installed")
        d = Path(tempfile.mkdtemp(dir=str(self.tmp)))
        mkv = d / "변환 테스트.mkv"
        subprocess.run([ff, "-y", "-loglevel", "error",
                        "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10",
                        "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2",
                        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", str(mkv)], check=True, timeout=60)
        tc = self.state.transcoder
        pr = tc.probe(mkv)
        self.assertFalse(pr["compatible"])
        self.assertFalse(pr["heuristic"])
        self.assertEqual(pr["vcodec"], "h264")
        self.assertEqual(pr["acodec"], "aac")
        self.state.add_paths([str(mkv)])
        fid = [f["id"] for f in self.state.list_files() if f["name"] == mkv.name][0]
        st, _, body = self.req("POST", f"/api/transcode/{fid}", {"Content-Type": "application/json"}, b"{}")
        self.assertEqual(st, 202, body[:240])
        j = json.loads(body)
        self.assertFalse(j["compatible"])
        self.assertFalse(j["cached"])
        jid = j["job"]["id"]
        job = None
        deadline = time.time() + 90
        while time.time() < deadline:
            _, _, b = self.req("GET", f"/api/jobs/{jid}")
            job = json.loads(b)["job"]
            if job["status"] not in ("running", "queued"):
                break
            time.sleep(0.1)
        self.assertEqual(job["status"], "done", job)
        self.assertEqual(job["pct"], 100)
        self.assertEqual(job["outputUrl"], f"/converted/{fid}")
        cache = self.recv_dir / ".eungsend_cache" / f"{fid}.mp4"
        self.assertTrue(cache.is_file())
        self.assertGreater(cache.stat().st_size, 500)
        # converted download (attachment mp4) + Range 206 + inline
        st, hd, data = self.req("GET", f"/converted/{fid}")
        self.assertEqual(st, 200)
        self.assertEqual(hd["content-type"], "video/mp4")
        self.assertIn("attachment", hd["content-disposition"])
        self.assertIn("filename*=UTF-8''", hd["content-disposition"])
        self.assertIn(b"ftyp", data[:32])
        st, hd, part = self.req("GET", f"/converted/{fid}", {"Range": "bytes=100-199"})
        self.assertEqual(st, 206)
        self.assertEqual(part, cache.read_bytes()[100:200])
        self.assertEqual(hd["content-range"], f"bytes 100-199/{cache.stat().st_size}")
        st, hd, _ = self.req("HEAD", f"/converted/{fid}?inline=1")
        self.assertEqual(st, 200)
        self.assertTrue(hd["content-disposition"].startswith("inline;"))
        # faststart: the moov atom should sit before mdat
        raw = cache.read_bytes()
        self.assertLess(raw.find(b"moov"), raw.find(b"mdat"), "faststart failed (moov after mdat)")
        # second request → cached done job (no re-encode)
        st, _, body = self.req("POST", f"/api/transcode/{fid}")
        self.assertEqual(st, 202)
        j2 = json.loads(body)
        self.assertTrue(j2["cached"])
        self.assertEqual(j2["job"]["status"], "done")
        # job list + list_files flags
        st, _, body = self.req("GET", "/api/jobs")
        self.assertTrue(any(x["id"] == jid for x in json.loads(body)["jobs"]))
        files = {f["id"]: f for f in self.state.list_files()}
        self.assertFalse(files[fid]["compatible"])
        self.assertTrue(files[fid]["cachedMp4"])

    def test_35_transcode_compatible_mp4_skips(self):
        ff = shutil.which("ffmpeg")
        if not ff:
            self.skipTest("ffmpeg not installed")
        d = Path(tempfile.mkdtemp(dir=str(self.tmp)))
        mp4 = d / "이미 호환.mp4"
        subprocess.run([ff, "-y", "-loglevel", "error",
                        "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10",
                        "-f", "lavfi", "-i", "sine=frequency=440", "-t", "1",
                        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-movflags", "+faststart", str(mp4)], check=True, timeout=60)
        pr = self.state.transcoder.probe(mp4)
        self.assertTrue(pr["compatible"], pr)
        self.assertEqual(pr["vcodec"], "h264")
        self.assertEqual(pr["acodec"], "aac")
        self.state.add_paths([str(mp4)])
        fid = [f["id"] for f in self.state.list_files() if f["name"] == mp4.name][0]
        st, _, body = self.req("POST", f"/api/transcode/{fid}")
        self.assertEqual(st, 200)
        j = json.loads(body)
        self.assertTrue(j["ok"] and j["compatible"] is True and j["job"] is None)
        self.assertFalse((self.recv_dir / ".eungsend_cache" / f"{fid}.mp4").exists())

    def test_36_transcode_cancel_cleanup(self):
        ff = shutil.which("ffmpeg")
        if not ff:
            self.skipTest("ffmpeg not installed")
        d = Path(tempfile.mkdtemp(dir=str(self.tmp)))
        mkv = d / "취소 테스트.mkv"
        subprocess.run([ff, "-y", "-loglevel", "error",
                        "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=25", "-t", "6",
                        "-c:v", "mpeg4", "-q:v", "5", str(mkv)], check=True, timeout=120)
        self.state.add_paths([str(mkv)])
        fid = [f["id"] for f in self.state.list_files() if f["name"] == mkv.name][0]
        st, _, body = self.req("POST", f"/api/transcode/{fid}", {"Content-Type": "application/json"}, b"{}")
        self.assertEqual(st, 202, body[:200])
        jid = json.loads(body)["job"]["id"]
        st, _, body = self.req("DELETE", f"/api/jobs/{jid}")
        self.assertEqual(st, 200)
        job = json.loads(body)["job"]
        self.assertEqual(job["status"], "canceled")
        cache = self.recv_dir / ".eungsend_cache"
        self.assertEqual(list(cache.glob(f"{fid}.*.part.mp4")), [])
        self.assertFalse((cache / f"{fid}.mp4").exists())
        # canceling again is harmless
        st, _, body = self.req("DELETE", f"/api/jobs/{jid}")
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["job"]["status"], "canceled")

    def test_37_ffmpeg_install_from_zip(self):
        import zipfile
        import transcoder as tcmod
        zpath = self.tmp / "fake_ffmpeg.zip"
        with zipfile.ZipFile(zpath, "w") as zf:
            zf.writestr("ffmpeg-build/bin/ffmpeg.exe", "#!/bin/sh\necho 'ffmpeg version 9.9-fake'\n")
            zf.writestr("ffmpeg-build/bin/ffprobe.exe", "#!/bin/sh\necho 'ffprobe version 9.9-fake'\n")
            zf.writestr("ffmpeg-build/README.txt", "fake")
        home = self.tmp / "fakehome"
        tc2 = tcmod.Transcoder(self.recv_dir, search_path=False, extra_dirs=[], home_dir=home)
        bad = self.tmp / "bad.zip"
        bad.write_bytes(b"not a zip")
        with self.assertRaises(ValueError):
            tc2.install_from_zip(bad)
        if os.name == "nt":
            with self.assertRaises(RuntimeError):
                tc2.install_from_zip(zpath)  # shell script is not a runnable .exe
            return
        res = tc2.install_from_zip(zpath)
        self.assertTrue(res["ok"])
        self.assertIn("9.9-fake", res["version"])
        self.assertTrue(Path(res["ffmpeg"]).is_file())
        self.assertTrue(Path(res["ffprobe"]).is_file())
        self.assertTrue(tc2.info()["available"])
        # HTTPS-only guard + clear offline error message
        with self.assertRaises(RuntimeError) as cm:
            tc2.install_ffmpeg(urls=["http://example.invalid/ffmpeg.zip"], timeout=2)
        self.assertIn("다운로드 실패", str(cm.exception))

    def test_38_transcode_missing_ffmpeg_hint(self):
        import transcoder as tcmod
        mkv = self.share_dir / "힌트용.mkv"
        mkv.write_bytes(b"tiny-not-video")
        self.state.add_paths([str(mkv)])
        fid = [f["id"] for f in self.state.list_files() if f["name"] == "힌트용.mkv"][0]
        saved = self.state.transcoder
        self.state.transcoder = tcmod.Transcoder(self.recv_dir, search_path=False, extra_dirs=[],
                                                home_dir=self.tmp / "nohome")
        try:
            st, _, body = self.req("POST", f"/api/transcode/{fid}")
            self.assertEqual(st, 409)
            j = json.loads(body)
            self.assertEqual(j["error"], "ffmpeg_missing")
            self.assertIn("ffmpeg 자동 설치", j["message"])
            # original download still works 100%
            st, _, data = self.req("GET", f"/dl/{fid}")
            self.assertEqual(st, 200)
            self.assertEqual(data, b"tiny-not-video")
            st, _, body = self.req("GET", "/api/files")
            jf = json.loads(body)
            self.assertFalse(jf["ffmpeg"]["available"])
            rec = [f for f in jf["files"] if f["id"] == fid][0]
            self.assertFalse(rec["compatible"])
            mp4rec = [f for f in jf["files"] if f["name"] == VIDEO_NAME][0]
            self.assertTrue(mp4rec["compatible"])  # heuristic (no ffprobe)
            # non-video rejected, unknown id 404
            docx_id = [f["id"] for f in self.state.list_files() if f["name"] == "보고서.docx"][0]
            st, _, _ = self.req("POST", f"/api/transcode/{docx_id}")
            self.assertEqual(st, 400)
            st, _, _ = self.req("POST", "/api/transcode/deadbeef")
            self.assertEqual(st, 404)
        finally:
            self.state.transcoder = saved


if __name__ == "__main__":
    unittest.main(verbosity=2)

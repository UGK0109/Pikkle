# -*- coding: utf-8 -*-
"""응전송 v2 core server — PC ↔ phone Wi-Fi file & video transfer.

Pure Python standard library (ThreadingHTTPServer). No third-party deps.
- Virtual share list (files stay where they are; nothing is copied)
- Receive folder (default ~/Downloads/응전송_받은파일) + safe one-level subfolders
- HTTP Range (206) streaming for video seeking
- Streaming upload straight to disk (near-zero RAM) + live transfer progress tracking
- Smart video probe / MP4 transcode job manager (transcoder.py, ffmpeg optional)
- Optional 4-digit PIN (cookie session)
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import socket
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

APP_NAME = "응전송"
VERSION = "2.0.0"
DEFAULT_PORT = 8765
CHUNK_SIZE = 256 * 1024
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
JOB_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
SESSION_COOKIE = "eungsend_session"
SESSION_TTL = 7 * 24 * 3600
CACHE_DIR_NAME = ".eungsend_cache"
FOLDER_MAX_LEN = 60
WINDOWS_RESERVED = {"CON", "PRN", "AUX", "NUL",
                    *[f"COM{i}" for i in range(1, 10)],
                    *[f"LPT{i}" for i in range(1, 10)]}

VIDEO_EXTS = {".mp4", ".m4v", ".mov", ".mkv", ".avi", ".webm", ".wmv", ".flv", ".ts",
              ".mpg", ".mpeg", ".3gp", ".ogv"}
AUDIO_EXTS = {".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus", ".wma", ".aiff"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".heic", ".heif", ".tif", ".tiff"}
DOC_EXTS = {".pdf", ".txt", ".md", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
            ".hwp", ".hwpx", ".csv", ".rtf", ".epub", ".zip", ".rar", ".7z", ".tar", ".gz"}

# Explicit MIME map so inline streaming works even when the Windows registry has no entry.
MIME_MAP = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
    ".mkv": "video/x-matroska", ".webm": "video/webm", ".avi": "video/x-msvideo",
    ".wmv": "video/x-ms-wmv", ".ts": "video/mp2t", ".mpeg": "video/mpeg", ".mpg": "video/mpeg",
    ".3gp": "video/3gpp", ".ogv": "video/ogg", ".flv": "video/x-flv",
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav",
    ".flac": "audio/flac", ".ogg": "audio/ogg", ".opus": "audio/opus", ".wma": "audio/x-ms-wma",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif",
    ".bmp": "image/bmp", ".webp": "image/webp", ".heic": "image/heic", ".heif": "image/heif",
    ".tif": "image/tiff", ".tiff": "image/tiff",
    ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".hwp": "application/x-hwp", ".hwpx": "application/x-hwpx",
    ".zip": "application/zip", ".rar": "application/vnd.rar", ".7z": "application/x-7z-compressed",
    ".epub": "application/epub+zip",
}


def default_receive_dir() -> Path:
    """~/Downloads/응전송_받은파일 (fallback to home if Downloads is not writable)."""
    home = Path.home()
    base = home / "Downloads"
    if not base.is_dir():
        base = home
    return base / "응전송_받은파일"


def category_of(name: str) -> str:
    ext = Path(name).suffix.lower()
    if ext in VIDEO_EXTS:
        return "video"
    if ext in IMAGE_EXTS:
        return "image"
    if ext in DOC_EXTS:
        return "doc"
    return "other"


def mime_of(name: str, inline: bool = True) -> str:
    ext = Path(name).suffix.lower()
    mt = MIME_MAP.get(ext)
    if not mt:
        return "application/octet-stream"
    if inline and ext in {".html", ".htm", ".js", ".css", ".svg", ".xml"}:
        # never render active content inline on our origin
        return "text/plain; charset=utf-8"
    return mt


def human_size(n: int) -> str:
    n = float(n or 0)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024 or unit == "TB":
            return f"{int(n)} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024.0
    return f"{n:.1f} TB"


def content_disposition(kind: str, name: str) -> str:
    """RFC 5987 UTF-8 filename* with an ASCII fallback."""
    kind = "attachment" if kind == "attachment" else "inline"
    ascii_name = name.encode("ascii", "ignore").decode("ascii")
    ascii_name = re.sub(r'[\\/:*?"<>|\r\n]+', "_", ascii_name).strip() or "file"
    # keep extension on the fallback
    ext = Path(name).suffix
    ext_ascii = ext.encode("ascii", "ignore").decode("ascii")
    if not ascii_name.lower().endswith(ext_ascii.lower()) and ext_ascii:
        ascii_name = "file" + ext_ascii
    quoted = urllib.parse.quote(name, safe="")
    return f"{kind}; filename=\"{ascii_name}\"; filename*=UTF-8''{quoted}"


def sanitize_upload_name(raw: str) -> str:
    """Return a safe base filename (no directories, no Windows-illegal chars)."""
    if not raw:
        return ""
    name = raw.replace("\\", "/").split("/")[-1]
    name = "".join(ch for ch in name if ord(ch) >= 32 and ch not in '\x7f<>:"|?*')
    name = name.strip().rstrip(". ")
    if name in ("", ".", ".."):
        return ""
    if len(name) > 180:
        p = Path(name)
        ext = p.suffix[:16]
        name = p.stem[: 180 - len(ext)] + ext
    return name


def sanitize_folder_name(raw) -> str | None:
    """Validate + clean a single-level receive subfolder name.

    Returns "" for the receive root, a cleaned name, or None when the name is
    unsafe/invalid (path separators, '..', drive letters, hidden names, Windows
    reserved device names). Windows-forbidden characters are stripped.
    """
    if raw is None:
        return ""
    if not isinstance(raw, str):
        return None
    s = raw.strip()
    if s == "":
        return ""
    if "\x00" in s or "/" in s or "\\" in s or ".." in s:
        return None
    if re.match(r"^[A-Za-z]:", s):
        return None
    if s.startswith("."):
        return None
    cleaned = "".join(ch for ch in s if ord(ch) >= 32 and ch != "\x7f" and ch not in '<>:"|?*')
    cleaned = re.sub(r"\s+", " ", cleaned).strip().strip(".").strip()
    if not cleaned or cleaned in (".", "..") or cleaned.startswith("."):
        return None
    if len(cleaned) > FOLDER_MAX_LEN:
        cleaned = cleaned[:FOLDER_MAX_LEN].strip().strip(".").strip()
    if not cleaned:
        return None
    stem = cleaned.split(".")[0].upper()
    if cleaned.upper() in WINDOWS_RESERVED or stem in WINDOWS_RESERVED:
        return None
    return cleaned


def received_id(folder: str, name: str) -> str:
    """Stable id for a received file (folder '' = receive root)."""
    rel = f"{folder}/{name}" if folder else name
    return "r" + hashlib.sha1(rel.encode("utf-8", "surrogatepass")).hexdigest()[:11]


def unique_dest(folder: Path, name: str) -> Path:
    """파일 (1).ext style collision-avoiding path in folder."""
    dest = folder / name
    if not dest.exists():
        return dest
    p = Path(name)
    stem, ext = p.stem, p.suffix
    for i in range(1, 10000):
        cand = folder / f"{stem} ({i}){ext}"
        if not cand.exists():
            return cand
    return folder / f"{stem} ({secrets.token_hex(3)}){ext}"


class ShareState:
    """Shared-file registry + receive folder + folders + transfers + PIN session state."""

    def __init__(self, receive_dir=None, log_cb=None, transcoder=None):
        self.lock = threading.RLock()
        self.receive_dir = Path(receive_dir) if receive_dir else default_receive_dir()
        self.receive_dir.mkdir(parents=True, exist_ok=True)
        self.shared: dict[str, dict] = {}      # id -> {"id","path","name","added","group"}
        self.path_ids: dict[str, str] = {}     # resolved path -> id
        self.pin: str | None = None
        self.sessions: dict[str, float] = {}
        self.log_cb = log_cb
        self.stats = {"downloads": 0, "uploads": 0, "streams": 0, "requests": 0}
        self.active_folder: str = ""
        # live transfer tracking -------------------------------------------------
        self.transfers: dict[str, dict] = {}
        self._transfer_seq = 0
        self.finished_keep = 8.0
        # transcoder (optional ffmpeg) -------------------------------------------
        if transcoder is None:
            try:
                import transcoder as _tc
                transcoder = _tc.Transcoder(self.receive_dir, state=self)
            except Exception:
                transcoder = None
        self.transcoder = transcoder

    # -- events -----------------------------------------------------------
    def emit(self, icon: str, text: str, **extra):
        ev = {"time": time.time(), "icon": icon, "text": text}
        ev.update(extra)
        cb = self.log_cb
        if cb:
            try:
                cb(ev)
            except Exception:
                pass

    # -- transfers ----------------------------------------------------------
    def begin_transfer(self, kind: str, name: str, total: int = 0, entry_id=None,
                       client=None, detail=None) -> str:
        with self.lock:
            self._transfer_seq += 1
            tid = f"t{self._transfer_seq}"
            now = time.time()
            rec = {"id": tid, "kind": kind, "name": name, "entryId": entry_id,
                   "client": client, "detail": detail, "done": 0, "total": int(total or 0),
                   "status": "active", "started": now, "updated": now, "finished": None,
                   "speed": 0.0, "eta": None, "error": None, "_samples": [(now, 0)]}
            self.transfers[tid] = rec
            self._prune_transfers(now)
            return tid

    def update_transfer(self, tid: str, done=None, total=None, name=None, detail=None):
        with self.lock:
            rec = self.transfers.get(tid)
            if not rec or rec["status"] != "active":
                return
            now = time.time()
            if total is not None:
                rec["total"] = int(total or 0)
            if name is not None:
                rec["name"] = name
            if detail is not None:
                rec["detail"] = detail
            if done is not None:
                rec["done"] = max(0, int(done))
            samples = rec["_samples"]
            samples.append((now, rec["done"]))
            while len(samples) > 2 and now - samples[0][0] > 2.0:
                samples.pop(0)
            if len(samples) >= 2 and samples[-1][0] - samples[0][0] >= 0.05:
                dt = samples[-1][0] - samples[0][0]
                dv = samples[-1][1] - samples[0][1]
                inst = max(0.0, dv / dt)
                rec["speed"] = inst if rec["speed"] <= 0 else rec["speed"] * 0.55 + inst * 0.45
            rec["updated"] = now
            total = rec["total"]
            if total > 0 and rec["done"] >= total:
                rec["eta"] = 0.0
            elif rec["speed"] > 0 and total > 0:
                rec["eta"] = max(0.0, (total - rec["done"]) / rec["speed"])
            else:
                rec["eta"] = None

    def end_transfer(self, tid: str, status: str = "done", error=None, name=None):
        with self.lock:
            rec = self.transfers.get(tid)
            if not rec:
                return
            now = time.time()
            rec["status"] = status
            rec["finished"] = now
            rec["updated"] = now
            if error:
                rec["error"] = str(error)
            if name:
                rec["name"] = name
            if status == "done" and rec["total"] > 0:
                rec["done"] = rec["total"]
            rec["eta"] = 0.0 if status == "done" else None
            self._prune_transfers(now)

    def _prune_transfers(self, now=None):
        now = now or time.time()
        dead = [k for k, r in self.transfers.items()
                if r["status"] != "active" and r["finished"]
                and now - r["finished"] > self.finished_keep]
        for k in dead:
            self.transfers.pop(k, None)

    def list_transfers(self, entry_id=None, kind=None, active_only=False) -> list[dict]:
        with self.lock:
            now = time.time()
            self._prune_transfers(now)
            out = []
            for r in sorted(self.transfers.values(), key=lambda x: x["updated"], reverse=True):
                if entry_id and r.get("entryId") != entry_id:
                    continue
                if kind and r["kind"] != kind:
                    continue
                if active_only and r["status"] != "active":
                    continue
                total, done = r["total"], r["done"]
                if total > 0:
                    pct = min(100.0, done / total * 100.0)
                else:
                    pct = 100.0 if r["status"] == "done" else 0.0
                elapsed = max(0.0, (r["finished"] or now) - r["started"])
                out.append({"id": r["id"], "kind": r["kind"], "name": r["name"],
                            "entryId": r.get("entryId"), "client": r.get("client"),
                            "detail": r.get("detail"), "done": done, "total": total,
                            "pct": round(pct, 1), "speed": round(r["speed"], 1),
                            "eta": (round(r["eta"], 1) if r["eta"] is not None else None),
                            "elapsed": round(elapsed, 1), "status": r["status"],
                            "error": r.get("error")})
            return out

    # -- shared list ------------------------------------------------------
    def add_paths(self, paths, group: str | None = None) -> dict:
        added, skipped = 0, 0
        with self.lock:
            for p in paths:
                try:
                    path = Path(p).resolve()
                except Exception:
                    skipped += 1
                    continue
                if not path.is_file():
                    skipped += 1
                    continue
                key = str(path)
                if key in self.path_ids:
                    skipped += 1
                    continue
                # files inside the receive folder are already listed as received
                if self._is_inside_receive(path):
                    skipped += 1
                    continue
                fid = secrets.token_hex(6)
                while fid in self.shared:
                    fid = secrets.token_hex(6)
                self.shared[fid] = {"id": fid, "path": path, "name": path.name,
                                    "added": time.time(), "group": (group or "")}
                self.path_ids[key] = fid
                added += 1
        return {"added": added, "skipped": skipped}

    def add_folder(self, folder) -> dict:
        folder = Path(folder)
        files = sorted([str(p) for p in folder.iterdir() if p.is_file()], key=lambda s: s.lower()) \
            if folder.is_dir() else []
        group = folder.name if folder.is_dir() else ""
        res = self.add_paths(files, group=group)
        res["found"] = len(files)
        res["group"] = group
        return res

    def remove_shared(self, entry_id: str) -> bool:
        """Remove from the share list only — never touches the original file."""
        with self.lock:
            ent = self.shared.pop(entry_id, None)
            if not ent:
                return False
            self.path_ids.pop(str(ent["path"]), None)
            return True

    def clear_shared(self) -> int:
        with self.lock:
            n = len(self.shared)
            self.shared.clear()
            self.path_ids.clear()
            return n

    def set_receive_dir(self, folder) -> Path:
        p = Path(folder)
        p.mkdir(parents=True, exist_ok=True)
        with self.lock:
            self.receive_dir = p
            self.active_folder = ""
            tc = self.transcoder
        if tc is not None:
            try:
                tc.set_receive_dir(p)
            except Exception:
                pass
        return p

    # -- receive folder + subfolders ----------------------------------------
    def _receive_root(self) -> Path:
        return self.receive_dir.resolve()

    def _is_inside_receive(self, path) -> bool:
        try:
            rp = Path(path).resolve()
            root = self._receive_root()
        except Exception:
            return False
        if rp == root or root not in rp.parents:
            return False
        try:
            parts = rp.relative_to(root).parts
        except Exception:
            return False
        return 1 <= len(parts) <= 2  # root file or one subfolder deep

    def _safe_subdir(self, name: str):
        """Return receive_dir/name when name is valid and stays inside root (no symlink escape)."""
        nm = sanitize_folder_name(name)
        if nm is None:
            return None
        if nm == "":
            return self.receive_dir
        p = self.receive_dir / nm
        try:
            if p.is_symlink():
                return None
            rp = p.resolve()
        except Exception:
            return None
        if rp.parent != self._receive_root():
            return None
        if p.exists() and not p.is_dir():
            return None
        return p

    def list_folders(self) -> dict:
        root = self.receive_dir
        out = []
        try:
            root_files = sum(1 for p in root.iterdir()
                             if p.is_file() and not p.name.startswith(".") and not p.is_symlink())
        except Exception:
            root_files = 0
        out.append({"name": "", "label": f"기본 ({root.name})", "count": root_files})
        try:
            root_res = self._receive_root()
            children = sorted(root.iterdir(), key=lambda p: p.name.lower())
        except Exception:
            root_res = root
            children = []
        for p in children:
            if p.name.startswith("."):
                continue
            try:
                if p.is_symlink() or not p.is_dir():
                    continue
                if p.resolve().parent != root_res:
                    continue
                cnt = sum(1 for c in p.iterdir()
                          if c.is_file() and not c.name.startswith(".") and not c.is_symlink())
            except Exception:
                continue
            out.append({"name": p.name, "label": p.name, "count": cnt})
        with self.lock:
            active = self.active_folder
        if active and active not in [f["name"] for f in out]:
            active = ""
        return {"root": str(root), "rootName": root.name, "active": active, "folders": out}

    def create_folder(self, raw_name) -> dict:
        nm = sanitize_folder_name(raw_name)
        if not nm:
            raise ValueError("폴더 이름이 올바르지 않아요.")
        p = self._safe_subdir(nm)
        if p is None:
            raise ValueError("폴더 이름이 올바르지 않아요.")
        existed = p.is_dir()
        try:
            p.mkdir(parents=False, exist_ok=True)
        except Exception as e:  # noqa: BLE001
            raise OSError(f"폴더를 만들지 못했어요: {e}")
        if not existed:
            self.emit("📁", f"새 하위 폴더: {nm}")
        return {"name": nm, "created": not existed}

    def set_active_folder(self, raw_name) -> str:
        nm = sanitize_folder_name(raw_name)
        if nm is None:
            raise ValueError("폴더 이름이 올바르지 않아요.")
        if nm:
            p = self._safe_subdir(nm)
            if p is None or not p.is_dir():
                raise ValueError("그런 하위 폴더가 없어요.")
        with self.lock:
            self.active_folder = nm
        return nm

    # -- received entries ---------------------------------------------------
    def _append_received(self, out: list, p: Path, folder: str):
        rel = f"{folder}/{p.name}" if folder else p.name
        try:
            st = p.stat()
        except Exception:
            return
        out.append({"id": received_id(folder, p.name), "path": p, "name": p.name,
                    "folder": folder, "rel": rel, "added": st.st_mtime,
                    "size": st.st_size, "source": "received"})

    def _received_entries(self) -> list[dict]:
        out = []
        root = self.receive_dir
        try:
            for p in root.iterdir():
                if not p.is_file() or p.name.startswith(".") or p.is_symlink():
                    continue
                self._append_received(out, p, "")
        except Exception:
            pass
        try:
            root_res = self._receive_root()
            dirs = sorted([d for d in root.iterdir()
                           if d.is_dir() and not d.name.startswith(".") and not d.is_symlink()],
                          key=lambda d: d.name.lower())
        except Exception:
            root_res = root
            dirs = []
        for d in dirs:
            try:
                if d.resolve().parent != root_res:
                    continue
                for p in sorted(d.iterdir(), key=lambda x: x.name.lower()):
                    if not p.is_file() or p.name.startswith(".") or p.is_symlink():
                        continue
                    self._append_received(out, p, d.name)
            except Exception:
                continue
        out.sort(key=lambda e: (e["folder"].lower(), e["name"].lower()))
        return out

    def _received_by_id(self, entry_id: str):
        if not entry_id.startswith("r"):
            return None
        for e in self._received_entries():
            if e["id"] == entry_id:
                return e
        return None

    def delete_received(self, entry_id: str) -> bool:
        """Delete an uploaded file from the receive folder (explicit confirm required)."""
        with self.lock:
            ent = self._received_by_id(entry_id)
            if not ent:
                return False
            try:
                p = ent["path"]
                if p.is_symlink() or not self._is_inside_receive(p):
                    return False
                p.unlink()
            except Exception:
                return False
            self.emit("🗑", f"받은 파일 삭제: {ent['name']}")
            return True

    # -- lookup -----------------------------------------------------------
    def resolve(self, entry_id: str):
        """Return {"id","path","name","size","source","folder"} for a valid id, else None."""
        if not entry_id or not ID_RE.match(entry_id):
            return None
        with self.lock:
            ent = self.shared.get(entry_id)
            if ent:
                p = Path(ent["path"])
                try:
                    st = p.stat()
                except Exception:
                    return None
                if not p.is_file():
                    return None
                return {"id": entry_id, "path": p, "name": ent["name"], "size": st.st_size,
                        "source": "shared", "folder": ent.get("group", "")}
            ent = self._received_by_id(entry_id)
            if ent:
                try:
                    st = ent["path"].stat()
                except Exception:
                    return None
                return {"id": entry_id, "path": ent["path"], "name": ent["name"],
                        "size": st.st_size, "source": "received", "folder": ent.get("folder", "")}
        return None

    def _video_fields(self, entry_id: str, path: Path, name: str, cat: str) -> dict:
        tc = self.transcoder
        if cat != "video" or tc is None:
            return {"compatible": None, "cachedMp4": False, "reason": ""}
        try:
            return tc.file_info(path, name, entry_id)
        except Exception:
            return {"compatible": None, "cachedMp4": False, "reason": ""}

    def list_files(self) -> list[dict]:
        out = []
        with self.lock:
            for ent in self.shared.values():
                p = Path(ent["path"])
                try:
                    if not p.is_file():
                        continue
                    st = p.stat()
                except Exception:
                    continue
                name = ent["name"]
                cat = category_of(name)
                rec = {
                    "id": ent["id"], "name": name, "size": st.st_size,
                    "ext": p.suffix.lower().lstrip("."), "category": cat,
                    "source": "shared", "added": ent["added"], "folder": ent.get("group", ""),
                    "mime": mime_of(name), "playable": cat == "video" or p.suffix.lower() in AUDIO_EXTS,
                    "previewable": cat in ("video", "image", "doc") or p.suffix.lower() in AUDIO_EXTS,
                }
                rec.update(self._video_fields(ent["id"], p, name, cat))
                out.append(rec)
            out.sort(key=lambda e: (-e["added"], e["name"].lower()))
            for ent in self._received_entries():
                name = ent["name"]
                cat = category_of(name)
                ext = ent["path"].suffix.lower()
                rec = {
                    "id": ent["id"], "name": name, "size": ent["size"],
                    "ext": ext.lstrip("."), "category": cat,
                    "source": "received", "added": ent["added"], "folder": ent.get("folder", ""),
                    "mime": mime_of(name), "playable": cat == "video" or ext in AUDIO_EXTS,
                    "previewable": cat in ("video", "image", "doc") or ext in AUDIO_EXTS,
                }
                rec.update(self._video_fields(ent["id"], ent["path"], name, cat))
                out.append(rec)
        return out

    # -- PIN / auth -------------------------------------------------------
    def set_pin(self, pin: str | None):
        with self.lock:
            if pin:
                pin = re.sub(r"\D", "", str(pin))[:4]
                if len(pin) != 4:
                    raise ValueError("PIN must be 4 digits")
                self.pin = pin
                self.sessions.clear()
            else:
                self.pin = None
                self.sessions.clear()

    def pin_required(self) -> bool:
        return bool(self.pin)

    def new_session(self) -> str:
        tok = secrets.token_urlsafe(24)
        with self.lock:
            now = time.time()
            for k in [k for k, t in self.sessions.items() if now - t > SESSION_TTL]:
                self.sessions.pop(k, None)
            self.sessions[tok] = now
        return tok

    def check_pin(self, pin: str | None) -> bool:
        if not self.pin:
            return True
        if not pin:
            return False
        return secrets.compare_digest(str(pin), self.pin)

    def check_session(self, token: str | None) -> bool:
        if not self.pin:
            return True
        if not token:
            return False
        with self.lock:
            t = self.sessions.get(token)
            if not t:
                return False
            if time.time() - t > SESSION_TTL:
                self.sessions.pop(token, None)
                return False
            return True

    def drop_session(self, token: str | None):
        if token:
            with self.lock:
                self.sessions.pop(token, None)


class EungHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows SO_REUSEADDR would let a second server bind a busy port, breaking
    # auto-fallback — use exclusive binding there. POSIX keeps reuse for TIME_WAIT.
    allow_reuse_address = (os.name != "nt")
    request_queue_size = 64

    def __init__(self, addr, state: ShareState, ui_loader):
        self.state = state
        self.ui_loader = ui_loader
        super().__init__(addr, EungHandler)


class EungServer:
    """Lifecycle wrapper around EungHTTPServer with port auto-fallback."""

    def __init__(self, state: ShareState, ui_loader=None, host: str = "0.0.0.0",
                 port: int = DEFAULT_PORT, port_tries: int = 20):
        self.state = state
        self.ui_loader = ui_loader or (lambda: "<h1>응전송</h1>")
        self.host = host
        self.requested_port = port
        self.port_tries = port_tries
        self.httpd: EungHTTPServer | None = None
        self.thread: threading.Thread | None = None
        self.bound_port: int | None = None
        self.bound_host: str | None = None

    @property
    def running(self) -> bool:
        return self.httpd is not None

    def start(self, host: str | None = None, port: int | None = None) -> int:
        if self.httpd is not None:
            return self.bound_port
        host = host or self.host
        port = self.requested_port if port is None else port
        last_err = None
        for p in range(port, port + self.port_tries):
            try:
                httpd = EungHTTPServer((host, p), self.state, self.ui_loader)
            except OSError as e:
                last_err = e
                continue
            self.httpd = httpd
            self.bound_port = httpd.server_address[1]
            self.bound_host = host
            self.thread = threading.Thread(target=httpd.serve_forever,
                                           kwargs={"poll_interval": 0.2}, daemon=True,
                                           name="eungsend-http")
            self.thread.start()
            return self.bound_port
        raise OSError(f"no free port in {port}..{port + self.port_tries - 1}: {last_err}")

    def stop(self):
        httpd, self.httpd = self.httpd, None
        if httpd is not None:
            try:
                httpd.shutdown()
            except Exception:
                pass
            try:
                httpd.server_close()
            except Exception:
                pass
        th, self.thread = self.thread, None
        if th is not None and th.is_alive():
            th.join(timeout=3)
        self.bound_port = None

    def url(self, host_ip: str | None = None) -> str:
        ip = host_ip or self.bound_host or self.host
        if ip in ("0.0.0.0", "", None):
            ip = "127.0.0.1"
        return f"http://{ip}:{self.bound_port}/"


class EungHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = f"EungSend/{VERSION}"
    sys_version = ""

    # -- helpers ----------------------------------------------------------
    @property
    def state(self) -> ShareState:
        return self.server.state  # type: ignore[attr-defined]

    def log_message(self, fmt, *args):  # keep stdout/stderr quiet (windowed exe has none)
        pass

    def _client_label(self) -> str:
        return self.client_address[0] if self.client_address else "?"

    def _cookie_token(self) -> str | None:
        raw = self.headers.get("Cookie", "")
        for part in raw.split(";"):
            k, _, v = part.strip().partition("=")
            if k == SESSION_COOKIE:
                return v.strip() or None
        return None

    def _query(self) -> dict:
        q = urllib.parse.urlsplit(self.path).query
        return {k: v[-1] for k, v in urllib.parse.parse_qs(q, keep_blank_values=True).items()}

    def _authed(self) -> tuple[bool, bool]:
        """Returns (authorized, needs_set_cookie). Accepts session cookie or ?pin=XXXX."""
        st = self.state
        if not st.pin_required():
            return True, False
        if st.check_session(self._cookie_token()):
            return True, False
        q = self._query()
        if "pin" in q and st.check_pin(q.get("pin")):
            return True, True
        return False, False

    def _send(self, code: int, body: bytes = b"", ctype: str = "application/json; charset=utf-8",
              extra: dict | None = None, head_only: bool = False):
        extra = dict(extra or {})
        # If a request body was left unread, do not reuse this connection.
        if self._has_unread_body() and not getattr(self, "_body_consumed", True):
            self.close_connection = True
            extra["Connection"] = "close"
        self.send_response(code)
        if ctype:
            self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in extra.items():
            self.send_header(k, v)
        self.end_headers()
        if body and not head_only:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.close_connection = True

    def _json(self, code: int, obj, extra: dict | None = None, head_only: bool = False):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                   "application/json; charset=utf-8", extra, head_only)

    def _error(self, code: int, message: str, extra: dict | None = None, head_only: bool = False):
        self._json(code, {"ok": False, "error": message}, extra, head_only)

    def _session_cookie_header(self, token: str) -> str:
        return f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_TTL}"

    # -- HTTP methods -----------------------------------------------------
    def do_OPTIONS(self):
        self._send(204, b"", ctype=None, extra={"Allow": "GET, HEAD, POST, PUT, DELETE, OPTIONS"})

    def do_HEAD(self):
        self._dispatch(head_only=True)

    def do_GET(self):
        self._dispatch(head_only=False)

    def do_POST(self):
        self._dispatch(head_only=False)

    def do_PUT(self):
        self._dispatch(head_only=False)

    def do_DELETE(self):
        self._dispatch(head_only=False)

    def handle_one_request(self):
        self._body_consumed = False
        super().handle_one_request()

    def _has_unread_body(self) -> bool:
        if self.command not in ("POST", "PUT", "PATCH"):
            return False
        try:
            cl = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            cl = 0
        return cl > 0 or "chunked" in (self.headers.get("Transfer-Encoding") or "").lower()

    def _dispatch(self, head_only: bool = False):
        st = self.state
        st.stats["requests"] += 1
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        # strict traversal rejection before any routing
        if ".." in path or "\\" in path or "\x00" in path:
            return self._error(403, "forbidden path", head_only=head_only)
        method = self.command

        # ---- public (no auth) endpoints ----
        if path == "/" or path == "/index.html":
            if method not in ("GET", "HEAD"):
                return self._error(405, "method not allowed")
            try:
                html = self.server.ui_loader()  # type: ignore[attr-defined]
            except Exception as e:
                return self._send(500, f"UI load error: {e}".encode("utf-8"), "text/plain; charset=utf-8", head_only=head_only)
            return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8",
                              extra={"Referrer-Policy": "no-referrer"}, head_only=head_only)
        if path == "/favicon.ico":
            return self._send(204, b"", ctype=None, head_only=head_only)
        if path == "/api/status" and method in ("GET", "HEAD"):
            authed = st.check_session(self._cookie_token()) or (not st.pin_required())
            return self._json(200, {"ok": True, "app": APP_NAME, "version": VERSION,
                                    "pinRequired": st.pin_required(), "authed": bool(authed)},
                              head_only=head_only)
        if path == "/api/auth" and method == "POST":
            return self._handle_auth()
        if path == "/api/logout" and method == "POST":
            st.drop_session(self._cookie_token())
            return self._json(200, {"ok": True}, extra={"Set-Cookie": f"{SESSION_COOKIE}=; Path=/; Max-Age=0"})

        # ---- everything else requires PIN (if enabled) ----
        authed, need_cookie = self._authed()
        extra = {}
        if authed and need_cookie:
            extra["Set-Cookie"] = self._session_cookie_header(st.new_session())
        if not authed:
            if (path.startswith("/api/") or path.startswith("/dl/") or path.startswith("/stream/")
                    or path.startswith("/converted/")):
                return self._json(401, {"ok": False, "error": "pin_required", "pinRequired": True}, head_only=head_only)
            return self._error(401, "pin_required", head_only=head_only)

        if path == "/api/files" and method in ("GET", "HEAD"):
            files = st.list_files()
            tc = st.transcoder
            ff = tc.info() if tc is not None else {"available": False, "version": "", "source": ""}
            return self._json(200, {"ok": True, "files": files,
                                    "totalSize": sum(f["size"] for f in files),
                                    "ffmpeg": ff, "activeFolder": st.active_folder},
                              extra=extra, head_only=head_only)

        if path == "/api/transfers" and method in ("GET", "HEAD"):
            q = self._query()
            items = st.list_transfers(entry_id=q.get("entry_id") or q.get("entryId") or None,
                                      kind=q.get("kind") or None,
                                      active_only=q.get("active") in ("1", "true", "yes"))
            return self._json(200, {"ok": True, "transfers": items}, extra=extra, head_only=head_only)

        if path == "/api/folders" and method in ("GET", "HEAD"):
            out = {"ok": True}
            out.update(st.list_folders())
            return self._json(200, out, extra=extra, head_only=head_only)
        if path == "/api/folders" and method == "POST":
            return self._handle_create_folder(extra)
        if path == "/api/folders/active" and method == "POST":
            return self._handle_active_folder(extra)

        m = re.fullmatch(r"/api/transcode/([A-Za-z0-9_-]{1,32})", path)
        if m and method == "POST":
            return self._handle_transcode_start(m.group(1), extra)

        if path == "/api/jobs" and method in ("GET", "HEAD"):
            tc = st.transcoder
            jobs = tc.list_jobs() if tc is not None else []
            return self._json(200, {"ok": True, "jobs": jobs}, extra=extra, head_only=head_only)

        m = re.fullmatch(r"/api/jobs/([A-Za-z0-9_-]{1,40})", path)
        if m:
            tc = st.transcoder
            if tc is None:
                return self._error(404, "작업을 찾을 수 없어요.", extra=extra, head_only=head_only)
            jid = m.group(1)
            if method in ("GET", "HEAD"):
                job = tc.get_job(jid)
                if not job:
                    return self._error(404, "작업을 찾을 수 없어요.", extra=extra, head_only=head_only)
                return self._json(200, {"ok": True, "job": job}, extra=extra, head_only=head_only)
            if method == "DELETE":
                job = tc.cancel_job(jid)
                if not job:
                    return self._error(404, "작업을 찾을 수 없어요.", extra=extra)
                return self._json(200, {"ok": True, "job": job}, extra=extra)

        m = re.fullmatch(r"/converted/([A-Za-z0-9_-]{1,32})", path)
        if m and method in ("GET", "HEAD"):
            return self._serve_converted(m.group(1), head_only, extra)

        m = re.fullmatch(r"/dl/([A-Za-z0-9_-]{1,32})", path)
        if m and method in ("GET", "HEAD"):
            return self._serve_file(m.group(1), "attachment", head_only, extra)

        m = re.fullmatch(r"/stream/([A-Za-z0-9_-]{1,32})", path)
        if m and method in ("GET", "HEAD"):
            return self._serve_file(m.group(1), "inline", head_only, extra)

        m = re.fullmatch(r"/api/file/([A-Za-z0-9_-]{1,32})", path)
        if m and method == "DELETE":
            return self._handle_delete(m.group(1), extra)

        if path == "/api/upload" and method in ("POST", "PUT"):
            return self._handle_upload(extra)

        return self._error(404, "not found", extra=extra, head_only=head_only)

    # -- auth -------------------------------------------------------------
    def _read_body(self, limit: int = 64 * 1024) -> bytes:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0:
            self._body_consumed = True
            return b""
        if n > limit:
            return b""  # too large for a small JSON call; caller answers and connection closes
        data = self.rfile.read(n)
        self._body_consumed = True
        return data

    def _read_json(self) -> dict:
        body = self._read_body()
        try:
            data = json.loads(body.decode("utf-8") or "{}")
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _handle_auth(self):
        data = self._read_json()
        pin = re.sub(r"\D", "", str(data.get("pin", "")))[:4]
        st = self.state
        if st.pin_required() and not st.check_pin(pin):
            time.sleep(0.35)  # slow down brute force
            return self._json(401, {"ok": False, "error": "핀 번호가 맞지 않아요."})
        token = st.new_session()
        return self._json(200, {"ok": True, "authed": True},
                          extra={"Set-Cookie": self._session_cookie_header(token)})

    # -- folders ------------------------------------------------------------
    def _handle_create_folder(self, extra: dict | None = None):
        st = self.state
        data = self._read_json()
        try:
            res = st.create_folder(data.get("name", ""))
        except ValueError as e:
            return self._json(400, {"ok": False, "error": str(e), "message": str(e)}, extra=extra)
        except Exception as e:  # noqa: BLE001
            return self._error(500, str(e), extra=extra)
        out = {"ok": True, "name": res["name"], "created": res["created"]}
        out.update(st.list_folders())
        return self._json(200, out, extra=extra)

    def _handle_active_folder(self, extra: dict | None = None):
        st = self.state
        data = self._read_json()
        try:
            active = st.set_active_folder(data.get("name", ""))
        except ValueError as e:
            return self._json(400, {"ok": False, "error": str(e), "message": str(e)}, extra=extra)
        out = {"ok": True}
        out.update(st.list_folders())
        out["active"] = active
        return self._json(200, out, extra=extra)

    # -- transcode ------------------------------------------------------------
    def _handle_transcode_start(self, entry_id: str, extra: dict | None = None):
        st = self.state
        ent = st.resolve(entry_id)
        if not ent:
            return self._error(404, "파일을 찾을 수 없어요.", extra=extra)
        if category_of(ent["name"]) != "video":
            return self._json(400, {"ok": False, "error": "not_video",
                                    "message": "동영상 파일만 MP4로 변환할 수 있어요."}, extra=extra)
        data = self._read_json()
        force = bool(data.get("force"))
        tc = st.transcoder
        if tc is None:
            return self._json(409, {"ok": False, "error": "ffmpeg_missing",
                                    "message": "PC에서 'ffmpeg 자동 설치'를 누르면 MKV·AVI도 MP4로 변환할 수 있어요."},
                              extra=extra)
        probe = tc.probe(ent["path"])
        if probe.get("compatible") and not force:
            return self._json(200, {"ok": True, "compatible": True, "cached": False, "job": None,
                                    "message": "이미 바로 재생 가능한 MP4(H.264)예요."}, extra=extra)
        if not tc.available():
            return self._json(409, {"ok": False, "error": "ffmpeg_missing",
                                    "message": "PC에서 'ffmpeg 자동 설치'를 누르면 MKV·AVI도 MP4로 변환할 수 있어요."},
                              extra=extra)
        try:
            job = tc.start_job(entry_id, ent["path"], ent["name"], force=force)
        except RuntimeError as e:
            if str(e) == "ffmpeg_missing":
                return self._json(409, {"ok": False, "error": "ffmpeg_missing",
                                        "message": "PC에서 'ffmpeg 자동 설치'를 누르면 MKV·AVI도 MP4로 변환할 수 있어요."},
                                  extra=extra)
            return self._json(500, {"ok": False, "error": str(e), "message": str(e)}, extra=extra)
        except Exception as e:  # noqa: BLE001
            return self._json(500, {"ok": False, "error": str(e),
                                    "message": f"변환을 시작하지 못했어요: {e}"}, extra=extra)
        return self._json(202, {"ok": True, "compatible": False, "cached": bool(job.get("cached")),
                                "job": job}, extra=extra)

    # -- file serving with Range -----------------------------------------
    def _parse_range(self, header: str | None, size: int):
        """Return (start, end, status) — status 200 (no range), 206, or 416."""
        if not header:
            return 0, size - 1, 200
        header = header.strip()
        if not header.lower().startswith("bytes="):
            return 0, size - 1, 200
        spec = header[6:].strip()
        if "," in spec:  # only single ranges supported; serve full instead
            return 0, size - 1, 200
        if "-" not in spec:
            return 0, 0, 416
        a, _, b = spec.partition("-")
        a, b = a.strip(), b.strip()
        try:
            if a == "":
                if b == "":
                    return 0, 0, 416
                suffix = int(b)
                if suffix <= 0:
                    return 0, 0, 416
                start = max(0, size - suffix)
                end = size - 1
            else:
                start = int(a)
                end = int(b) if b else size - 1
                if start > end:
                    return 0, 0, 416
        except ValueError:
            return 0, 0, 416
        if start >= size or size == 0:
            return 0, 0, 416
        end = min(end, size - 1)
        return start, end, 206

    def _serve_file(self, entry_id: str, kind: str, head_only: bool, extra: dict | None = None):
        st = self.state
        ent = st.resolve(entry_id)
        if not ent:
            return self._error(404, "파일을 찾을 수 없어요.", extra=extra, head_only=head_only)
        self._stream_path(ent["path"], ent["name"], kind, head_only, extra,
                          entry_id=entry_id, source=ent["source"], convert=False)

    def _serve_converted(self, entry_id: str, head_only: bool, extra: dict | None = None):
        st = self.state
        ent = st.resolve(entry_id)
        if not ent:
            return self._error(404, "파일을 찾을 수 없어요.", extra=extra, head_only=head_only)
        tc = st.transcoder
        path = tc.cached_path(entry_id) if tc is not None else None
        if not path:
            return self._error(404, "변환된 MP4가 아직 없어요.", extra=extra, head_only=head_only)
        inline = self._query().get("inline") in ("1", "true")
        dname = Path(ent["name"]).stem + ".mp4"
        self._stream_path(path, dname, "inline" if inline else "attachment", head_only, extra,
                          entry_id=entry_id, source="converted", convert=True)

    def _stream_path(self, path: Path, dname: str, kind: str, head_only: bool,
                     extra: dict | None = None, entry_id=None, source="shared",
                     convert: bool = False):
        st = self.state
        try:
            f = open(path, "rb")
        except Exception:
            return self._error(404, "파일을 열 수 없어요.", extra=extra, head_only=head_only)
        with f:
            size = os.fstat(f.fileno()).st_size
            start, end, status = self._parse_range(self.headers.get("Range"), size)
            if status == 416:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.send_header("Accept-Ranges", "bytes")
                self.end_headers()
                return
            length = end - start + 1
            ctype = mime_of(dname, inline=(kind == "inline"))
            self.send_response(200 if status == 200 else 206)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(length))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Disposition", content_disposition(kind, dname))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            if status == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()

            tid = None
            initial = (status == 200 or start == 0)
            # log only the initial request (not every range-seek follow-up)
            if initial:
                if kind == "attachment":
                    st.stats["downloads"] += 1
                    label = "변환 MP4 다운로드" if convert else "다운로드"
                    st.emit("⬇", f"{label}: {dname} ({human_size(size)})", name=dname, size=size,
                            source=source, client=self._client_label())
                    if not head_only:
                        tid = st.begin_transfer("download", dname, size, entry_id=entry_id,
                                                client=self._client_label(),
                                                detail=("MP4 변환본" if convert else None))
                else:
                    st.stats["streams"] += 1
                    st.emit("▶", f"재생 스트리밍: {dname}", name=dname, size=size,
                            source=source, client=self._client_label())

            if head_only:
                return
            remaining = length
            try:
                f.seek(start)
                sent = 0
                while remaining > 0:
                    chunk = f.read(min(CHUNK_SIZE, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
                    sent += len(chunk)
                    if tid:
                        st.update_transfer(tid, start + sent)
                try:
                    self.wfile.flush()
                except Exception:
                    pass
                if tid:
                    st.end_transfer(tid, "done")
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, OSError):
                if tid:
                    st.end_transfer(tid, "canceled" if remaining > 0 else "done")
                return  # client seeked/closed mid-stream; perfectly normal for video players

    # -- delete -----------------------------------------------------------
    def _handle_delete(self, entry_id: str, extra: dict | None = None):
        st = self.state
        with st.lock:
            is_shared = entry_id in st.shared
            shared_name = st.shared[entry_id]["name"] if is_shared else ""
        if is_shared:
            ok = st.remove_shared(entry_id)
            if not ok:
                return self._error(404, "목록에 없어요.", extra=extra)
            st.emit("✖", f"공유 목록에서 뺌 (원본 유지): {shared_name}")
            return self._json(200, {"ok": True, "removed": "share"}, extra=extra)
        ent = st.resolve(entry_id)
        if ent and ent["source"] == "received":
            q = self._query()
            confirm = q.get("delete") in ("1", "true", "yes")
            if not confirm:
                return self._json(400, {"ok": False, "error": "confirm_required",
                                        "message": "받은 파일을 삭제하려면 확인이 필요해요."}, extra=extra)
            if st.delete_received(entry_id):
                return self._json(200, {"ok": True, "removed": "file"}, extra=extra)
            return self._error(500, "삭제하지 못했어요.", extra=extra)
        return self._error(404, "파일을 찾을 수 없어요.", extra=extra)

    # -- upload (streaming straight to disk) -----------------------------
    def _header_filename(self) -> str:
        raw = self.headers.get("X-Filename") or self.headers.get("X-File-Name") or ""
        if raw:
            try:
                return urllib.parse.unquote(raw)
            except Exception:
                return raw
        b64 = self.headers.get("X-Filename-B64")
        if b64:
            try:
                import base64
                return base64.b64decode(b64).decode("utf-8", "replace")
            except Exception:
                return ""
        return ""

    def _upload_target_folder(self):
        """Resolve the X-Folder header (or the active subfolder). Returns (folder_name, Path) or None."""
        st = self.state
        raw_folder = self.headers.get("X-Folder")
        if raw_folder is not None:
            try:
                folder_raw = urllib.parse.unquote(raw_folder)
            except Exception:
                folder_raw = raw_folder
            fname = sanitize_folder_name(folder_raw)
            if fname is None:
                return None
        else:
            with st.lock:
                fname = st.active_folder or ""
        if fname:
            dest_dir = st._safe_subdir(fname)
            if dest_dir is None:
                return None
            return fname, dest_dir
        return "", st.receive_dir

    def _handle_upload(self, extra: dict | None = None):
        st = self.state
        name = sanitize_upload_name(self._header_filename())
        if not name:
            return self._error(400, "X-Filename 헤더에 파일 이름이 필요해요.", extra=extra)
        target = self._upload_target_folder()
        if target is None:
            return self._error(400, "폴더 이름이 올바르지 않아요.", extra=extra)
        fname, dest_dir = target
        te = (self.headers.get("Transfer-Encoding") or "").lower()
        chunked = "chunked" in te
        try:
            total = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            total = 0
        if not chunked and total <= 0:
            return self._error(411, "Content-Length 가 필요해요.", extra=extra)

        try:
            dest_dir.mkdir(parents=True, exist_ok=True)
        except Exception as e:  # noqa: BLE001
            return self._error(500, f"폴더를 만들지 못했어요: {e}", extra=extra)
        tmp = dest_dir / f".eungsend-{secrets.token_hex(8)}.part"
        total_guess = total if not chunked else 0
        if not total_guess:
            try:
                total_guess = int(self.headers.get("X-Expected-Size") or 0)
            except ValueError:
                total_guess = 0
        detail = "기기 → PC" + (f" · 📁 {fname}" if fname else "")
        tid = st.begin_transfer("upload", name, total_guess, client=self._client_label(), detail=detail)
        received = 0
        ok = False
        dest: Path | None = None
        try:
            with open(tmp, "wb") as out:
                if chunked:
                    while True:
                        line = self.rfile.readline(1024).strip()
                        if not line:
                            break
                        part_len = int(line.split(b";")[0], 16)
                        if part_len == 0:
                            # consume trailing CRLF / trailers
                            while True:
                                t = self.rfile.readline(1024)
                                if t in (b"\r\n", b"\n", b""):
                                    break
                            break
                        remaining = part_len
                        while remaining > 0:
                            buf = self.rfile.read(min(CHUNK_SIZE, remaining))
                            if not buf:
                                raise ConnectionError("client closed during chunked upload")
                            out.write(buf)
                            remaining -= len(buf)
                            received += len(buf)
                            st.update_transfer(tid, received)
                        self.rfile.read(2)  # trailing CRLF
                else:
                    remaining = total
                    while remaining > 0:
                        buf = self.rfile.read(min(CHUNK_SIZE, remaining))
                        if not buf:
                            raise ConnectionError("client closed during upload")
                        out.write(buf)
                        remaining -= len(buf)
                        received += len(buf)
                        st.update_transfer(tid, received)
            ok = True
            self._body_consumed = True
        except Exception as e:  # noqa: BLE001
            try:
                tmp.unlink(missing_ok=True)
            except Exception:
                pass
            st.end_transfer(tid, "error", error=str(e))
            st.emit("⚠", f"업로드 실패: {name} ({e})")
            return self._error(400, f"업로드가 중단됐어요: {e}", extra=extra)

        if ok:
            try:
                with st.lock:
                    for _ in range(50):
                        dest = unique_dest(dest_dir, name)
                        try:
                            os.rename(tmp, dest)
                            break
                        except FileExistsError:
                            continue
                    else:
                        raise OSError("could not pick a unique name")
                st.stats["uploads"] += 1
                final_id = received_id(fname, dest.name)
                st.end_transfer(tid, "done", name=dest.name)
                shown = f"{fname}/{dest.name}" if fname else dest.name
                st.emit("⬆", f"받기 완료: {shown} ({human_size(received)})", name=dest.name,
                        size=received, folder=fname, client=self._client_label())
                return self._json(201, {"ok": True, "name": dest.name, "size": received,
                                        "id": final_id, "folder": fname}, extra=extra)
            except Exception as e:  # noqa: BLE001
                try:
                    tmp.unlink(missing_ok=True)
                except Exception:
                    pass
                st.end_transfer(tid, "error", error=str(e))
                return self._error(500, f"저장하지 못했어요: {e}", extra=extra)


def load_ui_html() -> str:
    """Load ui.html from PyInstaller bundle (_MEIPASS) or next to this file."""
    candidates = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "ui.html")
    candidates.append(Path(__file__).resolve().parent / "ui.html")
    for p in candidates:
        try:
            if p.is_file():
                return p.read_text(encoding="utf-8")
        except Exception:
            continue
    return ("<!doctype html><meta charset='utf-8'><title>응전송</title>"
            "<h1>응전송</h1><p>ui.html 파일을 찾지 못했어요.</p>")


def lan_ip() -> str:
    """Best-effort LAN IPv4 (for console / logs)."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.2)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"

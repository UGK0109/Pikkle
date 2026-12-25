# -*- coding: utf-8 -*-
"""응전송 transcoder — ffmpeg auto-detect / one-click install / smart probe / MP4 job manager.

Pure Python standard library only. ffmpeg is NOT bundled in 응전송.exe (~20 MiB target):
- auto-detects ffmpeg/ffprobe on PATH, next to the app (./ffmpeg/bin, exe folder) or in
  %LOCALAPPDATA%\\EungSend\\ffmpeg\\bin
- one-click Windows Essentials zip install (HTTPS only) with live progress
- smart probe via ffprobe (extension heuristic fallback when ffprobe is unavailable)
- H.264/AAC MP4 files are marked compatible and skipped; other videos can be transcoded to
  universal MP4 (H.264 + AAC + faststart) into <receive_folder>/.eungsend_cache/
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile
from pathlib import Path

APP_DIR_NAME = "EungSend"
CACHE_DIR_NAME = ".eungsend_cache"

FFMPEG_ZIP_URLS = (
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
)

VIDEO_EXTS = {".mp4", ".m4v", ".mov", ".mkv", ".avi", ".webm", ".wmv", ".flv", ".ts",
              ".mpg", ".mpeg", ".3gp", ".ogv"}
COMPATIBLE_CONTAINERS = {".mp4", ".m4v"}

PROGRESS_KEYS = {"frame", "fps", "stream_0_0_q", "bitrate", "total_size", "out_time_us",
                 "out_time_ms", "out_time", "dup_frames", "drop_frames", "speed", "progress",
                 "stream_0_0_pkt_pos", "stream_0_0_pkt_size"}

MAX_MEMBER_SIZE = 400 * 1024 * 1024  # refuse zip-bomb sized entries


def _creationflags() -> int:
    if os.name == "nt":
        return getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return 0


def eungsend_home() -> Path:
    """%LOCALAPPDATA%\\EungSend on Windows (EUNGSEND_HOME overrides, used by tests)."""
    env = os.environ.get("EUNGSEND_HOME")
    if env:
        return Path(env)
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA")
        if base:
            return Path(base) / APP_DIR_NAME
        return Path.home() / "AppData" / "Local" / APP_DIR_NAME
    return Path.home() / ".eungsend"


def parse_progress_line(line: str) -> tuple[str, str] | None:
    """Split one `-progress` key=value line. Returns None for non key=value text."""
    if not line:
        return None
    s = line.strip()
    if not s or "=" not in s:
        return None
    k, _, v = s.partition("=")
    return k.strip(), v.strip()


def parse_out_time(line: str) -> int | None:
    """Return microseconds from an ffmpeg -progress line (out_time_us / out_time_ms / out_time)."""
    kv = parse_progress_line(line)
    if not kv:
        return None
    k, v = kv
    if k in ("out_time_us", "out_time_ms"):
        # ffmpeg reports out_time_ms in microseconds as well (historical naming quirk)
        try:
            us = int(float(v))
        except ValueError:
            return None
        return us if us >= 0 else None
    if k == "out_time":
        m = re.match(r"(-?)(\d+):(\d+):(\d+(?:\.\d+)?)", v)
        if not m:
            return None
        if m.group(1) == "-":
            return 0
        h, mi, s = int(m.group(2)), int(m.group(3)), float(m.group(4))
        return int(round((h * 3600 + mi * 60 + s) * 1_000_000))
    return None


def progress_pct(out_time_us: int, duration_us: int) -> float:
    if duration_us <= 0:
        return 0.0
    return max(0.0, min(99.9, out_time_us / float(duration_us) * 100.0))


class Transcoder:
    """Transcode job manager bound to a receive folder (+ optional ShareState for progress)."""

    def __init__(self, receive_dir, state=None, extra_dirs=None, search_path: bool = True,
                 home_dir=None):
        self.receive_dir = Path(receive_dir)
        self.state = state
        self.search_path = search_path
        self.extra_dirs = [Path(d) for d in (extra_dirs or [])]
        self.home_dir = Path(home_dir) if home_dir else eungsend_home()
        self.lock = threading.RLock()
        self.jobs: dict[str, dict] = {}
        self._job_seq = 0
        self._ffmpeg: str | None = None
        self._ffprobe: str | None = None
        self._source: str | None = None
        self._version = ""
        self._probe_cache: dict = {}
        self._install_lock = threading.Lock()
        self.install_error: str | None = None

    # ------------------------------------------------------------------ paths
    @property
    def cache_dir(self) -> Path:
        return self.receive_dir / CACHE_DIR_NAME

    def set_receive_dir(self, path):
        with self.lock:
            self.receive_dir = Path(path)

    def install_dir(self) -> Path:
        return self.home_dir / "ffmpeg" / "bin"

    def cached_path(self, entry_id: str, create_dir: bool = False):
        """Converted MP4 path for an entry id (exists or None)."""
        cache = self.cache_dir
        p = cache / f"{entry_id}.mp4"
        if p.is_file():
            return p
        return None

    # ---------------------------------------------------------------- binaries
    def _search_dirs(self) -> list[Path]:
        dirs: list[Path] = list(self.extra_dirs)
        if getattr(sys, "frozen", False):
            try:
                exe_dir = Path(sys.executable).resolve().parent
                dirs += [exe_dir / "ffmpeg" / "bin", exe_dir]
            except Exception:
                pass
        try:
            here = Path(__file__).resolve().parent
            dirs += [here / "ffmpeg" / "bin", here, here.parent / "ffmpeg" / "bin"]
        except Exception:
            pass
        dirs += [self.install_dir(), self.install_dir().parent]
        return dirs

    def _which(self, names):
        if not self.search_path:
            return None
        for n in names:
            try:
                p = shutil.which(n)
            except Exception:
                p = None
            if p:
                return p
        return None

    @staticmethod
    def _pick_bin(folder: Path, stems) -> str | None:
        for stem in stems:
            for ext in (".exe", ""):
                cand = folder / (stem + ext)
                try:
                    if cand.is_file():
                        return str(cand)
                except Exception:
                    continue
        return None

    def find_binaries(self, refresh: bool = False) -> dict:
        with self.lock:
            if self._ffmpeg and not refresh:
                return {"ffmpeg": self._ffmpeg, "ffprobe": self._ffprobe, "source": self._source}
        ff = fp = src = None
        ff = self._which(["ffmpeg", "ffmpeg.exe"])
        if ff:
            fp = self._which(["ffprobe", "ffprobe.exe"])
            src = "PATH"
        if not ff:
            install_dir = None
            try:
                install_dir = str(self.install_dir().resolve())
            except Exception:
                pass
            for d in self._search_dirs():
                try:
                    if not d.is_dir():
                        continue
                except Exception:
                    continue
                cand = self._pick_bin(d, ["ffmpeg"])
                if cand:
                    ff = cand
                    fp = self._pick_bin(d, ["ffprobe"])
                    try:
                        is_install = str(Path(cand).resolve().parent) == install_dir
                    except Exception:
                        is_install = False
                    src = "LOCALAPPDATA" if is_install else "folder"
                    break
        version = ""
        if ff:
            version = self._read_version(ff)
            if not version:
                # binary found but not runnable → treat as not installed
                ff = fp = None
                src = None
        with self.lock:
            self._ffmpeg, self._ffprobe, self._source = ff, fp, src
            self._version = version
        return {"ffmpeg": ff, "ffprobe": fp, "source": src}

    def _read_version(self, exe: str) -> str:
        try:
            p = subprocess.run([exe, "-version"], capture_output=True, timeout=10,
                               creationflags=_creationflags())
            out = (p.stdout or b"").decode("utf-8", "replace")
            if p.returncode != 0 and not out:
                return ""
            m = re.search(r"(ffmpeg|ffprobe) version\s+(\S+)", out)
            if m:
                return m.group(2)
            first = out.strip().splitlines()[0] if out.strip() else ""
            return "unknown" if first else ""
        except Exception:
            return ""

    def refresh(self) -> dict:
        """Clear cached binary state and detect again."""
        with self.lock:
            self._ffmpeg = self._ffprobe = None
            self._source = None
            self._version = ""
        return self.info()

    def info(self, full: bool = False) -> dict:
        b = self.find_binaries(refresh=self._ffmpeg is None)
        out = {"available": bool(b["ffmpeg"]), "version": self._version or "",
               "source": b["source"] or ""}
        if full:
            out.update({"ffmpeg": b["ffmpeg"], "ffprobe": b["ffprobe"],
                        "installDir": str(self.install_dir())})
        return out

    def available(self) -> bool:
        return bool(self.info()["available"])

    # ------------------------------------------------------------------ probe
    def _probe_key(self, path: Path):
        try:
            stt = path.stat()
            return (str(path), stt.st_mtime_ns, stt.st_size)
        except Exception:
            return (str(path), 0, 0)

    def probe(self, path, use_cache: bool = True) -> dict:
        path = Path(path)
        ext = path.suffix.lower()
        key = self._probe_key(path)
        if use_cache:
            with self.lock:
                c = self._probe_cache.get(key)
            if c:
                return dict(c)
        res = self._probe_uncached(path, ext)
        with self.lock:
            self._probe_cache[key] = dict(res)
            if len(self._probe_cache) > 400:
                self._probe_cache.clear()
        return res

    def _probe_uncached(self, path: Path, ext: str) -> dict:
        b = self.find_binaries(refresh=self._ffmpeg is None)
        fp = b["ffprobe"]
        if fp:
            data = self._run_ffprobe(fp, path)
            if data is not None:
                return self._interpret_probe(data, ext)
        return self._heuristic_probe(ext)

    def _heuristic_probe(self, ext: str) -> dict:
        compatible = ext in COMPATIBLE_CONTAINERS
        return {"compatible": compatible, "heuristic": True,
                "reason": ("확장자 기준 MP4 — 바로 재생 가능" if compatible
                           else "MP4(H.264) 형식이 아니에요 — 변환하면 어디서나 재생돼요"),
                "vcodec": "", "acodec": "", "pixFmt": "", "duration": 0.0,
                "width": 0, "height": 0, "format": ext.lstrip(".")}

    def _run_ffprobe(self, ffprobe: str, path: Path):
        cmd = [ffprobe, "-v", "error", "-show_entries",
               "format=duration,format_name:stream=codec_type,codec_name,pix_fmt,width,height",
               "-of", "json", str(path)]
        try:
            p = subprocess.run(cmd, capture_output=True, timeout=20,
                               creationflags=_creationflags())
        except Exception:
            return None
        if p.returncode != 0:
            return None
        try:
            data = json.loads((p.stdout or b"").decode("utf-8", "replace") or "{}")
        except Exception:
            return None
        if not isinstance(data, dict) or ("streams" not in data and "format" not in data):
            return None
        return data

    @staticmethod
    def _interpret_probe(data: dict, ext: str) -> dict:
        streams = data.get("streams") or []
        fmt = data.get("format") or {}
        v = next((s for s in streams if s.get("codec_type") == "video"), None)
        a = next((s for s in streams if s.get("codec_type") == "audio"), None)
        if v is None:
            return {"compatible": False, "heuristic": False, "reason": "영상 스트림이 없어요",
                    "vcodec": "", "acodec": "", "pixFmt": "", "duration": 0.0,
                    "width": 0, "height": 0, "format": fmt.get("format_name", "")}
        vcodec = (v.get("codec_name") or "").lower()
        acodec = (a.get("codec_name") or "").lower() if a else ""
        try:
            duration = float(fmt.get("duration") or 0)
        except (TypeError, ValueError):
            duration = 0.0
        mp4_container = ext in COMPATIBLE_CONTAINERS
        compatible = bool(mp4_container and vcodec == "h264" and acodec in ("", "aac"))
        if compatible:
            reason = "바로 재생 가능 (H.264 + AAC MP4)"
        elif not mp4_container:
            reason = f"{ext.lstrip('.').upper() or '기타'} 형식 — MP4로 변환하면 어디서나 재생돼요"
        elif vcodec != "h264":
            reason = f"{vcodec or '알 수 없는'} 코덱 — H.264로 변환 필요"
        else:
            reason = f"오디오 {acodec} — AAC로 변환 필요"
        return {"compatible": compatible, "heuristic": False, "reason": reason,
                "vcodec": vcodec, "acodec": acodec, "pixFmt": (v.get("pix_fmt") or ""),
                "duration": duration, "width": v.get("width") or 0,
                "height": v.get("height") or 0, "format": fmt.get("format_name", "")}

    def file_info(self, path, name: str, entry_id: str | None = None) -> dict:
        ext = Path(name).suffix.lower()
        cache_hit = bool(entry_id and (self.cache_dir / f"{entry_id}.mp4").is_file())
        if ext not in VIDEO_EXTS:
            return {"compatible": None, "cachedMp4": cache_hit, "reason": ""}
        pr = self.probe(path)
        return {"compatible": bool(pr.get("compatible")), "cachedMp4": cache_hit,
                "reason": pr.get("reason", "")}

    # ------------------------------------------------------------------- jobs
    def _new_job_id(self) -> str:
        self._job_seq += 1
        return f"j{self._job_seq}"

    def _job_json(self, job: dict) -> dict:
        out = {
            "id": job["id"], "entryId": job["entryId"], "name": job["name"],
            "status": job["status"], "pct": round(float(job.get("pct") or 0.0), 1),
            "outTimeUs": int(job.get("outTimeUs") or 0),
            "durationUs": int((job.get("duration") or 0) * 1_000_000),
            "srcSize": int(job.get("srcSize") or 0),
            "doneBytes": int(job.get("doneBytes") or 0),
            "speed": round(float(job.get("speed") or 0.0), 1),
            "eta": (round(float(job["eta"]), 1) if job.get("eta") is not None else None),
            "cached": bool(job.get("cached")), "error": job.get("error"),
            "outputUrl": (f"/converted/{job['entryId']}" if job["status"] == "done" else None),
            "outputSize": int(job.get("size") or 0),
            "created": job.get("created"), "updated": job.get("updated"),
        }
        return out

    def _prune_jobs(self):
        now = time.time()
        dead = [k for k, j in self.jobs.items()
                if j["status"] in ("done", "error", "canceled")
                and j.get("finished") and now - j["finished"] > 600]
        for k in dead:
            self.jobs.pop(k, None)

    def list_jobs(self) -> list[dict]:
        with self.lock:
            self._prune_jobs()
            jobs = sorted(self.jobs.values(), key=lambda j: j.get("created") or 0, reverse=True)
            return [self._job_json(j) for j in jobs]

    def get_job(self, job_id: str):
        with self.lock:
            self._prune_jobs()
            j = self.jobs.get(job_id)
            return self._job_json(j) if j else None

    def _find_active_job(self, entry_id: str):
        for j in self.jobs.values():
            if j["entryId"] == entry_id and j["status"] in ("queued", "running"):
                return j
        return None

    def start_job(self, entry_id: str, src_path, name: str, force: bool = False) -> dict:
        """Start (or reuse) an MP4 transcode job. Returns the job JSON."""
        src_path = Path(src_path)
        name = str(name)
        with self.lock:
            existing = self._find_active_job(entry_id)
            if existing:
                return self._job_json(existing)
            cache = self.cache_dir / f"{entry_id}.mp4"
            if cache.is_file() and not force:
                jid = self._new_job_id()
                now = time.time()
                job = {"id": jid, "entryId": entry_id, "name": name, "src": str(src_path),
                       "dst": str(cache), "status": "done", "cached": True, "pct": 100.0,
                       "outTimeUs": 0, "duration": 0.0, "srcSize": self._safe_size(src_path),
                       "doneBytes": self._safe_size(src_path), "speed": 0.0, "eta": 0.0,
                       "error": None, "created": now, "updated": now, "finished": now,
                       "size": self._safe_size(cache), "transferId": None, "proc": None,
                       "thread": None, "cancel_requested": False, "samples": []}
                self.jobs[jid] = job
                return self._job_json(job)
        b = self.find_binaries(refresh=self._ffmpeg is None)
        ffmpeg = b["ffmpeg"]
        if not ffmpeg:
            raise RuntimeError("ffmpeg_missing")
        pr = self.probe(src_path)
        duration = float(pr.get("duration") or 0)
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
        except Exception as e:
            raise RuntimeError(f"캐시 폴더를 만들지 못했어요: {e}")
        jid = self._new_job_id()
        tmp = self.cache_dir / f"{entry_id}.{jid}.part.mp4"
        src_size = self._safe_size(src_path)
        now = time.time()
        job = {"id": jid, "entryId": entry_id, "name": name, "src": str(src_path),
               "dst": str(self.cache_dir / f"{entry_id}.mp4"), "tmp": str(tmp),
               "status": "running", "cached": False, "pct": 0.0, "outTimeUs": 0,
               "duration": duration, "srcSize": src_size, "doneBytes": 0, "speed": 0.0,
               "eta": None, "error": None, "created": now, "updated": now, "finished": None,
               "size": 0, "transferId": None, "proc": None, "thread": None,
               "cancel_requested": False, "samples": []}
        st = self.state
        if st is not None:
            try:
                job["transferId"] = st.begin_transfer("transcode", name, src_size,
                                                     entry_id=entry_id, detail="MP4 변환")
            except Exception:
                job["transferId"] = None
        th = threading.Thread(target=self._run_job, args=(job, ffmpeg, src_path, tmp, duration, src_size),
                              daemon=True, name=f"eungsend-transcode-{jid}")
        job["thread"] = th
        with self.lock:
            self.jobs[jid] = job
        th.start()
        return self._job_json(job)

    @staticmethod
    def _safe_size(p: Path) -> int:
        try:
            return p.stat().st_size
        except Exception:
            return 0

    def _set_job_progress(self, job: dict, out_us: int, duration: float, src_size: int):
        now = time.time()
        duration_us = duration * 1_000_000.0
        if duration_us > 0:
            pct = progress_pct(out_us, duration_us)
        else:
            pct = job.get("pct") or 0.0
        done_bytes = int(src_size * pct / 100.0) if src_size > 0 else 0
        samples = job.get("samples")
        if samples is None:
            samples = job["samples"] = []
        samples.append((now, done_bytes))
        while len(samples) > 2 and now - samples[0][0] > 2.0:
            samples.pop(0)
        speed = job.get("speed") or 0.0
        if len(samples) >= 2 and samples[-1][0] > samples[0][0]:
            dt = samples[-1][0] - samples[0][0]
            dv = samples[-1][1] - samples[0][1]
            if dt >= 0.05:
                inst = max(0.0, dv / dt)
                speed = inst if speed <= 0 else speed * 0.5 + inst * 0.5
        eta = None
        if speed > 0 and src_size > 0:
            eta = max(0.0, (src_size - done_bytes) / speed)
        with self.lock:
            job["outTimeUs"] = out_us
            job["pct"] = round(pct, 1)
            job["doneBytes"] = done_bytes
            job["speed"] = speed
            job["eta"] = eta
            job["updated"] = now
        tid = job.get("transferId")
        if tid and self.state is not None:
            try:
                self.state.update_transfer(tid, done_bytes)
            except Exception:
                pass

    def _run_job(self, job: dict, ffmpeg: str, src: Path, tmp: Path, duration: float, src_size: int):
        jid = job["id"]
        st = self.state
        tid = job.get("transferId")

        def finalize(status: str, error: str | None = None):
            try:
                if tmp.exists():
                    tmp.unlink()
            except Exception:
                pass
            now = time.time()
            with self.lock:
                job["status"] = status
                job["error"] = error
                job["finished"] = now
                job["updated"] = now
                job["proc"] = None
                if status == "done":
                    job["pct"] = 100.0
                    job["size"] = self._safe_size(Path(job["dst"]))
                    job["eta"] = 0.0
                else:
                    job["eta"] = None
                    job["pct"] = round(float(job.get("pct") or 0.0), 1)
            if tid and st is not None:
                try:
                    st.end_transfer(tid, status if status in ("done", "canceled") else "error", error=error)
                except Exception:
                    pass

        if job.get("cancel_requested"):
            finalize("canceled")
            return
        if not src.is_file():
            finalize("error", "원본 파일을 찾을 수 없어요")
            return

        cmd = [ffmpeg, "-y", "-hide_banner", "-nostdin", "-loglevel", "error",
               "-i", str(src),
               "-map", "0:v:0?", "-map", "0:a:0?", "-sn", "-dn",
               "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
               "-c:a", "aac", "-b:a", "128k",
               "-movflags", "+faststart",
               "-progress", "pipe:1", "-nostats",
               str(tmp)]
        proc = None
        err_lines: list[str] = []
        try:
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    stdin=subprocess.DEVNULL, creationflags=_creationflags())
            with self.lock:
                job["proc"] = proc
            if job.get("cancel_requested"):
                try:
                    proc.terminate()
                except Exception:
                    pass
            assert proc.stdout is not None
            for raw in iter(proc.stdout.readline, b""):
                line = raw.decode("utf-8", "replace").strip()
                if not line:
                    continue
                kv = parse_progress_line(line)
                if kv and kv[0] in PROGRESS_KEYS:
                    if kv[0] in ("out_time_us", "out_time_ms", "out_time"):
                        us = parse_out_time(line)
                        if us is not None:
                            self._set_job_progress(job, us, duration, src_size)
                    continue
                err_lines.append(line)
                if len(err_lines) > 20:
                    err_lines.pop(0)
            rc = proc.wait()
            try:
                proc.stdout.close()
            except Exception:
                pass
        except Exception as e:  # noqa: BLE001
            if proc is not None:
                try:
                    proc.kill()
                except Exception:
                    pass
                try:
                    if proc.stdout is not None:
                        proc.stdout.close()
                except Exception:
                    pass
            finalize("error", f"ffmpeg 실행 실패: {e}")
            return

        if job.get("cancel_requested"):
            finalize("canceled")
            return
        if rc == 0 and tmp.is_file() and tmp.stat().st_size > 0:
            try:
                os.replace(str(tmp), str(job["dst"]))
                # final progress update
                with self.lock:
                    job["size"] = self._safe_size(Path(job["dst"]))
                    job["finished"] = time.time()
                finalize("done")
                return
            except Exception as e:  # noqa: BLE001
                finalize("error", f"변환 결과를 저장하지 못했어요: {e}")
                return
        msg = " / ".join(err_lines[-3:]) if err_lines else f"ffmpeg 종료 코드 {rc}"
        finalize("error", msg[:400])

    def cancel_job(self, job_id: str):
        with self.lock:
            job = self.jobs.get(job_id)
            if not job:
                return None
            if job["status"] in ("done", "error", "canceled"):
                return self._job_json(job)
            job["cancel_requested"] = True
            proc = job.get("proc")
            th = job.get("thread")
        if proc is not None:
            try:
                proc.terminate()
            except Exception:
                pass
            try:
                proc.wait(timeout=3)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        if th is not None and th is not threading.current_thread():
            th.join(timeout=6)
        with self.lock:
            if job["status"] in ("queued", "running"):
                # thread never finalized (e.g. never started) — clean up here
                try:
                    tmp = job.get("tmp")
                    if tmp and Path(tmp).exists():
                        Path(tmp).unlink()
                except Exception:
                    pass
                job["status"] = "canceled"
                job["finished"] = time.time()
                job["updated"] = time.time()
                job["eta"] = None
                tid = job.get("transferId")
                if tid and self.state is not None:
                    try:
                        self.state.end_transfer(tid, "canceled")
                    except Exception:
                        pass
            return self._job_json(job)

    def close(self):
        with self.lock:
            ids = [j for j, v in self.jobs.items() if v["status"] in ("queued", "running")]
        for jid in ids:
            try:
                self.cancel_job(jid)
            except Exception:
                pass

    # ------------------------------------------------------------- ffmpeg install
    def install_from_zip(self, zip_path, progress_cb=None, verify: bool = True) -> dict:
        """Extract ffmpeg.exe / ffprobe.exe from a release zip into the install dir."""
        zip_path = Path(zip_path)
        dest = self.install_dir()
        dest.mkdir(parents=True, exist_ok=True)
        try:
            zf = zipfile.ZipFile(zip_path)
        except Exception as e:  # noqa: BLE001
            raise ValueError(f"압축 파일을 열 수 없어요: {e}")
        extracted: dict[str, Path] = {}
        with zf:
            infos = zf.infolist()
            picks = {}
            for target in ("ffmpeg.exe", "ffmpeg", "ffprobe.exe", "ffprobe"):
                cands = [i for i in infos
                         if not i.is_dir()
                         and Path(i.filename.replace("\\", "/")).name.lower() == target]
                if cands:
                    cands.sort(key=lambda i: len(i.filename))
                    picks[target] = cands[0]
            ff_info = picks.get("ffmpeg.exe") or picks.get("ffmpeg")
            fp_info = picks.get("ffprobe.exe") or picks.get("ffprobe")
            if ff_info is None:
                raise ValueError("압축 파일 안에 ffmpeg.exe가 없어요.")
            chosen = [i for i in (ff_info, fp_info) if i is not None]
            total = sum(min(int(i.file_size or 0), MAX_MEMBER_SIZE) for i in chosen) or 1
            done = 0
            for info in chosen:
                if info.file_size and info.file_size > MAX_MEMBER_SIZE:
                    raise ValueError("압축 파일 항목이 너무 커요.")
                out_name = Path(info.filename.replace("\\", "/")).name
                out_path = dest / out_name
                tmp_path = dest / (out_name + ".part")
                try:
                    with zf.open(info, "r") as src, open(tmp_path, "wb") as out:
                        while True:
                            buf = src.read(1024 * 1024)
                            if not buf:
                                break
                            out.write(buf)
                            done += len(buf)
                            if progress_cb:
                                try:
                                    progress_cb("extract", done, total, 0.0)
                                except Exception:
                                    pass
                    os.replace(str(tmp_path), str(out_path))
                finally:
                    try:
                        if tmp_path.exists():
                            tmp_path.unlink()
                    except Exception:
                        pass
                if os.name != "nt":
                    try:
                        os.chmod(out_path, 0o755)
                    except Exception:
                        pass
                extracted[out_name.lower()] = out_path
        ff_path = extracted.get("ffmpeg.exe") or extracted.get("ffmpeg")
        fp_path = extracted.get("ffprobe.exe") or extracted.get("ffprobe")
        if not ff_path:
            raise ValueError("ffmpeg.exe를 꺼내지 못했어요.")
        version = ""
        if verify:
            version = self._read_version(str(ff_path))
            if not version:
                try:
                    ff_path.unlink()
                except Exception:
                    pass
                raise RuntimeError("ffmpeg 실행 확인에 실패했어요 — 받은 파일이 손상됐을 수 있어요.")
            if fp_path:
                fp_ver = self._read_version(str(fp_path))
                if not fp_ver:
                    try:
                        fp_path.unlink()
                    except Exception:
                        pass
                    fp_path = None
        self.find_binaries(refresh=True)
        return {"ok": True, "version": version, "ffmpeg": str(ff_path),
                "ffprobe": str(fp_path) if fp_path else None, "installDir": str(dest)}

    def _download(self, url: str, dest: Path, progress_cb=None, timeout: float = 30):
        req = urllib.request.Request(url, headers={"User-Agent": "EungSend/2.0 (Windows)"})
        try:
            resp = urllib.request.urlopen(req, timeout=timeout)
        except Exception as e:  # noqa: BLE001
            raise RuntimeError(f"연결 실패: {e}")
        st = self.state
        tid = None
        with resp:
            try:
                total = int(resp.headers.get("Content-Length") or 0)
            except (TypeError, ValueError):
                total = 0
            if st is not None:
                try:
                    tid = st.begin_transfer("install", "ffmpeg 자동 설치 파일 받는 중", total)
                except Exception:
                    tid = None
            done = 0
            t0 = time.time()
            try:
                with open(dest, "wb") as out:
                    while True:
                        chunk = resp.read(256 * 1024)
                        if not chunk:
                            break
                        out.write(chunk)
                        done += len(chunk)
                        if tid and st is not None:
                            try:
                                st.update_transfer(tid, done)
                            except Exception:
                                pass
                        if progress_cb:
                            try:
                                progress_cb("download", done, total, done / max(0.001, time.time() - t0))
                            except Exception:
                                pass
                if total and done < total:
                    raise RuntimeError("다운로드가 중간에 끊겼어요")
                if tid and st is not None:
                    st.end_transfer(tid, "done")
            except Exception:
                if tid and st is not None:
                    try:
                        st.end_transfer(tid, "error")
                    except Exception:
                        pass
                raise

    def install_ffmpeg(self, urls=None, progress_cb=None, timeout: float = 30) -> dict:
        """Download the official Windows ffmpeg build zip over HTTPS and install it."""
        if not self._install_lock.acquire(blocking=False):
            raise RuntimeError("이미 ffmpeg를 설치하고 있어요.")
        tmpdir = None
        try:
            urls = list(urls or FFMPEG_ZIP_URLS)
            tmpdir = Path(tempfile.mkdtemp(prefix="eungsend-ffmpeg-"))
            zip_path = tmpdir / "ffmpeg.zip"
            last_err = None
            for url in urls:
                if not str(url).lower().startswith("https://"):
                    last_err = ValueError("HTTPS 주소만 사용할 수 있어요")
                    continue
                try:
                    self._download(url, zip_path, progress_cb, timeout)
                    last_err = None
                    break
                except Exception as e:  # noqa: BLE001
                    last_err = e
                    try:
                        if zip_path.exists():
                            zip_path.unlink()
                    except Exception:
                        pass
            if last_err is not None or not zip_path.is_file():
                raise RuntimeError("ffmpeg 다운로드 실패 — 인터넷 연결이나 방화벽을 확인해 주세요. "
                                   f"({last_err})")
            res = self.install_from_zip(zip_path, progress_cb)
            self.install_error = None
            return res
        except Exception as e:  # noqa: BLE001
            self.install_error = str(e)
            raise
        finally:
            if tmpdir is not None:
                try:
                    shutil.rmtree(tmpdir, ignore_errors=True)
                except Exception:
                    pass
            try:
                self._install_lock.release()
            except Exception:
                pass

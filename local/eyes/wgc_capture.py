"""Capture one visible window with Windows Graphics Capture (WGC).

This is optional: it needs Python and the `windows-capture` package. It can
capture a window that is behind another window. Protected/DRM content and
some exclusive-fullscreen surfaces cannot be captured by Windows; the caller
keeps a visible-window fallback and reports a clear error if neither works.
"""
import json
import os
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.abspath(os.path.join(HERE, "..", "third_party", "py-windows-capture")))


def write_meta(path, value):
    try:
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False)
    except Exception:
        pass


def main():
    if len(sys.argv) < 4:
        return 64
    pattern, output, meta_path = sys.argv[1], sys.argv[2], sys.argv[3]
    state = {"ok": False, "error": "没有拿到游戏窗口的画面。"}

    try:
        from windows_capture import WindowsCapture
    except Exception as error:
        write_meta(meta_path, {"ok": False, "unavailable": True, "error": str(error)[:240]})
        return 3

    try:
        capture = WindowsCapture(
            cursor_capture=False,
            window_name=pattern,
        )
    except Exception as error:
        write_meta(meta_path, {"ok": False, "error": str(error)[:240]})
        return 4

    done = threading.Event()

    def timed_out():
        if done.is_set():
            return
        write_meta(meta_path, {"ok": False, "error": "这个游戏窗口没有给出可截的画面。"})
        os._exit(5)

    timer = threading.Timer(20.0, timed_out)
    timer.daemon = True
    timer.start()

    @capture.event
    def on_frame_arrived(frame, capture_control):
        try:
            frame.save_as_image(output)
            size = os.path.getsize(output)
            if size <= 0:
                raise RuntimeError("截到的图片是空的")
            write_meta(meta_path, {
                "ok": True,
                "width": int(frame.width),
                "height": int(frame.height),
                "bytes": int(size),
                "method": "windows-graphics-capture",
            })
            done.set()
        except Exception as error:
            write_meta(meta_path, {"ok": False, "error": str(error)[:240]})
            done.set()
        finally:
            try:
                capture_control.stop()
            except Exception:
                pass

    @capture.event
    def on_closed():
        if not done.is_set():
            write_meta(meta_path, {"ok": False, "error": "游戏窗口已经关闭。"})
            done.set()

    try:
        capture.start()
    except Exception as error:
        write_meta(meta_path, {"ok": False, "error": str(error)[:240]})
        return 6
    timer.cancel()
    return 0


if __name__ == "__main__":
    sys.exit(main())

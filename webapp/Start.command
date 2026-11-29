#!/bin/bash
# Security+ Study Hub - macOS launcher (double-click to start; close this window to stop)
cd "$(dirname "$0")" || exit 1

find_python() {
  for p in \
    /Library/Frameworks/Python.framework/Versions/Current/bin/python3 \
    /opt/homebrew/bin/python3 \
    /usr/local/bin/python3 \
    /usr/bin/python3; do
    if [ -x "$p" ] && "$p" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)' >/dev/null 2>&1; then
      echo "$p"
      return 0
    fi
  done
  return 1
}

PY="$(find_python)"
if [ -z "$PY" ]; then
  echo "============================================================"
  echo " Không tìm thấy Python 3 (cần bản 3.8 trở lên)."
  echo " Trình duyệt sẽ mở trang tải Python. Hãy tải bản macOS,"
  echo " cài đặt (bấm Continue/Install), rồi bấm đúp Start.command lại."
  echo "============================================================"
  open "https://www.python.org/downloads/macos/"
  read -r -p "Nhấn Enter để đóng..." _
  exit 1
fi

"$PY" -I server.py
STATUS=$?
if [ $STATUS -ne 0 ]; then
  echo
  read -r -p "App đã dừng do lỗi (mã $STATUS). Nhấn Enter để đóng..." _
fi

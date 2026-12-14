# Runs Desktop's HTML/SVG settlement markup gate (desktop-work-design-gate.py, verbatim from
# atum-desktop apps/desktop/electron/matrix/work-design-native.ts) on one file and prints
# "ready <width>x<height>" or "invalid". Usage: python3 run-desktop-gate.py <file> <html|svg>
import errno, json, os, re, sys
from xml.etree import ElementTree


class Refused(Exception):
    pass


WORK_MAX_BYTES = 64 * 1024 * 1024
gate = os.path.join(os.path.dirname(os.path.abspath(__file__)), "desktop-work-design-gate.py")
exec(compile(open(gate, encoding="utf-8").read(), gate, "exec"))
with open(sys.argv[1], "rb") as stream:
    data = stream.read(DESIGN_MAX_BYTES + 1)
try:
    if len(data) > DESIGN_MAX_BYTES:
        raise Refused("unavailable")
    width, height = work_design_dimensions(data, sys.argv[2])
    print(f"ready {width}x{height}")
except Refused:
    print("invalid")

#!/usr/bin/env python3
"""Fail the build if the place count looks broken (bad extract, tag change, empty file)."""
import os, sys

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
n = int(open(os.path.join(root, "work", "count.txt")).read())
last = int(open(os.path.join(root, "data", "last-count.txt")).read())
MIN = 500
if n < MIN or n < last * 0.7:
    sys.exit(f"guard: {n} places (last {last}, min {MIN}); refusing to deploy")
print(f"guard ok: {n} places (last {last})")

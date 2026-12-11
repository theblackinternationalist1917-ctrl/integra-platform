#!/usr/bin/env python3
"""Explicit local speech setup: isolated Python runtime plus a pinned public model.
Run with Python 3.11: python scripts/setup-local-speech.py
Only model/package assets are downloaded; this script handles no microphone recordings.
"""
from pathlib import Path
import os
import subprocess
import sys
import venv

REVISION = 'ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66'
root = Path.home() / '.local' / 'share' / 'integra-speech'
venv.EnvBuilder(with_pip=True).create(root)
python = root / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
subprocess.run([str(python), '-m', 'pip', 'install', '--no-cache-dir', 'faster-whisper==1.2.1'], check=True)
subprocess.run([str(python), '-c',
    "from huggingface_hub import snapshot_download; snapshot_download("
    "repo_id='Systran/faster-whisper-base',revision='" + REVISION + "',token=False,"
    "allow_patterns=['config.json','model.bin','tokenizer.json','vocabulary.txt'])"], check=True)
print('Local speech is ready. Restart Integra and press the microphone beside the AI composer.')

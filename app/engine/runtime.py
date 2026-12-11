#!/usr/bin/env python3
"""Development entrypoint. Installed products use the bundled integra-engine executable."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent/'src'))
from integra_runtime.server import main
if __name__=='__main__': main()

#!/bin/zsh
cd '/Users/anonymous/Documents/Experimental Harness/deployments/chutes' || exit 1
python3 control.py off
python3 control.py status
read -r '?Press Return to close.'

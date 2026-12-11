#!/bin/zsh
# The model runs on Chutes, never on this Mac. This only opens a timed remote window.
cd '/Users/anonymous/Documents/Experimental Harness/deployments/chutes' || exit 1
python3 control.py session --minutes 5
read -r '?Press Return to close.'

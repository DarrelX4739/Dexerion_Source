import sys
from pathlib import Path
from display import Screen
Screen().shot(Path(sys.argv[1]))

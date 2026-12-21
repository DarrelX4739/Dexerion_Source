from pathlib import Path
import sys
from display import Screen
from Xlib import X, Xatom
screen=Screen()
pid=int(sys.argv[1])
wins=[w for w in screen.root.query_tree().children if w.get_attributes().map_state==X.IsViewable and w.get_geometry().width>=1200 and w.get_geometry().height>=840]
assert len(wins)==1 and screen.pid(wins[0])==pid
screen.shot(Path(sys.argv[2]))

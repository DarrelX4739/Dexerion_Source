set -eu
seven=7z
python3 resources.py
"$seven" e -oinspect inspect/inner.exe '$PLUGINSDIR/app-64.7z' >/dev/null
"$seven" x -oinspect/payload inspect/app-64.7z 'Dexerion.exe' 'resources/app.asar' >/dev/null
node content.cjs
python3 finish.py

set -eu
export NODE_PATH=$(realpath ../../../code/build/node_modules)
mkdir -p win-probe/build/scripts
node -e 'require("@electron/asar").extractAll("inspect/payload/resources/app.asar","win-probe/code")'
cp ../../../code/build/scripts/test-update-restart-recovery.cjs win-probe/build/scripts/
node --test offline.test.cjs admission.test.cjs win-probe/build/scripts/test-update-restart-recovery.cjs

'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {inspect} = require('./inspect-linux-upgrade-launch.cjs');
const home = '/tmp/owned/home';
const image = home + '/Custom install/Dexerion/Dexerion.AppImage';
const appdir = '/tmp/verified-image';
const asar = '/tmp/build/resources/app.asar';
const context = {
  home, image, asar, cmdline: appdir + '/dexerion-bin\0',
  environ: 'HOME=' + home + '\0APPIMAGE=' + image + '\0',
  sameBuild: (expected, actual) => expected === asar && actual === appdir + '/resources/app.asar'
};
test('accepts an exact packaged main process with its installed image', () => inspect(context));
test('accepts the exact archive when Linux hides process environment', () => inspect({...context, environ:null}));
test('accepts a non-exported APPIMAGE but still checks the isolated home and exact archive', () =>
  inspect({...context,environ:'HOME=' + home + '\0'}));
for (const [label,patch] of [
  ['installer runtime', {cmdline:appdir + '/dexerion-setup\0'}],
  ['renderer PID', {cmdline:context.cmdline + '--type=renderer\0'}],
  ['disabled sandbox', {cmdline:context.cmdline + '--no-sandbox\0'}],
  ['disabled namespace sandbox', {cmdline:context.cmdline + '--disable-namespace-sandbox\0'}],
  ['another user home', {environ:'HOME=/tmp/other\0APPIMAGE=' + image + '\0'}],
  ['another installed image', {environ:'HOME=' + home + '\0APPIMAGE=/tmp/other/Dexerion.AppImage\0'}],
  ['another archive even if no environment is visible', {environ:null,sameBuild:()=>false}]
]) test('rejects ' + label, () => assert.throws(() => inspect({...context, ...patch})));

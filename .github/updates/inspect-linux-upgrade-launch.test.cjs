'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {inspect} = require('./inspect-linux-upgrade-launch.cjs');
const home = '/tmp/owned/home';
const image = home + '/Custom install/Dexerion/Dexerion.AppImage';
const appdir = '/tmp/verified-image';
const asar = '/tmp/build/resources/app.asar';
const context = {
  configHome:home+'/.config', image, asar, cmdline: appdir + '/dexerion-bin\0',
  title:'about:blank#branded-setup-A1b2C3d4 — Dexerion',
  expectedTitle:'about:blank#branded-setup-A1b2C3d4 — Dexerion',
  environ: 'XDG_CONFIG_HOME=' + home + '/.config\0APPIMAGE=' + image + '\0',
  sameBuild: (expected, actual) => expected === asar && actual === appdir + '/resources/app.asar'
};
test('accepts an exact packaged main process with its installed image', () => inspect(context));
test('accepts the exact archive when Linux hides process environment', () => inspect({...context, environ:null}));
test('accepts missing or separately rewritten HOME only with the exact restored tab and archive', () => {
  inspect({...context,environ:''});
  inspect({...context,environ:'HOME=/home/runner\0XDG_CONFIG_HOME='+home+'/.config\0'});
});
for (const [label,patch] of [
  ['installer runtime', {cmdline:appdir + '/dexerion-setup\0'}],
  ['renderer PID', {cmdline:context.cmdline + '--type=renderer\0'}],
  ['disabled sandbox', {cmdline:context.cmdline + '--no-sandbox\0'}],
  ['disabled namespace sandbox', {cmdline:context.cmdline + '--disable-namespace-sandbox\0'}],
  ['another configured root', {environ:'XDG_CONFIG_HOME=/tmp/other\0APPIMAGE=' + image + '\0'}],
  ['another restored tab even if no environment is visible', {environ:null,title:'about:blank#branded-setup-OtherDev — Dexerion'}],
  ['another installed image', {environ:'HOME=' + home + '\0APPIMAGE=/tmp/other/Dexerion.AppImage\0'}],
  ['another archive even if no environment is visible', {environ:null,sameBuild:()=>false}]
]) test('rejects ' + label, () => assert.throws(() => inspect({...context, ...patch})));

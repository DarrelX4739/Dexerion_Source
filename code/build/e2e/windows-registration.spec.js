'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { expect, test } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { expectedRegistration } = require('./windows-registration-fixture');

const exec = promisify(execFile);
const executable = process.env.DEX_E2E_PACKAGED_EXECUTABLE;
test.skip(process.platform !== 'win32' || !executable || process.env.GITHUB_ACTIONS !== 'true',
  'Uses the disposable installed Windows runner HKCU, never a local developer profile');

async function powershellJson(source) {
  const script = Buffer.from(`
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $ErrorActionPreference = 'Stop'
    ${source}
  `, 'utf16le').toString('base64');
  const { stdout } = await exec('pwsh.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', script],
    { encoding: 'utf8', windowsHide: true, timeout: 40000 });
  return JSON.parse(stdout.trim());
}

async function readValues(rows) {
  const input = Buffer.from(JSON.stringify(rows.map(([key, name]) => [key, name])), 'utf8').toString('base64');
  // .NET reads raw values and exact registry types, avoiding reg.exe's
  // localized output and console codepage for an international install path.
  return powershellJson(`
    $items = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${input}')))
    $values = foreach ($item in $items) {
      $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey([string]$item[0])
      $name = [string]$item[1]
      $value = $null
      $kind = $null
      if ($key) {
        try {
          if ($key.GetValueNames() -contains $name) {
            $kind = [string]$key.GetValueKind($name)
            $value = $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
          }
        } finally { $key.Dispose() }
      }
      [pscustomobject]@{ value = $value; kind = $kind }
    }
    ConvertTo-Json -InputObject @($values) -Compress
  `);
}

async function sendSecondInstance(profile, urls, cwd = path.dirname(executable)) {
  const args = ['--user-data-dir=' + profile, '--gpu=off', ...urls].map(argument => {
    assert.ok(!/["\r\n]/.test(argument), 'test fixture must be safe to quote as a Windows argv value');
    return '"' + argument + '"';
  });
  const input = Buffer.from(JSON.stringify({ executable, cwd, args }), 'utf8').toString('base64');
  // Use the Windows native launcher, not Node's capture pipes on the GUI exe.
  // Start-Process handles a Unicode executable path separately from its argv.
  return powershellJson(`
    $request = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${input}')))
    $proc = Start-Process -FilePath $request.executable -WorkingDirectory $request.cwd -ArgumentList ([string[]]$request.args) -PassThru
    if (-not $proc.WaitForExit(25000)) {
      Stop-Process -Id $proc.Id -Force
      throw 'The test secondary browser process did not exit'
    }
    [pscustomobject]@{ code = $proc.ExitCode } | ConvertTo-Json -Compress
  `);
}

test('installed registration leaves UserChoice intact and still handles first and later links', async () => {
  const urlChoice = scheme => 'Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\' + scheme + '\\UserChoice';
  const fileChoice = extension => 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\' + extension + '\\UserChoice';
  const choices = [urlChoice('http'), urlChoice('https'), fileChoice('.htm'), fileChoice('.html'), fileChoice('.xhtml')]
    .flatMap(key => [[key, 'ProgId'], [key, 'Hash']]);
  const before = await readValues(choices);
  const seen = new Set();
  const server = http.createServer((req, response) => {
    seen.add(req.url);
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end('<title>Local launch fixture</title><main>Ready</main>');
  });
  let run, profile;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const first = '/first?q=a%20b&src=windows';
    const second = '/second';
    // Only this throwaway profile opts out of update checking and release UI.
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-e2e-registration-'));
    fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
      autoUpdate: false, whatsNewSeenVersion: '999.0.0',
    }), { flag: 'wx' });
    run = await launchDexerion({ attempts: 1, profile, chromiumSandbox: true, args: [origin + first] });
    const { app, win } = run;
    const invoke = channel => win.evaluate(name => window.dexerion.invoke(name), channel);
    const active = async () => {
      const state = await invoke('dex:get-state');
      return state.tabs.find(tab => tab.id === state.active)?.url;
    };
    await expect.poll(() => seen.has(first)).toBe(true);
    await expect.poll(active).toBe(origin + first);
    const { actualExe, appPath, packaged, noSandbox, userData } = await app.evaluate(({ app }) => ({
      actualExe: app.getPath('exe'), appPath: app.getAppPath(), packaged: app.isPackaged,
      noSandbox: app.commandLine.hasSwitch('no-sandbox'), userData: app.getPath('userData'),
    }));
    assert.equal(packaged, true);
    assert.equal(noSandbox, false);
    const canonical = text => path.resolve(text).toLowerCase();
    assert.equal(canonical(actualExe), canonical(executable));
    assert.equal(canonical(appPath), canonical(path.join(path.dirname(executable), 'resources', 'app.asar')));
    assert.equal(canonical(userData), canonical(profile));
    const entries = expectedRegistration(actualExe);
    expect(entries).toHaveLength(16);
    const registered = await readValues(entries);
    expect(registered).toEqual(entries.map(([, , value]) => ({ value, kind: 'String' })));

    const httpDefault = before[0].value || '';
    const httpsDefault = before[2].value || '';
    expect(await invoke('dex:default-status')).toMatchObject({
      supported: true, registered: true, http: httpDefault, https: httpsDefault,
      isDefault: httpDefault === 'DexerionHTML' && httpsDefault === 'DexerionHTML',
    });
    const localFile = path.join(profile, 'launch fixture.xhtml');
    const localUrl = pathToFileURL(localFile).href;
    fs.writeFileSync(localFile, '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Local HTML launch fixture</title></head><body><main>Ready</main></body></html>');
    const primaryPaths = await app.evaluate(({ app }, { localPath, localName }) => {
      app.dexNativeTestHandoffs = [];
      app.on('second-instance', (_event, args, cwd, data) => {
        app.dexNativeTestHandoffs.push({ cwd, forwarded: data?.launchUrls, profileArg: args.find(arg => arg.startsWith('--user-data-dir=')),
          urls: args.filter(arg => arg === localPath || arg === localName || String(arg).startsWith('http://127.0.0.1:')) });
      });
      return { userData: app.getPath('userData'), cwd: process.cwd() };
    }, { localPath: localFile, localName: path.basename(localFile) });
    // Windows' registered "%1" invokes the exe once per target. Electron
    // rejects surplus arguments after a URL before handing control to JS.
    const windowSurface = mode => app.evaluate(({ BrowserWindow }, mode) => {
      const shell = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/shell.html'));
      if (mode === 'minimize') shell.minimize();
      if (mode === 'hide') shell.hide();
      return { visible:shell.isVisible(), minimized:shell.isMinimized() };
    }, mode);
    await windowSurface('minimize');
    await expect.poll(() => windowSurface()).toMatchObject({ minimized:true });
    const secondaryExits = [await sendSecondInstance(primaryPaths.userData, [origin + second])];
    await expect.poll(() => windowSurface()).toEqual({ visible:true, minimized:false });
    await expect.poll(active).toBe(origin + second);
    await windowSurface('hide');
    await expect.poll(() => windowSurface()).toMatchObject({visible:false});
    secondaryExits.push(await sendSecondInstance(primaryPaths.userData, [path.basename(localFile)], profile));
    await expect.poll(() => windowSurface()).toEqual({ visible:true, minimized:false });
    console.log('Secondary process status:', JSON.stringify(secondaryExits));
    try {
      await expect.poll(() => app.evaluate(({ app }) => app.dexNativeTestHandoffs.flatMap(handoff => handoff.forwarded || [])))
        .toEqual([origin + second, localUrl]);
    } finally {
      const handoffs = await app.evaluate(({ app }) => app.dexNativeTestHandoffs);
      console.log('Native handoff paths:', JSON.stringify({ primary: { requestedProfile: profile, ...primaryPaths },
        secondaryRequested: { profile: primaryPaths.userData, cwd: path.dirname(executable) },
        callbacks: handoffs.length, handoffs }));
    }
    expect(secondaryExits.every(status => Number.isInteger(status.code))).toBe(true);
    await expect.poll(() => seen.has(second)).toBe(true);
    await expect.poll(active).toBe(localUrl);
    const original = await invoke('dex:get-state');
    expect(original.tabs.map(tab => tab.url)).toEqual(expect.arrayContaining([origin + second, localUrl]));
    await expect.poll(() => app.evaluate(({ webContents }, url) => webContents.getAllWebContents()
      .find(wc => !wc.isDestroyed() && wc.getURL() === url)?.getTitle(), localUrl)).toBe('Local HTML launch fixture');
    expect(await readValues(choices)).toEqual(before);
    expect(await readValues(entries)).toEqual(registered);
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      try { if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
      finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    }
  }
});

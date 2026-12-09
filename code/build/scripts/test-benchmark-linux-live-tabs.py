"""Unit and loopback checks; neither launches a real browser nor reports metrics."""
import contextlib
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import call, patch

spec = importlib.util.spec_from_file_location(
    'live_tabs', Path(__file__).with_name('benchmark-linux-live-tabs.py'))
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)


class LiveTabBenchmarkTests(unittest.TestCase):
    def test_packaged_version_seeds_only_startup_ui(self):
        with tempfile.TemporaryDirectory() as profile:
            args = live.launch_args('dexerion', profile, '1.0.2')
            self.assertEqual(args, ['--user-data-dir=' + profile, '--ozone-platform=x11'])
            documents = list(Path(profile).iterdir())
            self.assertEqual([p.name for p in documents], ['settings.json'])
            self.assertEqual(json.loads(documents[0].read_text()),
                             {'welcomeDaily': False, 'whatsNewSeenVersion': '1.0.2'})
        for version in ('S1.0.0', '1.0.3-beta', '1.0.03', '1.0.0\n', None):
            with self.subTest(version=version), self.assertRaises(ValueError):
                live.dexerion_startup_state(version)

    def test_dexerion_selects_native_address_surface_before_typing(self):
        url = 'http://127.0.0.1:8920/bench/local'
        with patch.object(live, 'command') as cmd, patch.object(
                live, 'maybe_xdotool', return_value='123'), patch.object(live.time, 'sleep'):
            live.navigate('dexerion', '123', url)
        self.assertEqual(cmd.call_args_list, [
            call('xdotool', 'mousemove', '--window', '123', '620', '26', 'click', '1'),
            call('xdotool', 'key', '--clearmodifiers', 'ctrl+a'),
            call('xdotool', 'type', '--clearmodifiers', '--delay', '2', url),
            call('xdotool', 'key', '--clearmodifiers', 'Return'),
        ])

    def test_no_submit_if_native_focus_changes(self):
        with patch.object(live, 'command') as cmd, patch.object(
                live, 'maybe_xdotool', side_effect=['123', '999']), patch.object(live.time, 'sleep'):
            with self.assertRaisesRegex(RuntimeError, 'before address submit'):
                live.navigate('chrome', '123', 'http://127.0.0.1/a')
        self.assertEqual(cmd.call_count, 2)
        self.assertNotIn(call('xdotool', 'key', '--clearmodifiers', 'Return'), cmd.call_args_list)

    def test_fixture_separates_document_serve_from_fresh_heartbeat(self):
        fixture = live.Fixture()
        fixture.begin()
        self.addCleanup(fixture.close)
        routes, _ = fixture.setup('unittest', 2, False)
        route = routes[0]
        with contextlib.closing(http.client.HTTPConnection('127.0.0.1', fixture.port, timeout=2)) as client:
            client.request('GET', route, headers={'Host': f'127.0.0.2:{fixture.port}'})
            self.assertEqual(client.getresponse().status, 404)
            self.assertEqual(fixture.progress(routes), [
                {'documents': 0, 'heartbeat': False}, {'documents': 0, 'heartbeat': False}])
        with contextlib.closing(http.client.HTTPConnection('127.0.0.1', fixture.port, timeout=2)) as client:
            client.request('GET', route)
            res = client.getresponse()
            self.assertEqual(res.status, 200)
            self.assertIn(b'requestAnimationFrame', res.read())
            self.assertEqual(fixture.progress(routes)[0], {'documents': 1, 'heartbeat': False})
            client.request('GET', route + '/p?origin=1&n=2&v=1&w=640&h=360&d=1&now=1000')
            self.assertEqual(client.getresponse().status, 204)
            self.assertEqual(fixture.progress(routes)[0], {'documents': 1, 'heartbeat': True})
            self.assertEqual(fixture.latest(route)['v'], 1)
        fresh, _ = fixture.setup('fresh', 2, False)
        self.assertEqual(fixture.progress(fresh)[0], {'documents': 0, 'heartbeat': False})

    def invoke_runner(self, measure, preflight_only=False):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {'DISPLAY': ':42'}, clear=True):
            out = Path(temp) / 'data.json'
            argv = ['runner', '--dexerion', '/dex', '--chrome', '/chrome', '--firefox', '/firefox',
                    '--source', 'a'*40, '--dexerion-version', '1.0.0', '--out', str(out),
                    '--reps', '1', '--scenarios', 'idle']
            if preflight_only:
                argv.append('--preflight-only')
            with patch.object(sys, 'argv', argv), patch.object(live, 'command', return_value='test version'), \
                    patch.object(live, 'Fixture') as factory, patch.object(live, 'measure', side_effect=measure) as run, \
                    contextlib.redirect_stdout(io.StringIO()):
                factory.return_value.setup.side_effect = lambda key, n, animate: (
                    [f'/bench/{key}/{i}' for i in range(n)], [f'http://local/page/{i}' for i in range(n)])
                status = live.main()
                factory.return_value.close.assert_called_once()
                return status, json.loads(out.read_text()), run.call_args_list

    def test_preflight_rejects_before_any_trial_and_writes_report(self):
        status, data, calls = self.invoke_runner(RuntimeError('fixture tab 1 did not load; evidence: test'))
        self.assertEqual(status, 1)
        self.assertEqual(data['scenarios'], {})
        self.assertIn('evidence: test', data['preflight']['dexerion']['error'])
        self.assertEqual(len(calls), 1)
        self.assertIs(calls[0].kwargs.get('preflight'), True)

    def test_preflight_only_does_not_measure_or_reuse_a_profile(self):
        target = {'viewport': [850, 790], 'loadedTabs': 2}
        status, data, calls = self.invoke_runner(lambda *args, **kwargs: target, preflight_only=True)
        self.assertEqual(status, 0)
        self.assertEqual(data['scenarios'], {})
        self.assertEqual(list(data['preflight']), ['dexerion', 'chrome', 'firefox'])
        self.assertEqual([arguments.args[0] for arguments in calls], list(data['preflight']))
        self.assertTrue(all(c.kwargs.get('preflight') for c in calls))
        self.assertTrue(all(len(c.args[3]) == len(c.args[4]) == 2 for c in calls))
        self.assertEqual(len({c.args[4][0] for c in calls}), 3)

    def test_edge_only_is_a_separate_balanced_same_host_lane(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {'DISPLAY':':42'}, clear=True):
            out=Path(temp)/'edge.json'
            argv=['runner','--dexerion','/dex','--edge','/microsoft-edge-stable','--source','e'*40,
                  '--dexerion-version','1.0.0','--out',str(out),'--reps','4','--scenarios','idle']
            with patch.object(sys,'argv',argv), patch.object(live,'command',return_value='Microsoft Edge 158'), \
                    patch.object(live,'Fixture') as factory, patch.object(live,'measure') as arm, \
                    contextlib.redirect_stdout(io.StringIO()):
                factory.return_value.setup.side_effect=lambda key,n,animate: ([key],['http://local/'+key])
                arm.return_value={'viewport':[940,640],'loadedTabs':1,'pssMiB':90,'privateMiB':80,
                                  'cpuPctOneCore':0.5,'fps':None}
                self.assertEqual(live.main(),0)
            data=json.loads(out.read_text())
            self.assertEqual(list(data['preflight']),['dexerion','edge'])
            self.assertEqual([r['order'] for r in data['scenarios']['idle']['trials']],
                [['dexerion','edge'],['edge','dexerion']]*2)
            self.assertEqual(data['scenarios']['idle']['dexerionRelative']['edge']['pssMiB']['n'],4)
            self.assertNotIn('chrome',data['versions'])

    def test_roles_do_not_expose_arbitrary_process_arguments_or_label_uncertain_children(self):
        mark=live.classify_argv
        self.assertEqual(mark(7,7,[b'ignored',b'--type=renderer',b'--use-gl=angle',b'--use-angle=unexpected']),
                         ('browser',('--use-gl=angle',)))
        self.assertEqual(mark(7,8,[b'ignored',b'--type=renderer',b'--use-gl=angle',b'private-arg']),
                         ('renderer',()))
        self.assertEqual(mark(7,8,[b'/tmp/path/chrome_crashpad_handler']),('crashpad-handler',()))
        self.assertEqual(mark(7,8,[b'arg',b'--type=renderer',b'--type=utility']),('other',()))
        self.assertEqual(mark(7,8,[b'arg',b'--type=unknown']),('other',()))
        self.assertEqual(mark(7,8,[b'arg',b'--type=gpu-process',b'--use-angle=swiftshader',b'--use-gl=angle']),
                         ('gpu-process',('--use-angle=swiftshader','--use-gl=angle')))

    def test_cpu_role_totals_and_generation_guard(self):
        first={7:(30,110),8:(31,70),9:(33,16)}
        last={7:(30,118),8:(31,110),9:(33,120)}
        roles={7:'browser',8:'renderer',9:'gpu-process'}
        got=live.cpu_by_role(first,last,12,roles)
        self.assertGreater(got['gpu-process'],got['renderer'])
        self.assertAlmostEqual(sum(got.values()),live.delta_cpu(first,last,12))
        self.assertIsNone(live.cpu_by_role(first,{**last,8:(123,110)},12,roles))
        self.assertIsNone(live.cpu_by_role(first,last,12,{7:'browser'}))

    def test_attribution_does_not_run_outside_exact_authorized_ci(self):
        argv=['runner','--dexerion','/dex','--chrome','/chrome','--source','a'*40,
              '--dexerion-version','1.0.0','--out','/unused','--process-roles']
        for additions in ({},{'GITHUB_ACTIONS':'true','GITHUB_REF':'refs/heads/main','GITHUB_SHA':'a'*40},
                          {'GITHUB_ACTIONS':'true','GITHUB_REF':'refs/heads/review/dec07-native-qa','GITHUB_SHA':'b'*40}):
            with patch.object(sys,'argv',argv),patch.dict(os.environ,{'DISPLAY':':1',**additions},clear=True), \
                    patch.object(live,'command') as launch,contextlib.redirect_stderr(io.StringIO()) as err,self.assertRaises(SystemExit):
                live.main()
            launch.assert_not_called()
            self.assertIn('isolated exact review jobs',err.getvalue())

    def test_ambient_sandbox_override_is_rejected_before_launch(self):
        for name in ('ELECTRON_DISABLE_SANDBOX', 'MOZ_DISABLE_CONTENT_SANDBOX'):
            with self.subTest(name=name), patch.dict(os.environ, {'DISPLAY': ':42', name: '1'}, clear=True):
                argv = ['runner', '--dexerion', '/dex', '--chrome', '/chrome', '--firefox', '/firefox',
                        '--source', 'a'*40, '--dexerion-version', '1.0.0', '--out', '/unused']
                with patch.object(sys, 'argv', argv), patch.object(live, 'command') as run, \
                        contextlib.redirect_stderr(io.StringIO()) as err, self.assertRaises(SystemExit) as stop:
                    live.main()
                run.assert_not_called()
                self.assertEqual(stop.exception.code, 2)
                self.assertIn('sandbox disabling environment variable', err.getvalue())


if __name__ == '__main__':
    unittest.main()

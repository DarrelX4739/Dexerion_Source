param([string]$ScreenshotDirectory)
$ErrorActionPreference = 'Stop'
if ($ScreenshotDirectory) { New-Item -ItemType Directory -Path $ScreenshotDirectory -Force | Out-Null }
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$folder = Join-Path ([System.IO.Path]::GetTempPath()) ('DexerionProgressTest-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $folder | Out-Null
$driver = Join-Path $folder 'ProgressTest.cs'
$exe = Join-Path $folder 'ProgressTest.exe'
$payloadInfo = Join-Path $folder 'payload.txt'
# A harmless, unregistered identity for the fake launch test; no NSIS is embedded.
@('{84C877AA-0E05-4BD4-A75B-04364009C54A}', 'Dexerion.exe', 'Dexerion',
    'test-only', 'no', 'no', 'test-only', 'test-only') | Set-Content -LiteralPath $payloadInfo -Encoding ascii
@"
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using System.Reflection;
using System.ComponentModel;
using System.Threading;

internal static class ProgressTest
{
    private sealed class Samples : IProgress<InstallProgress>
    {
        internal readonly List<InstallProgress> Values = new List<InstallProgress>();
        public void Report(InstallProgress value) { Values.Add(value); }
    }

    private static void Require(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    private static void VerifyBytes()
    {
        var bytes = new byte[5 * 1024 * 1024 + 17];
        new Random(3544).NextBytes(bytes);
        var samples = new Samples();
        string plain, reported;
        using (var original = new MemoryStream(bytes))
        using (var staged = new MemoryStream())
        {
            SetupEngine.CopyPayload(original, staged, samples);
            Require(staged.ToArray().SequenceEqual(bytes), "Payload copy differs");
            staged.Position = 0;
            reported = SetupEngine.HashPayload(staged, samples);
            staged.Position = 0;
            plain = SetupEngine.HashPayload(staged, null);
        }
        Require(reported == plain, "Instrumented SHA-256 differs");
        var percents = samples.Values.Select(value => value.Percent).ToArray();
        Require(samples.Values.All(value => value.Phase == InstallPhase.Preparing), "Unexpected phase");
        Require(percents[0] == 0 && percents.Contains(50) && percents.Last() == 99, "Missing preparation endpoints");
        Require(percents.Length > 50 && percents.SequenceEqual(percents.Distinct().OrderBy(x => x)),
            "Preparation progress is not incremental and monotonic");
        var checks = new Samples();
        using (var stream = new MemoryStream(bytes))
        {
            Require(SetupEngine.HashPhase(stream, InstallPhase.Verifying, 0, checks) == plain, "Executable verification hash differs");
            stream.Position = 0;
            Require(SetupEngine.HashPhase(stream, InstallPhase.Verifying, 50, checks) == plain, "Archive verification hash differs");
        }
        var verifyPercents = checks.Values.Select(sample => sample.Percent).ToArray();
        Require(checks.Values.All(sample => sample.Phase == InstallPhase.Verifying), "Verification bytes changed the wrong phase");
        Require(verifyPercents.Contains(50) && verifyPercents.Last() == 100 &&
            verifyPercents.SequenceEqual(verifyPercents.Distinct().OrderBy(x => x)),
            "Verification progress does not cover the executable and archive");
    }

    private static void VerifyTimeline()
    {
        Func<InstallPhase,int,int> measured = (phase, value) => InstallTimeline.Percent(phase, value, TimeSpan.Zero);
        Require(measured(InstallPhase.GettingReady, 100) == 1, "Setup should start at 1%");
        Require(measured(InstallPhase.Preparing, 50) == 16 && measured(InstallPhase.Preparing, 100) == 32,
            "Preparation took over the whole bar");
        Require(measured(InstallPhase.WaitingForApproval, 100) == 32, "UAC should not advance the percentage");
        var curve = Enumerable.Range(0, 120).Select(seconds =>
            InstallTimeline.Percent(InstallPhase.Installing, 100, TimeSpan.FromSeconds(seconds))).ToArray();
        Require(curve.First() == 33 && curve.Last() == 88 && curve.SequenceEqual(curve.OrderBy(x => x)) &&
            curve[3] > curve[0] && curve[10] > curve[3] && curve[20] > curve[10],
            "Applying should move smoothly but stop below verification");
        Require(measured(InstallPhase.Verifying, 0) == 90 && measured(InstallPhase.Verifying, 100) == 99,
            "Final verification must have its own range and never claim 100%");
        Require(measured(InstallPhase.Complete, 0) == 100, "Complete must mean 100%");
    }

    private static void Pump(int milliseconds)
    {
        var frame = new DispatcherFrame();
        var timer = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromMilliseconds(milliseconds) };
        timer.Tick += delegate { timer.Stop(); frame.Continue = false; };
        timer.Start();
        Dispatcher.PushFrame(frame);
    }

    private static T Field<T>(SetupProgress view, string name)
    {
        return (T)typeof(SetupProgress).GetField(name, BindingFlags.Instance | BindingFlags.NonPublic).GetValue(view);
    }

    private static void VerifyWpf(bool updating, string screenshots)
    {
        Window window;
        using (var xaml = typeof(ProgressTest).Assembly.GetManifestResourceStream("Dexerion.SetupXaml"))
            window = (Window)XamlReader.Load(xaml);
        var pages = (Panel)window.FindName("Pages");
        Require(pages != null, "Cannot locate the installer page");
        window.ShowInTaskbar = false;
        window.ShowActivated = false;
        window.WindowStartupLocation = WindowStartupLocation.Manual;
        window.Left = -16000;
        window.Top = -16000;
        var view = new SetupProgress(window, updating);
        pages.Children.Add(view);
        window.Show();
        try
        {
            Pump(80);
            var bar = Field<ProgressBar>(view, "bar");
            var label = Field<TextBlock>(view, "label");
            var phase = Field<TextBlock>(view, "phaseLabel");
            Require(!bar.IsIndeterminate && label.Text == "1%", "Setup did not start at 1%");
            view.Update(new InstallProgress(InstallPhase.Preparing, 50));
            Pump(280);
            Require(!bar.IsIndeterminate && label.Text == "16%", "Incorrect overall preparation progress");
            view.Update(new InstallProgress(InstallPhase.Preparing, 6));
            Pump(280);
            Require(label.Text == "16%", "Known progress moved backward");
            view.Update(new InstallProgress(InstallPhase.WaitingForApproval));
            Pump(280);
            Require(label.Text == "32%" && phase.Text.Contains("Windows approval"), "Elevation is not shown honestly");
            view.Update(new InstallProgress(InstallPhase.Installing));
            Pump(280);
            double start = bar.Value;
            Require(!bar.IsIndeterminate && label.Text.Contains("%") && phase.Text.Contains("estimated"),
                "Applying did not show an estimated overall percentage");
            Pump(1050);
            double later = bar.Value;
            Require(later > start && later < 90, "Applying did not advance within its own range");
            if (!String.IsNullOrEmpty(screenshots))
            {
                var bounds = new Rect(view.RenderSize);
                var drawing = new DrawingVisual();
                using (var dc = drawing.RenderOpen())
                {
                    dc.DrawRectangle((Brush)window.FindResource("Ground"), null, bounds);
                    dc.DrawRectangle(new VisualBrush(view), null, bounds);
                }
                var bitmap = new RenderTargetBitmap((int)Math.Ceiling(bounds.Width), (int)Math.Ceiling(bounds.Height),
                    96, 96, PixelFormats.Pbgra32);
                bitmap.Render(drawing);
                var png = new PngBitmapEncoder();
                png.Frames.Add(BitmapFrame.Create(bitmap));
                using (var output = File.Create(Path.Combine(screenshots, updating ? "update.png" : "setup.png")))
                    png.Save(output);
            }
            view.Update(new InstallProgress(InstallPhase.Verifying, 50));
            Pump(280);
            Require(!bar.IsIndeterminate && label.Text == "94%" && phase.Text.Contains("Verifying"),
                "File verification needs a reserved range");
            view.Update(new InstallProgress(InstallPhase.Installing, 100));
            Pump(280);
            Require(label.Text == "94%", "A stale phase reset the progress");
            view.Update(new InstallProgress(InstallPhase.Verifying, 100));
            Pump(280);
            Require(label.Text == "99%", "Reached 100% before verification succeeded");
            view.Update(new InstallProgress(InstallPhase.Complete));
            Pump(550);
            Require(!bar.IsIndeterminate && label.Text == "100%" && bar.Value == 100, "Verified completion is not 100%");
        }
        finally { window.Close(); }
    }

    private static void Until(Func<bool> condition, string message)
    {
        var deadline = DateTime.UtcNow.AddSeconds(5);
        while (!condition() && DateTime.UtcNow < deadline) Pump(25);
        Require(condition(), message);
    }

    // Use the real Ready stage and Button.Click event with an inert launch
    // callback. Neither the stock installer nor any browser ever runs here.
    private static void VerifyFinish(string mode)
    {
        bool preview = mode == "preview";
        bool failure = mode == "blocked";
        bool retry = mode == "retry";
        bool launchExpected = !preview && mode != "unchecked";
        bool isClosed = false;
        int closeCount = 0, attempts = 0, gated = 0, returned = 0, ui = Thread.CurrentThread.ManagedThreadId;
        var release = new ManualResetEventSlim(false);
        var retryRelease = retry ? new ManualResetEventSlim(false) : null;
        string fakeExe = Path.Combine(Path.GetTempPath(), "Not An Installed Browser.exe");
        var wizard = new Wizard(new SetupEngine(), preview, 0, null, executable =>
        {
            Require(executable == fakeExe, "Finish did not use the verified path");
            Require(Thread.CurrentThread.ManagedThreadId != ui, "Launch ran on the Wizard dispatcher");
            Require(Thread.CurrentThread.GetApartmentState() == ApartmentState.STA, "Shell launch lacks its STA");
            int attempt = Interlocked.Increment(ref attempts);
            try
            {
                var gate = retry && attempt != 1 ? retryRelease : release;
                Require(gate.Wait(4000), "Dispatcher did not respond while launch was delayed");
                Interlocked.Increment(ref gated);
                if (failure || (retry && attempt == 1)) throw new Win32Exception(5);
            }
            finally { Interlocked.Increment(ref returned); }
        });
        var wizardType = typeof(Wizard);
        var stageType = wizardType.GetNestedType("Stage", BindingFlags.NonPublic);
        wizardType.GetField("installedExe", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(wizard, fakeExe);
        var win = wizard.Window;
        win.Closed += delegate { isClosed = true; closeCount++; };
        win.ShowInTaskbar = false;
        win.ShowActivated = false;
        win.WindowStartupLocation = WindowStartupLocation.Manual;
        win.Left = -16000;
        win.Top = -16000;
        win.Show();
        try
        {
            wizardType.GetMethod("Show", BindingFlags.Instance | BindingFlags.NonPublic)
                .Invoke(wizard, new[] { Enum.Parse(stageType, "Ready") });
            var launch = (CheckBox)wizardType.GetField("launch", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(wizard);
            var status = (TextBlock)wizardType.GetField("readyStatus", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(wizard);
            var button = (Button)win.FindName("PrimaryButton");
            Action click = () => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            if (mode == "unchecked") launch.IsChecked = false;
            click();
            if (!launchExpected)
            {
                Require(isClosed && attempts == 0, "No-launch Finish started a program or kept Setup open");
                return;
            }
            Until(() => Volatile.Read(ref attempts) == 1, "Checked Finish did not request exactly one launch");
            Require(!isClosed && !button.IsEnabled && !launch.IsEnabled && status.Text.Contains("Opening"),
                "The Wizard did not show an active launch handoff");
            click(); // Routed automation/key repeat may still raise another event.
            if (retry) click();
            Pump(80); // This must succeed while the fake Shell callback remains blocked.
            Require(Volatile.Read(ref attempts) == 1, "Repeated Finish requested a second launch");
            if (mode == "close-pending") win.Close();
            release.Set();
            if (!failure && !retry)
            {
                Until(() => isClosed && Volatile.Read(ref returned) == 1, "Successful Finish left Setup open");
                if (mode == "close-pending") Pump(40);
                return;
            }
            Until(() => button.IsEnabled, "Launch error did not restore Finish");
            Require(!isClosed && launch.IsEnabled && launch.IsChecked == false && status.Text.Contains("couldn't"),
                "Launch error hid the Start menu fallback or kept launch selected");
            if (!retry)
            {
                click();
                Require(isClosed && Volatile.Read(ref attempts) == 1, "Finishing after a launch error retried without consent");
                return;
            }

            var stage = wizardType.GetField("stage", BindingFlags.Instance | BindingFlags.NonPublic);
            var progress = wizardType.GetField("installProgress", BindingFlags.Instance | BindingFlags.NonPublic);
            Action verifyReady = () => Require((string)button.Content == "_Finish" &&
                Enum.GetName(stageType, stage.GetValue(wizard)) == "Ready" && progress.GetValue(wizard) == null,
                "Launch retry returned to applying files");
            verifyReady();
            Require(Volatile.Read(ref gated) == 1 && Volatile.Read(ref returned) == 1,
                "First launch did not pass its gate and fail as planned before retry");
            launch.IsChecked = true;
            click();
            Until(() => Volatile.Read(ref attempts) == 2, "Explicit retry did not request a new launch");
            Require(!isClosed && !button.IsEnabled && !launch.IsEnabled && status.Text.Contains("Opening"),
                "Explicit retry did not own the pending launch");
            click();
            click();
            Pump(80);
            verifyReady();
            Require(!isClosed && Volatile.Read(ref attempts) == 2 && Volatile.Read(ref returned) == 1,
                "Pending retry closed early or requested another launch");
            retryRelease.Set();
            Until(() => isClosed && Volatile.Read(ref returned) == 2, "Successful retry left Setup open");
            Pump(40);
            verifyReady();
            Require(Volatile.Read(ref gated) == 2, "Both deliberate launch attempts did not pass their gates");
            Require(!win.IsVisible && closeCount == 1 && Volatile.Read(ref attempts) == 2,
                "Late work reopened Setup, closed it twice, or requested another launch");
        }
        finally
        {
            release.Set();
            if (retryRelease != null) retryRelease.Set();
            if (!isClosed) win.Close();
        }
    }

    [STAThread]
    private static void Main(string[] args)
    {
        VerifyBytes();
        VerifyTimeline();
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        string screenshots = args.Length == 0 ? null : args[0];
        VerifyWpf(false, screenshots);
        VerifyWpf(true, screenshots);
        foreach (var mode in new[] {"success", "unchecked", "blocked", "preview", "close-pending", "retry"})
            VerifyFinish(mode);
        app.Shutdown();
        Console.WriteLine("PASS: payload bytes, SHA-256, whole-install timeline, native Setup and Update progress, and six Finish handoff cases");
    }
}
"@ | Set-Content -LiteralPath $driver -Encoding utf8
$assets = Join-Path $PSScriptRoot '..\..\..\code\assets'
$refs = @('PresentationFramework.dll', 'PresentationCore.dll', 'WindowsBase.dll', 'System.Xaml.dll', 'UIAutomationTypes.dll') |
    ForEach-Object {
        $assembly = Join-Path $framework $_
        if (!(Test-Path -LiteralPath $assembly)) { $assembly = Join-Path $framework ('WPF\' + $_) }
        "/reference:$assembly"
    }
& (Join-Path $framework 'csc.exe') /nologo /target:exe /platform:x64 /main:ProgressTest "/out:$exe" @refs (
    '/resource:' + (Join-Path $PSScriptRoot 'Setup.xaml') + ',Dexerion.SetupXaml') (
    '/resource:' + (Join-Path $assets 'dexi-run-right.png') + ',Dexerion.Runner') (
    '/resource:' + (Join-Path $assets 'logo.png') + ',Dexerion.BrandLogo') (
    '/resource:' + $payloadInfo + ',Dexerion.PayloadInfo') (
    Join-Path $PSScriptRoot 'SetupEngine.cs') (Join-Path $PSScriptRoot 'Setup.cs') $driver
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the installer progress tests' }
& $exe $ScreenshotDirectory
if ($LASTEXITCODE -ne 0) { throw 'Installer progress regression test failed' }

param([string]$ScreenshotDirectory)
$ErrorActionPreference = 'Stop'
if ($ScreenshotDirectory) { New-Item -ItemType Directory -Path $ScreenshotDirectory -Force | Out-Null }
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$folder = Join-Path ([System.IO.Path]::GetTempPath()) ('DexerionProgressTest-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $folder | Out-Null
$driver = Join-Path $folder 'ProgressTest.cs'
$exe = Join-Path $folder 'ProgressTest.exe'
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
            var runner = Field<TranslateTransform>(view, "runnerOffset");
            view.Update(new InstallProgress(InstallPhase.Preparing, 20));
            Pump(190);
            Require(!bar.IsIndeterminate && label.Text == "20%", "Incorrect known progress");
            view.Update(new InstallProgress(InstallPhase.Preparing, 6));
            Pump(190);
            Require(label.Text == "20%", "Known progress moved backward");
            view.Update(new InstallProgress(InstallPhase.Installing));
            Pump(280);
            double start = runner.X;
            var segment = Field<Border>(view, "busySegment");
            Require(segment.Background == bar.Foreground && segment.Background != null, "Activity accent is not bound to the track");
            Require(bar.IsIndeterminate && !label.Text.Contains("%"), "Unmeasured installation displays a percent");
            Pump(340);
            double later = runner.X;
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
            Require(SystemParameters.ClientAreaAnimation ? later > start + 8 : Math.Abs(later - start) < 0.001,
                "Runner motion does not match system preference");
            view.Update(new InstallProgress(InstallPhase.Verifying));
            Require(bar.IsIndeterminate && !label.Text.Contains("%"), "Unmeasured verification displays a percent");
            Require(Math.Abs(later - runner.X) < 0.001, "Verification reset runner");
            view.Update(new InstallProgress(InstallPhase.Complete));
            Require(!bar.IsIndeterminate && label.Text == "100%" && bar.Value == 100, "Verified completion is not 100%");
        }
        finally { window.Close(); }
    }

    [STAThread]
    private static void Main(string[] args)
    {
        VerifyBytes();
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        string screenshots = args.Length == 0 ? null : args[0];
        VerifyWpf(false, screenshots);
        VerifyWpf(true, screenshots);
        app.Shutdown();
        Console.WriteLine("PASS: payload bytes, SHA-256, measured progress, and native Setup + Update activity states");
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
    Join-Path $PSScriptRoot 'SetupEngine.cs') (Join-Path $PSScriptRoot 'Setup.cs') $driver
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the installer progress tests' }
& $exe $ScreenshotDirectory
if ($LASTEXITCODE -ne 0) { throw 'Installer progress regression test failed' }

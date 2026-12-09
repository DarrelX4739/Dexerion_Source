using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Media.Animation;
using System.Windows.Threading;

internal static class Setup
{
    [STAThread]
    private static int Main(string[] args)
    {
        var engine = new SetupEngine();
        bool previewFlag = args.Length == 1 && args[0] == "--preview";
        bool preview = previewFlag || !engine.HasPayload;
        bool updating = args.Length > 0 && args[0] == "--update";
        int parent = 0;
        if (updating && (!engine.HasPayload || args.Length != 3 || !Int32.TryParse(args[1], out parent) || parent < 1))
            return 2;
        if (args.Length > 0 && !previewFlag && !updating)
        {
            // Keep the raw NSIS command tail, including its unquoted, last /D= value.
            try { return engine.Forward(ArgumentTail(Environment.CommandLine)); }
            catch (Exception exception) { Console.Error.WriteLine(exception.Message); return 1; }
        }
        bool first;
        using (var mutex = new Mutex(true, @"Local\Dexerion.BrandedSetup", out first))
        {
            if (!first) return 1;
            var app = new Application();
            return app.Run(new Wizard(engine, preview, parent, updating ? args[2] : null).Window);
        }
    }

    internal static string ArgumentTail(string commandLine)
    {
        var line = commandLine.TrimStart(' ', '\t');
        if (line.Length == 0) return "";
        int index = line[0] == '"' ? line.IndexOf('"', 1) + 1 : line.IndexOfAny(new[] { ' ', '\t' });
        return index > 0 ? line.Substring(index).TrimStart(' ', '\t') : "";
    }
}

internal sealed class Wizard
{
    private enum Stage { Welcome, Options, Browse, Installing, Ready, Error }
    private readonly SetupEngine engine;
    private readonly bool preview;
    private readonly string updateExe;
    private readonly Window window;
    private readonly StackPanel pages;
    private readonly BitmapSource brandLogo;
    private readonly Button primary, back, cancel, close, minimize;
    private readonly ScrollViewer scroller;
    private Stage stage;
    private bool allUsers;
    private string path, shownDefault, browsePath, installedExe;
    private TextBox location;
    private TextBlock status, readyStatus;
    private ListBox folders;
    private CheckBox launch;
    private SetupProgress installProgress;

    internal Window Window { get { return window; } }

    internal Wizard(SetupEngine engine, bool preview, int parent, string updateExe)
    {
        this.engine = engine;
        this.preview = preview;
        this.updateExe = updateExe;
        var assembly = typeof(Wizard).Assembly;
        using (var source = assembly.GetManifestResourceStream("Dexerion.SetupXaml"))
            window = (Window)XamlReader.Load(source);
        using (var source = assembly.GetManifestResourceStream("Dexerion.BrandLogo"))
        {
            var image = new BitmapImage();
            image.BeginInit();
            image.CacheOption = BitmapCacheOption.OnLoad;
            image.StreamSource = source;
            image.EndInit();
            image.Freeze();
            brandLogo = image;
            Element<Image>("Logo").Source = brandLogo;
            window.Icon = image;
        }
        window.Width = Math.Min(window.Width, SystemParameters.WorkArea.Width);
        window.Height = Math.Min(window.Height, SystemParameters.WorkArea.Height);
        pages = Element<StackPanel>("Pages");
        scroller = Element<ScrollViewer>("PageScroll");
        primary = Element<Button>("PrimaryButton");
        back = Element<Button>("BackButton");
        cancel = Element<Button>("CancelButton");
        close = Element<Button>("CloseButton");
        minimize = Element<Button>("MinimizeButton");
        Element<TextBlock>("PreviewMode").Visibility = preview ? Visibility.Visible : Visibility.Collapsed;

        allUsers = engine.DefaultAllUsers;
        shownDefault = path = engine.Destination(allUsers);
        primary.Click += Advance;
        back.Click += delegate { GoBack(); };
        cancel.Click += delegate { window.Close(); };
        close.Click += delegate { window.Close(); };
        minimize.Click += delegate { window.WindowState = WindowState.Minimized; };
        window.Closing += delegate(object sender, CancelEventArgs e) { if (stage == Stage.Installing) e.Cancel = true; };
        window.PreviewKeyDown += delegate(object sender, KeyEventArgs e)
        {
            if (e.Key != Key.Escape) return;
            e.Handled = true;
            if (stage == Stage.Browse) GoBack();
            else if (stage != Stage.Installing) window.Close();
        };
        Element<Border>("Titlebar").MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e)
        {
            if (e.ButtonState == MouseButtonState.Pressed) window.DragMove();
        };
        if (updateExe == null) Show(Stage.Welcome);
        else
        {
            window.Title = "Dexerion Update";
            Element<TextBlock>("SetupLabel").Text = "Update";
            Show(Stage.Installing);
            bool updateStarted = false;
            window.ContentRendered += async delegate
            {
                if (updateStarted) return;
                updateStarted = true;
                try
                {
                    var progress = CaptureProgress();
                    string executable = await Task.Run(() => engine.UpdateInstalled(updateExe, parent, progress));
                    Process.Start(new ProcessStartInfo(executable) { UseShellExecute = false,
                        WorkingDirectory = Path.GetDirectoryName(executable) });
                    stage = Stage.Ready;
                    window.Close();
                }
                catch (Exception error)
                {
                    Show(Stage.Error);
                    back.Visibility = Visibility.Collapsed;
                    primary.Content = "_Close";
                    Lead("Dexerion could not finish the update", error.Message, 31);
                }
            };
        }
    }

    private T Element<T>(string name) where T : class { return (T)window.FindName(name); }

    private Brush BrushFor(string name)
    {
        return (Brush)window.FindResource(name);
    }

    private TextBlock Text(string value, int size, string brush, bool bold)
    {
        return new TextBlock
        {
            Text = value, TextWrapping = TextWrapping.Wrap, FontSize = size,
            FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal,
            Foreground = BrushFor(brush), Margin = new Thickness(0, 0, 0, 9),
            LineHeight = Math.Max(size + 5, size * 1.25)
        };
    }

    private void Lead(string title, string note, int size = 34, Panel destination = null)
    {
        var container = destination ?? pages;
        var heading = Text(title, size, "Ink", true);
        heading.Margin = new Thickness(0, 0, 0, 5);
        container.Children.Add(heading);
        var description = Text(note, 14, "Muted", false);
        description.MaxWidth = 470;
        description.HorizontalAlignment = HorizontalAlignment.Left;
        description.Margin = new Thickness(0, 0, 0, 19);
        container.Children.Add(description);
    }

    private void StepLabel(string caption, Panel destination = null)
    {
        var label = Text(caption, 12, "Muted", true);
        label.Margin = new Thickness(0, 0, 0, 6);
        (destination ?? pages).Children.Add(label);
    }

    private void InstallNote(Panel destination, string text)
    {
        var hint = Text(text, 13, "Ink", false);
        hint.MaxWidth = 400;
        destination.Children.Add(new Border
        {
            Background = BrushFor("Panel"), BorderBrush = BrushFor("Line"),
            BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(7),
            Padding = new Thickness(12, 9, 12, 9), Child = hint,
            HorizontalAlignment = HorizontalAlignment.Left
        });
    }

    private void Welcome()
    {
        var lockup = new DockPanel { LastChildFill = true };
        var mark = new Image
        {
            Source = brandLogo, Width = 124, Height = 124, Stretch = Stretch.Uniform,
            Margin = new Thickness(0, 0, 27, 0), VerticalAlignment = VerticalAlignment.Top
        };
        AutomationProperties.SetName(mark, "Dexerion logo");
        DockPanel.SetDock(mark, Dock.Left);
        lockup.Children.Add(mark);

        var intro = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        StepLabel("Step 1 of 2  ·  Welcome", intro);
        Lead("Install Dexerion",
            preview ? "Walk through Setup without installing Dexerion or changing this PC."
            : "A focused desktop browser for your tabs, tasks and projects.", 43, intro);
        InstallNote(intro, preview
            ? "Preview only. You can try the same steps without changing your apps or files."
            : "Next, review the install folder and who can use it. Setup keeps your existing Dexerion profile.");
        lockup.Children.Add(intro);
        pages.Children.Add(lockup);
    }

    private void Show(Stage next)
    {
        stage = next;
        pages.Children.Clear();
        installProgress = null;
        scroller.ScrollToTop();
        pages.Margin = new Thickness(0, next == Stage.Welcome ? 65 : next == Stage.Installing || next == Stage.Ready ? 41 : 0, 10, 0);
        primary.Tag = next == Stage.Ready ? "finish" : next == Stage.Error ? "back" : null;
        primary.IsEnabled = true;
        primary.Visibility = next == Stage.Installing ? Visibility.Collapsed : Visibility.Visible;
        primary.IsDefault = next != Stage.Installing;
        back.Visibility = next == Stage.Options || next == Stage.Browse || next == Stage.Error
            ? Visibility.Visible : Visibility.Collapsed;
        close.IsEnabled = next != Stage.Installing;
        cancel.Visibility = next == Stage.Installing || next == Stage.Ready ? Visibility.Collapsed : Visibility.Visible;
        switch (next)
        {
            case Stage.Welcome:
                Welcome();
                primary.Content = "_Continue";
                primary.Focus();
                break;
            case Stage.Options:
                Options();
                break;
            case Stage.Browse:
                Browse();
                break;
            case Stage.Installing:
                StepLabel(updateExe == null ? "Setup in progress" : "Update in progress");
                Lead(updateExe == null ? "Installing Dexerion" : "Updating Dexerion", updateExe == null ?
                    "Keep this window open until Setup finishes." : "Keep this window open. Your browser will reopen automatically.");
                installProgress = new SetupProgress(window, updateExe != null);
                pages.Children.Add(installProgress);
                break;
            case Stage.Ready:
                StepLabel("Complete");
                Lead(preview ? "Preview complete" : "Dexerion is installed",
                    preview ? "Nothing was installed or changed on this PC."
                      : "Finish to open Dexerion now, or find it later in the Start menu.");
                launch = new CheckBox { Content = "_Launch Dexerion", IsChecked = !preview, IsEnabled = !preview,
                    Style = (Style)window.FindResource("Toggle") };
                pages.Children.Add(launch);
                readyStatus = Text("", 13, "Muted", false);
                AutomationProperties.SetLiveSetting(readyStatus, AutomationLiveSetting.Polite);
                pages.Children.Add(readyStatus);
                primary.Content = "_Finish";
                primary.Focus();
                break;
            case Stage.Error:
                break;
        }
    }

    private IProgress<InstallProgress> CaptureProgress()
    {
        var active = installProgress;
        return new Progress<InstallProgress>(value =>
        {
            if (active != null && stage == Stage.Installing && ReferenceEquals(active, installProgress))
                active.Update(value);
        });
    }

    private Button SmallButton(string label, string icon)
    {
        var content = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        var glyph = new System.Windows.Shapes.Path
        {
            Data = (Geometry)window.FindResource(icon), Stroke = BrushFor("Muted"), StrokeThickness = 1.3,
            StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, StrokeLineJoin = PenLineJoin.Round,
            Width = 13, Height = 12, Stretch = Stretch.Uniform, Margin = new Thickness(0, 0, 7, 0),
            VerticalAlignment = VerticalAlignment.Center
        };
        content.Children.Add(glyph);
        content.Children.Add(new AccessText { Text = label, VerticalAlignment = VerticalAlignment.Center });
        var button = new Button { Content = content, Style = (Style)window.FindResource("Btn") };
        AutomationProperties.SetName(button, label.Replace("_", ""));
        return button;
    }

    private void ShowInstalledError(string message)
    {
        Show(Stage.Error);
        primary.Content = "_Back to options";
        Lead("Installation could not be verified", message, 31);
        primary.Focus();
    }

    private void Options()
    {
        StepLabel("Step 2 of 2  ·  Review");
        Lead("Install options", "Review who can use Dexerion and where Setup puts it. Installation starts only when you choose Install.");
        var scopeRow = new StackPanel { Margin = new Thickness(0, 0, 0, 17) };
        RadioButton user = Choice("Just _me", !allUsers), machine = Choice("_Everyone on this PC", allUsers);
        machine.IsEnabled = engine.CanInstallForAll;
        scopeRow.Children.Add(user);
        scopeRow.Children.Add(machine);
        pages.Children.Add(scopeRow);

        var targetRow = new DockPanel();
        var browse = SmallButton("_Browse", "FolderGlyph");
        browse.Background = BrushFor("Hover");
        var browseSlot = new Border { Margin = new Thickness(3, 1, 1, 1), Child = browse };
        DockPanel.SetDock(browseSlot, Dock.Right);
        targetRow.Children.Add(browseSlot);
        location = new TextBox { Text = path, Style = (Style)window.FindResource("TextEntry") };
        AutomationProperties.SetName(location, "Installation folder");
        targetRow.Children.Add(location);
        pages.Children.Add(Text("Installation folder", 13, "Ink", true));
        pages.Children.Add(new Border
        {
            Background = BrushFor("Panel"), BorderBrush = BrushFor("Line"),
            BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(4),
            Margin = new Thickness(0, 0, 0, 7), Child = targetRow
        });

        status = Text(allUsers ? "Windows may ask for administrator approval." : "No administrator approval is needed.", 13, "Muted", false);
        AutomationProperties.SetLiveSetting(status, AutomationLiveSetting.Polite);
        pages.Children.Add(status);
        user.Checked += delegate { SetScope(false); };
        machine.Checked += delegate { SetScope(true); };
        browse.Click += delegate
        {
            path = location.Text;
            browsePath = NearestFolder(path);
            Show(Stage.Browse);
        };
        primary.Content = preview ? "_Preview install" : "_Install Dexerion";
        primary.Focus();
    }

    private RadioButton Choice(string label, bool selected)
    {
        return new RadioButton
        {
            Content = label, IsChecked = selected, GroupName = "InstallScope",
            Style = (Style)window.FindResource("Choice")
        };
    }

    private void SetScope(bool machine)
    {
        if (allUsers == machine) return;
        allUsers = machine;
        shownDefault = path = engine.Destination(machine);
        location.Text = path;
        status.Text = machine ? "Windows may ask for administrator approval." : "No administrator approval is needed.";
    }

    private static string NearestFolder(string input)
    {
        try
        {
            string current = Path.GetFullPath(input);
            while (!String.IsNullOrEmpty(current) && !Directory.Exists(current))
                current = Path.GetDirectoryName(current);
            if (!String.IsNullOrEmpty(current)) return current;
        }
        catch (Exception exception)
        {
            if (!(exception is ArgumentException || exception is IOException ||
                exception is NotSupportedException || exception is UnauthorizedAccessException)) throw;
        }
        return Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    }

    private void Browse()
    {
        Lead("Choose a folder", "Open a folder, go up a level, or enter a path in Install options.");
        var row = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
        var up = SmallButton("_Up one level", "ArrowUp");
        up.Height = 34;
        DockPanel.SetDock(up, Dock.Right);
        row.Children.Add(up);
        var directory = Text(String.IsNullOrEmpty(browsePath) ? "This PC" : browsePath, 13, "Ink", true);
        directory.Margin = new Thickness(0, 0, 12, 0);
        directory.VerticalAlignment = VerticalAlignment.Center;
        row.Children.Add(directory);
        pages.Children.Add(row);
        up.IsEnabled = !String.IsNullOrEmpty(browsePath);
        up.Click += delegate
        {
            var parent = Directory.GetParent(browsePath);
            browsePath = parent == null ? "" : parent.FullName;
            Show(Stage.Browse);
        };

        string[] targets;
        string failure = null;
        try
        {
            targets = String.IsNullOrEmpty(browsePath)
                ? DriveInfo.GetDrives().Where(d => d.IsReady).Select(d => d.Name).ToArray()
                : Directory.GetDirectories(browsePath).OrderBy(p => p, StringComparer.CurrentCultureIgnoreCase).ToArray();
        }
        catch (Exception exception)
        {
            if (!(exception is IOException || exception is UnauthorizedAccessException)) throw;
            targets = new string[0];
            failure = "Setup could not list this folder.";
        }
        folders = new ListBox { Height = 164, BorderThickness = new Thickness(0), Background = BrushFor("Panel"),
            Foreground = BrushFor("Ink") };
        AutomationProperties.SetName(folders, "Folders");
        foreach (var target in targets)
        {
            string label = Path.GetFileName(target.TrimEnd('\\'));
            var item = new ListBoxItem { Content = String.IsNullOrEmpty(label) || label.EndsWith(":") ? target : label,
                Tag = target, Style = (Style)window.FindResource("FolderItem") };
            folders.Items.Add(item);
        }
        folders.MouseDoubleClick += delegate { OpenSelected(); };
        folders.PreviewKeyDown += delegate(object sender, KeyEventArgs e)
        {
            if (e.Key == Key.Enter) { e.Handled = true; OpenSelected(); }
        };
        pages.Children.Add(folders);
        if (failure != null) pages.Children.Add(Text(failure, 13, "Accent", false));
        primary.Content = "_Use this folder";
        primary.IsEnabled = !String.IsNullOrEmpty(browsePath);
        up.Focus();
    }

    private void OpenSelected()
    {
        var item = folders.SelectedItem as ListBoxItem;
        if (item == null) return;
        browsePath = (string)item.Tag;
        Show(Stage.Browse);
        folders.Focus();
    }

    private void GoBack()
    {
        if (stage == Stage.Options) { path = location.Text; Show(Stage.Welcome); }
        else if (stage == Stage.Browse || stage == Stage.Error) { primary.IsEnabled = true; Show(Stage.Options); }
    }

    private async void Advance(object sender, RoutedEventArgs e)
    {
        switch (stage)
        {
            case Stage.Welcome:
                Show(Stage.Options);
                return;
            case Stage.Browse:
                path = browsePath;
                primary.IsEnabled = true;
                Show(Stage.Options);
                return;
            case Stage.Ready:
                try
                {
                    if (!preview && launch.IsChecked == true)
                        Process.Start(new ProcessStartInfo(installedExe) { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(installedExe) });
                    window.Close();
                }
                catch (Exception exception)
                {
                    if (!(exception is IOException || exception is Win32Exception)) throw;
                    readyStatus.Text = "Dexerion is installed but couldn't be opened. Open it from the Start menu.";
                    launch.IsChecked = false;
                }
                return;
            case Stage.Error:
                if (updateExe != null) { window.Close(); return; }
                Show(Stage.Options);
                return;
            case Stage.Options:
                break;
            default:
                return;
        }

        path = location.Text;
        string target;
        try
        {
            target = engine.NormalizeDestination(path, shownDefault);
            if (!preview && engine.AppIsRunning())
                throw new InvalidOperationException("Close all Dexerion windows, then try again.");
        }
        catch (Exception exception)
        {
            if (!(exception is ArgumentException || exception is IOException || exception is NotSupportedException ||
                exception is UnauthorizedAccessException || exception is InvalidOperationException)) throw;
            status.Text = exception.Message;
            return;
        }
        // Show the exact destination and let the user confirm if a parent path was expanded.
        if (!SetupEngine.SamePath(path, target))
        {
            location.Text = path = target;
            status.Text = "Dexerion will use the app folder shown above. Select Install again to confirm.";
            return;
        }
        Show(Stage.Installing);
        try
        {
            var progress = CaptureProgress();
            if (preview)
            {
                for (int percent = 0; percent < 100; percent += 2)
                {
                    progress.Report(new InstallProgress(InstallPhase.Preparing, percent));
                    await Task.Delay(20);
                }
                progress.Report(new InstallProgress(InstallPhase.Installing));
                await Task.Delay(4600);
                progress.Report(new InstallProgress(InstallPhase.Verifying));
                await Task.Delay(1100);
                installProgress.Update(new InstallProgress(InstallPhase.Complete));
            }
            else installedExe = await Task.Run(() => engine.Install(allUsers, target, shownDefault, progress));
            Show(Stage.Ready);
        }
        catch (Exception exception)
        {
            ShowInstalledError(exception.Message);
        }
    }
}


internal sealed class SetupProgress : Grid
{
    private const double SpriteSize = 48;
    private const int MotionMilliseconds = 140;
    private static readonly DependencyProperty PaintedValueProperty = DependencyProperty.Register(
        "PaintedValue", typeof(double), typeof(SetupProgress),
        new PropertyMetadata(0.0, (owner, args) => ((SetupProgress)owner).Paint((double)args.NewValue)));
    private readonly TranslateTransform runnerOffset = new TranslateTransform();
    private readonly Canvas lane = new Canvas();
    private readonly Image runner = new Image { Width = SpriteSize, Height = SpriteSize, IsHitTestVisible = false };
    private readonly ProgressBar bar;
    private readonly TextBlock label, phaseLabel;
    private readonly Border busySegment = new Border { Width = 64, Height = 6, CornerRadius = new CornerRadius(3) };
    private readonly TranslateTransform segmentOffset = new TranslateTransform();
    private readonly BitmapSource[] frames = new BitmapSource[7];
    private readonly DispatcherTimer timer = new DispatcherTimer(DispatcherPriority.Background);
    private InstallPhase phase = InstallPhase.GettingReady;
    private int value, frame, shownPercent = -1;
    private bool Busy { get { return phase != InstallPhase.Preparing && phase != InstallPhase.Complete; } }

    internal SetupProgress(Window window, bool updating)
    {
        Margin = new Thickness(0, 16, 0, 0);
        Height = 79;
        RowDefinitions.Add(new RowDefinition { Height = new GridLength(23) });
        RowDefinitions.Add(new RowDefinition());
        ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(49) });
        ColumnDefinitions.Add(new ColumnDefinition());
        phaseLabel = new TextBlock { FontSize = 13, FontWeight = FontWeights.SemiBold };
        phaseLabel.SetResourceReference(TextBlock.ForegroundProperty, "Muted");
        AutomationProperties.SetLiveSetting(phaseLabel, AutomationLiveSetting.Polite);
        SetColumnSpan(phaseLabel, 2);
        Children.Add(phaseLabel);
        var track = new Grid { ClipToBounds = true };
        SetRow(track, 1);
        SetColumn(track, 1);
        Children.Add(track);
        bar = new ProgressBar { Maximum = 100, VerticalAlignment = VerticalAlignment.Bottom,
            Margin = new Thickness(0, 0, 0, 5),
            Style = (Style)window.FindResource("InstallationProgress") };
        if (SystemParameters.HighContrast)
        {
            bar.Background = SystemColors.WindowTextBrush;
            bar.Foreground = SystemColors.HighlightBrush;
        }
        track.Children.Add(bar);
        busySegment.SetBinding(Border.BackgroundProperty, new Binding("Foreground") { Source = bar });
        busySegment.Margin = bar.Margin;
        busySegment.HorizontalAlignment = HorizontalAlignment.Left;
        busySegment.VerticalAlignment = VerticalAlignment.Bottom;
        busySegment.RenderTransform = segmentOffset;
        busySegment.IsHitTestVisible = false;
        track.Children.Add(busySegment);
        track.Children.Add(lane);
        lane.IsHitTestVisible = false;
        lane.ClipToBounds = true;
        lane.Children.Add(runner);
        Canvas.SetBottom(runner, 9);
        runner.RenderTransform = runnerOffset;
        RenderOptions.SetBitmapScalingMode(runner, BitmapScalingMode.NearestNeighbor);

        label = new TextBlock { FontSize = 13, FontWeight = FontWeights.SemiBold,
            TextAlignment = TextAlignment.Left, VerticalAlignment = VerticalAlignment.Bottom,
            Margin = new Thickness(0, 0, 12, 0) };
        SetRow(label, 1);
        Children.Add(label);

        using (var stream = typeof(SetupProgress).Assembly.GetManifestResourceStream("Dexerion.Runner"))
        {
            var atlas = BitmapFrame.Create(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
            for (int i = 0; i < frames.Length; i++)
            {
                var pose = new CroppedBitmap(atlas, new Int32Rect(i * 48, 0, 48, 48));
                pose.Freeze();
                frames[i] = pose;
            }
        }
        runner.Source = frames[0];
        lane.SizeChanged += delegate { Paint((double)GetValue(PaintedValueProperty)); };
        timer.Interval = TimeSpan.FromMilliseconds(80);
        timer.Tick += delegate
        {
            if (!SystemParameters.ClientAreaAnimation || phase == InstallPhase.Complete) { timer.Stop(); return; }
            frame = (frame + 1) % frames.Length;
            runner.Source = frames[frame];
        };
        Loaded += delegate { RefreshMotion(); };
        Unloaded += delegate { timer.Stop(); BeginAnimation(PaintedValueProperty, null); };
        ApplyPhase();
        AutomationProperties.SetName(bar, updating ? "Update progress" : "Installation progress");
    }

    internal void Update(InstallProgress progress)
    {
        if (phase != progress.Phase)
        {
            bool wasBusy = Busy;
            phase = progress.Phase;
            value = phase == InstallPhase.Complete ? 100 : 0;
            ApplyPhase();
            // A change of caption must not reset the runner mid-stride.
            if (wasBusy != Busy) RefreshMotion();
        }
        if (phase != InstallPhase.Preparing) return;
        int next = Math.Max(value, Math.Min(99, progress.Percent));
        if (next == value) return;
        var from = (double)GetValue(PaintedValueProperty);
        value = next;
        SetValue(PaintedValueProperty, (double)value);
        var animation = SystemParameters.ClientAreaAnimation && IsLoaded
            ? new DoubleAnimation(from, value, TimeSpan.FromMilliseconds(MotionMilliseconds)) {
                FillBehavior = FillBehavior.Stop
            } : null;
        BeginAnimation(PaintedValueProperty, animation, HandoffBehavior.SnapshotAndReplace);
    }

    private void ApplyPhase()
    {
        string next;
        switch (phase)
        {
            case InstallPhase.Preparing: next = "Preparing package"; break;
            case InstallPhase.Installing: next = "Applying Dexerion files"; break;
            case InstallPhase.Verifying: next = "Verifying installation"; break;
            case InstallPhase.Complete: next = "Verified"; break;
            default: next = "Getting ready"; break;
        }
        phaseLabel.Text = next;
        var peer = System.Windows.Automation.Peers.UIElementAutomationPeer.FromElement(phaseLabel);
        if (peer != null) peer.RaiseAutomationEvent(System.Windows.Automation.Peers.AutomationEvents.LiveRegionChanged);
        bar.IsIndeterminate = Busy;
        busySegment.Visibility = Busy ? Visibility.Visible : Visibility.Collapsed;
        label.Text = Busy ? "…" : "";
        shownPercent = -1;
    }

    private void RefreshMotion()
    {
        bool animate = SystemParameters.ClientAreaAnimation && IsLoaded;
        BeginAnimation(PaintedValueProperty, null);
        double baseline = Busy ? 50.0 : value;
        SetValue(PaintedValueProperty, baseline);
        Paint(baseline);
        if (Busy && animate)
        {
            BeginAnimation(PaintedValueProperty, new DoubleAnimation(0, 100, TimeSpan.FromMilliseconds(2400)) {
                RepeatBehavior = RepeatBehavior.Forever
            });
        }
        if (animate && phase != InstallPhase.Complete) timer.Start();
        else timer.Stop();
    }

    private void Paint(double painted)
    {
        double width = lane.ActualWidth;
        if (Busy)
        {
            // No ETA or percentage is available from the silent installer. The
            // moving segment is activity, not a partially filled progress bar.
            double travel = painted / 100.0;
            double leadingEdge = travel * (width + busySegment.Width);
            segmentOffset.X = leadingEdge - busySegment.Width;
            runnerOffset.X = leadingEdge - SpriteSize / 2;
            runner.Opacity = busySegment.Opacity = Math.Max(0, Math.Min(1, 8 * Math.Min(travel, 1 - travel)));
            return;
        }
        runner.Opacity = 1;
        bar.Value = painted;
        int percent = (int)Math.Floor(painted);
        if (percent != shownPercent)
        {
            shownPercent = percent;
            label.Text = percent.ToString(System.Globalization.CultureInfo.InvariantCulture) + "%";
        }
        runnerOffset.X = Math.Max(0, Math.Min(width - SpriteSize, width * painted / 100.0 - SpriteSize / 2));
    }
}

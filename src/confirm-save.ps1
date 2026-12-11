param([Parameter(Mandatory = $true)][int]$BrowserProcessId)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationTypes, UIAutomationClient
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class BraveFileDialogs {
    delegate bool EnumProc(IntPtr window, IntPtr unused);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc visit, IntPtr unused);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr control);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr control);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string path, IntPtr file, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int LoadString(IntPtr module, uint id, StringBuilder text, int size);
    [DllImport("kernel32.dll")] static extern bool FreeLibrary(IntPtr module);

    // Brave's file-picker utility owns the dialog. Its root owner is the browser window.
    public static IntPtr[] OwnedBy(int browserPid) {
        var result = new List<IntPtr>();
        EnumWindows((window, unused) => {
            uint owner;
            GetWindowThreadProcessId(GetAncestor(window, 3), out owner);
            if (owner == browserPid && IsWindowVisible(window)) {
                var cls = new StringBuilder(48);
                GetClassName(window, cls, cls.Capacity);
                if (cls.ToString() == "#32770") result.Add(window);
            }
            return true;
        }, IntPtr.Zero);
        return result.ToArray();
    }

    public static string CommonDialogText(uint id) {
        var module = LoadLibraryEx(Path.Combine(Environment.SystemDirectory, "comdlg32.dll"), IntPtr.Zero, 2);
        var text = new StringBuilder(160);
        try { LoadString(module, id, text, text.Capacity); }
        finally { if (module != IntPtr.Zero) FreeLibrary(module); }
        return text.ToString().Replace("&", "");
    }

    public static void Save(IntPtr dialog, IntPtr button) {
        if (button != IntPtr.Zero && GetAncestor(button, 2) == dialog &&
            GetDlgCtrlID(button) == 1 && IsWindowEnabled(button)) {
            // Send the standard IDOK / BN_CLICKED notification to this button's parent.
            PostMessage(GetParent(button), 0x0111, new IntPtr(1), button);
        }
    }
}
'@

$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]::Descendants
$condition = [System.Windows.Automation.PropertyCondition]
$fileHost = $condition::new($element::AutomationIdProperty, 'FileNameControlHost')
$fileEdit = [System.Windows.Automation.AndCondition]::new(
    $condition::new($element::AutomationIdProperty, '1001'),
    $condition::new($element::ClassNameProperty, 'Edit'))
$okButton = [System.Windows.Automation.AndCondition]::new(
    $condition::new($element::AutomationIdProperty, '1'),
    $condition::new($element::ClassNameProperty, 'Button'))
$save = [BraveFileDialogs]::CommonDialogText(369)
$saveAs = [BraveFileDialogs]::CommonDialogText(385)
$previous = @([BraveFileDialogs]::OwnedBy($BrowserProcessId))
[Console]::WriteLine('READY')

$line = [Console]::ReadLine()
if (!$line) { return }
$request = ConvertFrom-Json -InputObject $line
$stem = [regex]::Escape([IO.Path]::GetFileNameWithoutExtension($request.filename))
$extension = [regex]::Escape([IO.Path]::GetExtension($request.filename))
# Explorer can hide the extension and Brave can append a conflict number.
$namePattern = '^' + $stem + '(?: \([1-9]\d*\))?(?:' + $extension + ')?$'
$hostPattern = '(?<![\w.:-])(?:' + (($request.hosts | ForEach-Object { [regex]::Escape($_) }) -join '|') + ')(?![\w.:-])'
$deadline = [DateTime]::UtcNow.AddSeconds(30)
while ([DateTime]::UtcNow -lt $deadline) {
    $buttons = @(
        foreach ($handle in [BraveFileDialogs]::OwnedBy($BrowserProcessId)) {
            if ($handle -in $previous) { continue }
            try {
                $dialog = $element::FromHandle($handle)
                $caption = $dialog.Current.Name
                # A popup that starts a download before its first page loads
                # can have Brave's generic caption instead of a site name.
                if ($caption -ne $saveAs -and $caption -ne 'This page wants to save' -and $caption -notmatch $hostPattern) { continue }
                $hostControl = $dialog.FindFirst($scope, $fileHost)
                if (!$hostControl) { continue }
                # The system exposes the Win32 edit and its host as separate
                # accessibility elements on some Windows versions.
                $edit = $dialog.FindFirst($scope, $fileEdit)
                if (!$edit) { continue }
                $valuePattern = $null
                $name = $edit.Current.Name
                if ($edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern) -and $valuePattern.Current.Value) {
                    $name = $valuePattern.Current.Value
                }
                if ($name -notmatch $namePattern) { continue }
                $button = $dialog.FindFirst($scope, $okButton)
                if ($button -and $button.Current.IsEnabled -and $button.Current.Name.Replace('&', '') -eq $save) {
                    [pscustomobject]@{ Window = $handle; Button = [IntPtr]::new($button.Current.NativeWindowHandle) }
                }
            } catch [System.Windows.Automation.ElementNotAvailableException] {}
        }
    )
    if ($buttons.Count -gt 1) { return }
    if ($buttons.Count -eq 1) {
        [BraveFileDialogs]::Save($buttons[0].Window, $buttons[0].Button)
        return
    }
    Start-Sleep -Milliseconds 180
}

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export interface Alarm { stop(): Promise<void> }
export type AlarmOptions = { text: string; volume: number; seconds: number };

// Text reaches these scripts through environment variables, so it is never run as code.
// If MAYDAY_STEPS names a file, the script writes its steps there, so a test can follow it.
// Each script also stops by itself when the relay is gone or the time is up, and puts the old volume back.
const WINDOWS = `
$ErrorActionPreference='Continue'
function Step($s) { if ($env:MAYDAY_STEPS) { try { [IO.File]::AppendAllText($env:MAYDAY_STEPS, "$(Get-Date -Format o) $s\`n") } catch {} } }
Step 'begin'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IVol { int a(); int b(); int c(); int d(); int SetScalar(float l, ref Guid g); int e(); int GetScalar(out float l);
  int f(); int g(); int h(); int i(); int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid g); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDev { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IEnum { int a(); int GetDefault(int flow, int role, out IDev d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Enumerator {}
public static class Vol {
  static Guid none = Guid.Empty;
  static IVol Get() { IDev d; Marshal.ThrowExceptionForHR(((IEnum)(new Enumerator())).GetDefault(0, 1, out d));
    Guid id = typeof(IVol).GUID; object o; Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, IntPtr.Zero, out o)); return (IVol)o; }
  public static float Level { get { float l; Get().GetScalar(out l); return l; } set { Get().SetScalar(value, ref none); } }
  public static bool Mute { get { bool m; Get().GetMute(out m); return m; } set { Get().SetMute(value, ref none); } }
}
'@
$voice=$null; try { Add-Type -AssemblyName System.Speech; $voice=New-Object System.Speech.Synthesis.SpeechSynthesizer } catch {}
Step 'speech ready'
$want=[single]([int]$env:MAYDAY_VOLUME/100)
$old=$null; try { $old=[Vol]::Level; $oldMute=[Vol]::Mute } catch {}
$end=(Get-Date).AddSeconds([double]$env:MAYDAY_SECONDS)
function Go { (Get-Date) -lt $end -and -not (Test-Path -LiteralPath $env:MAYDAY_STOP) -and (Get-Process -Id $env:MAYDAY_PARENT -ErrorAction SilentlyContinue) }
try {
  Step 'running'
  while (Go) {
    try { [Vol]::Mute=$false; [Vol]::Level=$want } catch {}
    try { if ($want -gt 0) { for ($i=0; $i -lt 5 -and (Go); $i++) { [Console]::Beep(1900,220); [Console]::Beep(1250,220) } } } catch {}
    try {
      $said=$voice.SpeakAsync($env:MAYDAY_TEXT)
      while (-not $said.IsCompleted -and (Go)) { Start-Sleep -Milliseconds 100 }
      if (-not $said.IsCompleted) { $voice.SpeakAsyncCancelAll() }
    } catch {}
    for ($i=0; $i -lt 15 -and (Go); $i++) { Start-Sleep -Milliseconds 100 }
  }
  Step 'stopping'
} finally { if ($null -ne $old) { [Vol]::Level=$old; [Vol]::Mute=$oldMute }; Step 'volume restored' }
`;

const LOOP = `
end=$(( $(date +%s) + $MAYDAY_SECONDS ))
go() { [ "$(date +%s)" -lt "$end" ] && [ ! -e "$MAYDAY_STOP" ] && kill -0 "$MAYDAY_PARENT" 2>/dev/null; }
step() { [ -z "$MAYDAY_STEPS" ] || echo "$(date) $1" >> "$MAYDAY_STEPS"; }
trap 'step stopping; restore; step "volume restored"' EXIT
trap 'exit 0' TERM INT
step running
while go; do loud; siren; go && speak; sleep 1; done
`;
const MAC = `
old=$(osascript -e 'output volume of (get volume settings)' 2>/dev/null)
muted=$(osascript -e 'output muted of (get volume settings)' 2>/dev/null)
loud() { osascript -e "set volume output volume $MAYDAY_VOLUME without output muted"; }
restore() { case "$old" in ''|*[!0-9]*) ;; *) osascript -e "set volume output volume $old"; [ "$muted" = true ] && osascript -e 'set volume with output muted';; esac; }
siren() { for i in 1 2 3; do go && afplay /System/Library/Sounds/Sosumi.aiff; done; }
speak() { say -- "$MAYDAY_TEXT"; }
${LOOP}`;
const LINUX = `
old=$(pactl get-sink-volume @DEFAULT_SINK@ 2>/dev/null | grep -o '[0-9]*%' | head -n 1)
muted=$(pactl get-sink-mute @DEFAULT_SINK@ 2>/dev/null | grep -c yes)
loud() { pactl set-sink-mute @DEFAULT_SINK@ 0 2>/dev/null && pactl set-sink-volume @DEFAULT_SINK@ "$MAYDAY_VOLUME%" 2>/dev/null || amixer -q sset Master "$MAYDAY_VOLUME%" unmute 2>/dev/null; }
restore() { [ -n "$old" ] && pactl set-sink-volume @DEFAULT_SINK@ "$old" 2>/dev/null; [ "$muted" = 1 ] && pactl set-sink-mute @DEFAULT_SINK@ 1 2>/dev/null; }
siren() { f=/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga; [ -e "$f" ] && paplay "$f" 2>/dev/null; }
speak() { spd-say -w -- "$MAYDAY_TEXT" 2>/dev/null || espeak-ng -- "$MAYDAY_TEXT" 2>/dev/null || espeak -- "$MAYDAY_TEXT" 2>/dev/null; }
${LOOP}`;

// Full paths, because Windows looks in the current folder first and that can be an untrusted project.
const system32 = (...p: string[]) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...p);

function script(windows: string, posix: string, env: Record<string, string>, onExit?: (code: number | null) => void): ChildProcess {
  const [cmd, args] = process.platform === 'win32'
    ? [system32('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(windows, 'utf16le').toString('base64')]]
    : ['/bin/sh', ['-c', posix]];
  const child = spawn(cmd as string, args as string[], {
    env: { ...process.env, MAYDAY_PARENT: String(process.pid), ...env },
    stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32',
  });
  child.on('error', () => onExit?.(-1));
  child.on('exit', code => onExit?.(code));
  child.unref();
  return child;
}

function kill(child: ChildProcess) {
  if (child.exitCode !== null || !child.pid) return;
  try { if (process.platform === 'win32') child.kill(); else process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
}

/** `onFail` is called if the alarm script stops with an error, for example when there is no sound device. */
export function startAlarm({ text, volume, seconds }: AlarmOptions, onFail: () => void = () => {}): Alarm {
  const stopFile = path.join(os.tmpdir(), `open-mayday-${randomBytes(6).toString('hex')}.stop`);
  let done: () => void;
  const exited = new Promise<void>(r => { done = r; });
  let stopping = false;
  const child = script(WINDOWS, process.platform === 'darwin' ? MAC : LINUX, {
    MAYDAY_TEXT: text, MAYDAY_VOLUME: String(volume), MAYDAY_SECONDS: String(Math.ceil(seconds)), MAYDAY_STOP: stopFile,
  }, code => { done(); if (code && !stopping) onFail(); });
  return {
    async stop() {
      stopping = true;
      try { fs.writeFileSync(stopFile, ''); } catch { /* it is ended by force below */ }
      // Give the script time to put the volume back before forcing it to end.
      if (process.platform !== 'win32') kill(child);
      await Promise.race([exited, new Promise(r => setTimeout(r, 4000))]);
      kill(child);
      fs.rmSync(stopFile, { force: true });
    },
  };
}

/** Stops the computer from going to sleep in the middle of an incident. A closed laptop lid can still win. */
export function keepAwake(): () => void {
  const child = script(`
Add-Type -Name P -Namespace W -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
while (Get-Process -Id $env:MAYDAY_PARENT -ErrorAction SilentlyContinue) { [void][W.P]::SetThreadExecutionState(1); Start-Sleep 20 }
`, process.platform === 'darwin' ? 'exec caffeinate -i -w "$MAYDAY_PARENT"'
    : 'exec systemd-inhibit --what=sleep:idle --who=open-mayday --why="Emergency alert" tail --pid="$MAYDAY_PARENT" -f /dev/null', {});
  return () => kill(child);
}

export function openBrowser(url: string) {
  const [cmd, args] = process.platform === 'win32' ? [system32('rundll32.exe'), ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['/usr/bin/open', [url]] : ['xdg-open', [url]];
  const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true, windowsHide: true });
  child.on('error', () => {});
  child.unref();
}

import { spawn } from 'node:child_process';
import { safeKillPid } from './atomicFs.mjs';
import { loadSharedRulesJson } from './telemetryShared.mjs';

const SHARED_RULES = loadSharedRulesJson();
const FALLBACK_ALLOWED_PROCS = ['antigravity', 'code', 'code - insiders', 'cursor', 'electron'];
const FALLBACK_DENIED_PROCS = [
  'windowsterminal',
  'wt',
  'pwsh',
  'powershell',
  'cmd',
  'conhost',
  'mintty',
  'alacritty',
  'wezterm',
  'wezterm-gui',
  'kitty',
  'iterm',
  'iterm2',
  'hyper',
  'git-bash',
  'bash',
  'zsh',
  'wsl',
  'wslhost',
  'ssh',
  'pinentry',
  'putty',
  'mobaxterm',
];
const FALLBACK_SENSITIVE_TITLE_SRC =
  '(password|passphrase|pin[\\s_-]?entry|npm[\\s_-]?login|\\bsudo\\b|\\bssh\\b|\\bterminal\\b|\\bbash\\b|\\bzsh\\b|\\bwsl\\b|\\bpowershell\\b|\\bpwsh\\b|cmd\\.exe|command\\s+prompt|git\\s+bash|sign[\\s-]?in|log[\\s-]?in|oauth|2fa|totp|credential|keychain|bitwarden|1password|keepass|lastpass|\\.env\\b|secret|private[\\s_-]?key|id_rsa|\\bgpg\\b)';
const FALLBACK_ELECTRON_TITLE_SRC = '(?:^|\\s[-–—|]\\s)Antigravity$';
const FALLBACK_ELECTRON_EXE_SRC = '[\\\\/]antigravity[\\\\/]';

/**
 * Allowlist key probes: 21-key HUD deck + 103-VK full-size 104/108-key extended map
 * (A-Z, 0-9, punctuation, L/R modifiers, F1-F12, nav/arrows, full numpad; note NumpadEnter
 * shares VK_RETURN 0x0D with Enter under GetAsyncKeyState and is tracked distinctly via DOM e.code).
 *
 * SECURITY & PRIVACY GUARANTEES (S3, S4, T7, P4-ps):
 * - Strictly disabled by default (requires explicit GCP_ENABLE_GLOBAL_KEY_MONITOR=1 on Windows;
 *   server enforces this on POST /api/keymonitor and returns 403 without it).
 * - Never writes keystrokes to disk, never captures IME text or clipboard, and emits only ephemeral
 *   bitmasks for animation while an allowed IDE foreground window is active.
 * - Explicit terminal/shell/password exclusion (S3):
 *   1. Denylists terminal/shell processes: WindowsTerminal, wt, pwsh, powershell, cmd, conhost,
 *      mintty, alacritty, wezterm, wezterm-gui, kitty, iterm, hyper, bash, zsh, wsl, ssh, pinentry.
 *   2. Denylists sensitive window titles: password, passphrase, sign-in/login, npm login, sudo,
 *      ssh, pinentry, terminal, bash, zsh, wsl, powershell, pwsh, cmd.exe, command prompt, git bash,
 *      oauth, 2fa, totp, credential, keychain, bitwarden, 1password, keepass, lastpass, .env, secret,
 *      private key, id_rsa, gpg.
 *   3. VS Code / Cursor / Antigravity integrated-terminal caveat: Win32 GetWindowText cannot inspect
 *      which internal IDE pane holds focus, so ANY IDE window whose title mentions terminal/shell/
 *      ssh/sudo/login/password indicators is skipped conservatively by default (editor-only posture;
 *      if focus moves into a plain integrated terminal pane without changing window title, disable
 *      global probing via env var).
 * - Parent lifetime coupling (T7): PowerShell holds a .NET Process handle to the spawning Node PID
 *   and exits immediately once `HasExited` is true (immune to hard crashes and PID reuse).
 */
export const MONITORED_KEYS = [
  { code: 'Escape', vk: 0x1b, label: 'Esc', side: 'left' },
  { code: 'KeyQ', vk: 0x51, label: 'Q', side: 'left' },
  { code: 'KeyW', vk: 0x57, label: 'W', side: 'left' },
  { code: 'KeyE', vk: 0x45, label: 'E', side: 'left' },
  { code: 'KeyR', vk: 0x52, label: 'R', side: 'left' },
  { code: 'Backspace', vk: 0x08, label: 'Bksp', side: 'right' },

  { code: 'Tab', vk: 0x09, label: 'Tab', side: 'left' },
  { code: 'KeyA', vk: 0x41, label: 'A', side: 'left' },
  { code: 'KeyS', vk: 0x53, label: 'S', side: 'left' },
  { code: 'KeyD', vk: 0x44, label: 'D', side: 'left' },
  { code: 'KeyF', vk: 0x46, label: 'F', side: 'left' },
  { code: 'Enter', vk: 0x0d, label: 'Enter', side: 'right' },

  { code: 'ShiftLeft', vk: 0x10, label: 'Shift', side: 'left' },
  { code: 'KeyZ', vk: 0x5a, label: 'Z', side: 'left' },
  { code: 'KeyX', vk: 0x58, label: 'X', side: 'left' },
  { code: 'KeyC', vk: 0x43, label: 'C', side: 'left' },
  { code: 'KeyV', vk: 0x56, label: 'V', side: 'left' },
  { code: 'Slash', vk: 0xbf, label: '/', side: 'right' },

  { code: 'ControlLeft', vk: 0x11, label: 'Ctrl', side: 'left' },
  { code: 'AltLeft', vk: 0x12, label: 'Alt', side: 'left' },
  { code: 'Space', vk: 0x20, label: 'Space', side: 'space' },
];

const LEFT_MODIFIER_VKS = {
  ShiftLeft: 0xa0,
  ControlLeft: 0xa2,
  AltLeft: 0xa4,
};

export const EXTENDED_KEYS = [
  // Indices 0..44 preserved for bit-position backward compatibility; L-modifiers use distinct VKs.
  ...MONITORED_KEYS.map((k) => (LEFT_MODIFIER_VKS[k.code] ? { ...k, vk: LEFT_MODIFIER_VKS[k.code] } : k)),
  { code: 'KeyT', vk: 0x54, label: 'T', side: 'left' },
  { code: 'KeyY', vk: 0x59, label: 'Y', side: 'right' },
  { code: 'KeyU', vk: 0x55, label: 'U', side: 'right' },
  { code: 'KeyI', vk: 0x49, label: 'I', side: 'right' },
  { code: 'KeyO', vk: 0x4f, label: 'O', side: 'right' },
  { code: 'KeyP', vk: 0x50, label: 'P', side: 'right' },
  { code: 'KeyG', vk: 0x47, label: 'G', side: 'left' },
  { code: 'KeyH', vk: 0x48, label: 'H', side: 'right' },
  { code: 'KeyJ', vk: 0x4a, label: 'J', side: 'right' },
  { code: 'KeyK', vk: 0x4b, label: 'K', side: 'right' },
  { code: 'KeyL', vk: 0x4c, label: 'L', side: 'right' },
  { code: 'KeyB', vk: 0x42, label: 'B', side: 'left' },
  { code: 'KeyN', vk: 0x4e, label: 'N', side: 'right' },
  { code: 'KeyM', vk: 0x4d, label: 'M', side: 'right' },
  { code: 'Digit1', vk: 0x31, label: '1', side: 'left' },
  { code: 'Digit2', vk: 0x32, label: '2', side: 'left' },
  { code: 'Digit3', vk: 0x33, label: '3', side: 'left' },
  { code: 'Digit4', vk: 0x34, label: '4', side: 'left' },
  { code: 'Digit5', vk: 0x35, label: '5', side: 'left' },
  { code: 'Digit6', vk: 0x36, label: '6', side: 'right' },
  { code: 'Digit7', vk: 0x37, label: '7', side: 'right' },
  { code: 'Digit8', vk: 0x38, label: '8', side: 'right' },
  { code: 'Digit9', vk: 0x39, label: '9', side: 'right' },
  { code: 'Digit0', vk: 0x30, label: '0', side: 'right' },
  // Punctuation (Slash 0xBF is already at index 17)
  { code: 'Backquote', vk: 0xc0, label: '`', side: 'left' },
  { code: 'Minus', vk: 0xbd, label: '-', side: 'right' },
  { code: 'Equal', vk: 0xbb, label: '=', side: 'right' },
  { code: 'BracketLeft', vk: 0xdb, label: '[', side: 'right' },
  { code: 'BracketRight', vk: 0xdd, label: ']', side: 'right' },
  { code: 'Backslash', vk: 0xdc, label: '\\', side: 'right' },
  { code: 'Semicolon', vk: 0xba, label: ';', side: 'right' },
  { code: 'Quote', vk: 0xde, label: "'", side: 'right' },
  { code: 'Comma', vk: 0xbc, label: ',', side: 'right' },
  { code: 'Period', vk: 0xbe, label: '.', side: 'right' },
  // Locks & right/system modifiers
  { code: 'CapsLock', vk: 0x14, label: 'Caps', side: 'left' },
  { code: 'ShiftRight', vk: 0xa1, label: 'RShift', side: 'right' },
  { code: 'ControlRight', vk: 0xa3, label: 'RCtrl', side: 'right' },
  { code: 'AltRight', vk: 0xa5, label: 'RAlt', side: 'right' },
  { code: 'MetaLeft', vk: 0x5b, label: 'Win', side: 'left' },
  { code: 'MetaRight', vk: 0x5c, label: 'RWin', side: 'right' },
  { code: 'ContextMenu', vk: 0x5d, label: 'Menu', side: 'right' },
  // Function row F1-F12
  { code: 'F1', vk: 0x70, label: 'F1', side: 'left' },
  { code: 'F2', vk: 0x71, label: 'F2', side: 'left' },
  { code: 'F3', vk: 0x72, label: 'F3', side: 'left' },
  { code: 'F4', vk: 0x73, label: 'F4', side: 'left' },
  { code: 'F5', vk: 0x74, label: 'F5', side: 'left' },
  { code: 'F6', vk: 0x75, label: 'F6', side: 'left' },
  { code: 'F7', vk: 0x76, label: 'F7', side: 'right' },
  { code: 'F8', vk: 0x77, label: 'F8', side: 'right' },
  { code: 'F9', vk: 0x78, label: 'F9', side: 'right' },
  { code: 'F10', vk: 0x79, label: 'F10', side: 'right' },
  { code: 'F11', vk: 0x7a, label: 'F11', side: 'right' },
  { code: 'F12', vk: 0x7b, label: 'F12', side: 'right' },
  // System keys
  { code: 'PrintScreen', vk: 0x2c, label: 'PrtSc', side: 'right' },
  { code: 'ScrollLock', vk: 0x91, label: 'ScrLk', side: 'right' },
  { code: 'Pause', vk: 0x13, label: 'Pause', side: 'right' },
  // Navigation & arrow cluster
  { code: 'Insert', vk: 0x2d, label: 'Ins', side: 'right' },
  { code: 'Home', vk: 0x24, label: 'Home', side: 'right' },
  { code: 'PageUp', vk: 0x21, label: 'PgUp', side: 'right' },
  { code: 'Delete', vk: 0x2e, label: 'Del', side: 'right' },
  { code: 'End', vk: 0x23, label: 'End', side: 'right' },
  { code: 'PageDown', vk: 0x22, label: 'PgDn', side: 'right' },
  { code: 'ArrowUp', vk: 0x26, label: 'Up', side: 'right' },
  { code: 'ArrowDown', vk: 0x28, label: 'Down', side: 'right' },
  { code: 'ArrowLeft', vk: 0x25, label: 'Left', side: 'right' },
  { code: 'ArrowRight', vk: 0x27, label: 'Right', side: 'right' },
  // Full Numpad (NumpadEnter shares VK_RETURN 0x0D with Enter under GetAsyncKeyState)
  { code: 'NumLock', vk: 0x90, label: 'Num', side: 'right' },
  { code: 'NumpadDivide', vk: 0x6f, label: 'Num/', side: 'right' },
  { code: 'NumpadMultiply', vk: 0x6a, label: 'Num*', side: 'right' },
  { code: 'NumpadSubtract', vk: 0x6d, label: 'Num-', side: 'right' },
  { code: 'NumpadAdd', vk: 0x6b, label: 'Num+', side: 'right' },
  { code: 'NumpadDecimal', vk: 0x6e, label: 'Num.', side: 'right' },
  { code: 'Numpad0', vk: 0x60, label: 'Num0', side: 'right' },
  { code: 'Numpad1', vk: 0x61, label: 'Num1', side: 'right' },
  { code: 'Numpad2', vk: 0x62, label: 'Num2', side: 'right' },
  { code: 'Numpad3', vk: 0x63, label: 'Num3', side: 'right' },
  { code: 'Numpad4', vk: 0x64, label: 'Num4', side: 'right' },
  { code: 'Numpad5', vk: 0x65, label: 'Num5', side: 'right' },
  { code: 'Numpad6', vk: 0x66, label: 'Num6', side: 'right' },
  { code: 'Numpad7', vk: 0x67, label: 'Num7', side: 'right' },
  { code: 'Numpad8', vk: 0x68, label: 'Num8', side: 'right' },
  { code: 'Numpad9', vk: 0x69, label: 'Num9', side: 'right' },
];

const MASK_BITS_PER_WORD = 30;
const MASK_WORD_COUNT = Math.ceil(EXTENDED_KEYS.length / MASK_BITS_PER_WORD);
const MONITORED_CODE_SET = new Set(MONITORED_KEYS.map((k) => k.code));

export const DEFAULT_ALLOWED_FOREGROUND_PROCESSES = Array.isArray(SHARED_RULES.allowedProcesses) && SHARED_RULES.allowedProcesses.length > 0
  ? SHARED_RULES.allowedProcesses.map((p) => String(p).trim().toLowerCase().replace(/\.exe$/i, '')).filter(Boolean)
  : FALLBACK_ALLOWED_PROCS;

export const DENIED_TERMINAL_PROCESSES = Array.isArray(SHARED_RULES.deniedProcesses) && SHARED_RULES.deniedProcesses.length > 0
  ? SHARED_RULES.deniedProcesses.map((p) => String(p).trim().toLowerCase().replace(/\.exe$/i, '')).filter(Boolean)
  : FALLBACK_DENIED_PROCS;

const _rawSensitiveSrc = typeof SHARED_RULES.sensitiveTitlePattern === 'string' && SHARED_RULES.sensitiveTitlePattern.trim()
  ? SHARED_RULES.sensitiveTitlePattern.trim().replace(/^\(\?i\)/, '')
  : FALLBACK_SENSITIVE_TITLE_SRC;

export const SENSITIVE_WINDOW_TITLE_RE_STR = `(?i)${_rawSensitiveSrc}`;

export const SENSITIVE_WINDOW_TITLE_RE = new RegExp(_rawSensitiveSrc, 'i');

const _rawElectronTitleSrc = typeof SHARED_RULES.electronTitlePattern === 'string' && SHARED_RULES.electronTitlePattern.trim()
  ? SHARED_RULES.electronTitlePattern.trim().replace(/^\(\?i\)/, '')
  : FALLBACK_ELECTRON_TITLE_SRC;
const _rawElectronExeSrc = typeof SHARED_RULES.electronExePattern === 'string' && SHARED_RULES.electronExePattern.trim()
  ? SHARED_RULES.electronExePattern.trim().replace(/^\(\?i\)/, '')
  : FALLBACK_ELECTRON_EXE_SRC;
const ELECTRON_TITLE_RE = new RegExp(_rawElectronTitleSrc, 'i');
const ELECTRON_EXE_RE = new RegExp(_rawElectronExeSrc, 'i');

const DENIED_PROC_SET = new Set(DENIED_TERMINAL_PROCESSES.map((p) => p.toLowerCase()));

export function isForegroundWindowAllowedForKeyProbe(
  processName,
  windowTitle,
  {
    allowedProcesses = DEFAULT_ALLOWED_FOREGROUND_PROCESSES,
    exePath = '',
  } = {},
) {
  const pname = String(processName || '').trim().toLowerCase().replace(/\.exe$/i, '');
  if (!pname || DENIED_PROC_SET.has(pname)) return false;
  const allowSet = new Set(
    (Array.isArray(allowedProcesses) && allowedProcesses.length
      ? allowedProcesses
      : DEFAULT_ALLOWED_FOREGROUND_PROCESSES
    ).map((p) => String(p).trim().toLowerCase().replace(/\.exe$/i, '')),
  );
  if (!allowSet.has(pname)) return false;
  const title = String(windowTitle || '');
  if (SENSITIVE_WINDOW_TITLE_RE.test(title)) return false;
  if (pname === 'electron') {
    const isAgExe = ELECTRON_EXE_RE.test(String(exePath || ''));
    const isAgTitle = ELECTRON_TITLE_RE.test(title);
    return isAgExe || isAgTitle;
  }
  return true;
}

export function buildPowerShellScript({
  allowedProcesses = DEFAULT_ALLOWED_FOREGROUND_PROCESSES,
  parentPid = process.pid,
} = {}) {
  const vkList = EXTENDED_KEYS.map((k) => `0x${k.vk.toString(16)}`).join(', ');
  const procLiterals = (Array.isArray(allowedProcesses) && allowedProcesses.length
    ? allowedProcesses
    : DEFAULT_ALLOWED_FOREGROUND_PROCESSES
  )
    .map((p) => `'${String(p).toLowerCase().replace(/\.exe$/i, '').replace(/'/g, "''")}'`)
    .join(', ');
  const deniedLiterals = DENIED_TERMINAL_PROCESSES
    .map((p) => `'${String(p).toLowerCase().replace(/'/g, "''")}'`)
    .join(', ');
  const safeParentPid = Number.isInteger(Number(parentPid)) && Number(parentPid) > 0 ? Number(parentPid) : 0;
  const zeroMaskLine = Array(MASK_WORD_COUNT).fill('0').join(',');
  const psSensitive = SENSITIVE_WINDOW_TITLE_RE_STR.replace(/'/g, "''");
  const psElectronTitle = `(?i)${_rawElectronTitleSrc.replace(/'/g, "''")}`;
  const psElectronExe = `(?i)${_rawElectronExeSrc.replace(/'/g, "''")}`;
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$parentPid = ${safeParentPid}
$parentProc = $null
if ($parentPid -gt 0) {
  try {
    $parentProc = [System.Diagnostics.Process]::GetProcessById($parentPid)
  } catch {
    exit 0
  }
}
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class GcpKeyProbe {
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
}
"@
$vks = @(${vkList})
$wordCount = ${MASK_WORD_COUNT}
$allowedProcs = [System.Collections.Generic.HashSet[string]]::new([string[]]@(${procLiterals}), [System.StringComparer]::OrdinalIgnoreCase)
$deniedProcs = [System.Collections.Generic.HashSet[string]]::new([string[]]@(${deniedLiterals}), [System.StringComparer]::OrdinalIgnoreCase)
$sensitiveTitleRe = [regex]'${psSensitive}'
$electronTitleRe = [regex]'${psElectronTitle}'
$electronExeRe = [regex]'${psElectronExe}'
$prev = New-Object int[] $wordCount
for ($w = 0; $w -lt $wordCount; $w++) { $prev[$w] = -1 }
$lastFgHwnd = [IntPtr]::Zero
$lastFgAllowed = $false
$lastFgCheckTick = 0L
$lastParentCheckTick = 0L
$idlePolls = 0
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while ($true) {
  $nowTick = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($parentProc -ne $null -and ($nowTick - $lastParentCheckTick) -ge 1000) {
    $lastParentCheckTick = $nowTick
    try {
      if ($parentProc.HasExited) { break }
    } catch {
      break
    }
  }
  $fgHwnd = [GcpKeyProbe]::GetForegroundWindow()
  if ($fgHwnd -ne $lastFgHwnd -or ($nowTick - $lastFgCheckTick) -ge 350) {
    $lastFgHwnd = $fgHwnd
    $lastFgCheckTick = $nowTick
    $lastFgAllowed = $false
    if ($fgHwnd -ne [IntPtr]::Zero) {
      [uint32]$fgPid = 0
      [void][GcpKeyProbe]::GetWindowThreadProcessId($fgHwnd, [ref]$fgPid)
      if ($fgPid -gt 0) {
        $p = $null
        try {
          $p = [System.Diagnostics.Process]::GetProcessById([int]$fgPid)
          $pname = $p.ProcessName
          if (-not $deniedProcs.Contains($pname) -and $allowedProcs.Contains($pname)) {
            $sb = [System.Text.StringBuilder]::new(256)
            [void][GcpKeyProbe]::GetWindowText($fgHwnd, $sb, 256)
            $title = $sb.ToString()
            if (-not $sensitiveTitleRe.IsMatch($title)) {
              if ($pname -ieq 'electron') {
                $exePath = ''
                try { $exePath = [string]$p.MainModule.FileName } catch {}
                $lastFgAllowed = $electronExeRe.IsMatch($exePath) -or $electronTitleRe.IsMatch($title)
              } else {
                $lastFgAllowed = $true
              }
            }
          }
        } catch {
          $lastFgAllowed = $false
        } finally {
          if ($p -ne $null) { try { $p.Dispose() } catch {} }
        }
      }
    }
  }

  if (-not $lastFgAllowed) {
    $needZero = $false
    for ($w = 0; $w -lt $wordCount; $w++) {
      if ($prev[$w] -gt 0 -or $prev[$w] -eq -1) { $needZero = $true; break }
    }
    if ($needZero) {
      [Console]::Out.WriteLine('MASK:${zeroMaskLine}')
      [Console]::Out.Flush()
      for ($w = 0; $w -lt $wordCount; $w++) { $prev[$w] = 0 }
    }
    $idlePolls = 0
    Start-Sleep -Milliseconds 250
    continue
  }

  $cur = New-Object int[] $wordCount
  for ($i = 0; $i -lt $vks.Length; $i++) {
    if (([GcpKeyProbe]::GetAsyncKeyState($vks[$i]) -band 0x8000) -ne 0) {
      $wi = [int][Math]::Floor($i / ${MASK_BITS_PER_WORD})
      $bi = $i - ($wi * ${MASK_BITS_PER_WORD})
      $cur[$wi] = $cur[$wi] -bor (1 -shl $bi)
    }
  }
  $diff = $false
  $allZero = $true
  for ($w = 0; $w -lt $wordCount; $w++) {
    if ($cur[$w] -ne $prev[$w]) { $diff = $true }
    if ($cur[$w] -ne 0) { $allZero = $false }
  }
  if ($diff) {
    [Console]::Out.WriteLine('MASK:' + ($cur -join ','))
    [Console]::Out.Flush()
    for ($w = 0; $w -lt $wordCount; $w++) { $prev[$w] = $cur[$w] }
    $idlePolls = 0
  } elseif ($allZero) {
    $idlePolls += 1
  } else {
    $idlePolls = 0
  }
  Start-Sleep -Milliseconds ($(if ($idlePolls -gt 120) { 65 } else { 45 }))
}
`.trim();
}

export function decodeBitmaskToCodes(mask) {
  const codes = [];
  for (let i = 0; i < MONITORED_KEYS.length; i += 1) {
    if ((mask & (1 << i)) !== 0) {
      codes.push(MONITORED_KEYS[i].code);
    }
  }
  return codes;
}

export function decodeExtendedBitmaskToCodes(...rawWords) {
  const words = Array.isArray(rawWords[0]) ? rawWords[0] : rawWords;
  const codes = [];
  for (let i = 0; i < EXTENDED_KEYS.length; i += 1) {
    const wi = Math.floor(i / MASK_BITS_PER_WORD);
    const bi = i % MASK_BITS_PER_WORD;
    const mask = Number(words[wi]) || 0;
    if ((mask & (1 << bi)) !== 0) codes.push(EXTENDED_KEYS[i].code);
  }
  return codes;
}

export function createKeyMonitor({
  onChange,
  onStatus,
  enabled = false,
  allowedProcesses = DEFAULT_ALLOWED_FOREGROUND_PROCESSES,
} = {}) {
  const supported = process.platform === 'win32';
  let isEnabled = Boolean(enabled) && supported;
  let active = false;
  let lastError = '';
  let child = null;
  let prevWords = Array(MASK_WORD_COUNT).fill(0);
  let stdoutBuf = '';

  function getStatus() {
    return {
      supported,
      enabled: isEnabled,
      active,
      error: lastError || undefined,
      keyCount: MONITORED_KEYS.length,
      extendedKeyCount: EXTENDED_KEYS.length,
    };
  }

  function emitStatus() {
    if (typeof onStatus === 'function') {
      onStatus(getStatus());
    }
  }

  function handleMasks(rawWords) {
    const curWords = Array.from({ length: MASK_WORD_COUNT }, (_, wi) => Number(rawWords?.[wi]) || 0);
    if (curWords.every((val, wi) => val === prevWords[wi])) return;
    const changed = [];
    for (let i = 0; i < EXTENDED_KEYS.length; i += 1) {
      const wi = Math.floor(i / MASK_BITS_PER_WORD);
      const bi = i % MASK_BITS_PER_WORD;
      const bit = 1 << bi;
      const wasDown = (prevWords[wi] & bit) !== 0;
      const isDown = (curWords[wi] & bit) !== 0;
      if (wasDown !== isDown) {
        changed.push({ code: EXTENDED_KEYS[i].code, down: isDown });
      }
    }
    prevWords = curWords;
    const extendedPressedCodes = decodeExtendedBitmaskToCodes(curWords);
    const pressedCodes = extendedPressedCodes.filter((c) => MONITORED_CODE_SET.has(c));
    if (typeof onChange === 'function') {
      onChange({
        pressedCodes,
        extendedPressedCodes,
        changed,
        ts: Date.now(),
      });
    }
  }

  function stopProcess() {
    const proc = child;
    child = null;
    active = false;
    stdoutBuf = '';
    if (prevWords.some((val) => val !== 0)) {
      handleMasks(Array(MASK_WORD_COUNT).fill(0));
    }
    if (proc && !proc.killed) {
      try {
        // S9: Direct ChildProcess handle is preferred; verify powershell identity if falling back to PID kill.
        if (proc.pid && proc.exitCode === null) {
          const res = safeKillPid(proc.pid, { namePattern: /^(?:powershell|pwsh)(?:\.exe)?$/i });
          if (!res.killed && res.reason === 'identity_mismatch') return;
          if (!res.killed) proc.kill();
        } else {
          proc.kill();
        }
      } catch {}
    }
  }

  function start() {
    if (!supported) {
      isEnabled = false;
      active = false;
      lastError = 'Global key probe is Windows-only';
      emitStatus();
      return getStatus();
    }
    if (!isEnabled || child) {
      emitStatus();
      return getStatus();
    }

    lastError = '';
    const script = buildPowerShellScript({ allowedProcesses });

    try {
      // Pass readable script over stdin (`-Command -`) instead of `-EncodedCommand`
      // to reduce obfuscation heuristics in AV/EDR scanners and ease auditing.
      const proc = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-OutputFormat',
          'Text',
          '-WindowStyle',
          'Hidden',
          '-Command',
          '-',
        ],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      child = proc;
      proc.stdin.on('error', () => {});
      proc.stdin.end(`${script}\n\n`, 'utf8');

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        if (child !== proc) return;
        stdoutBuf += chunk;
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (line === 'READY') {
            active = true;
            lastError = '';
            emitStatus();
          } else if (line.startsWith('MASK:')) {
            const parts = line.slice(5).split(',').map((p) => Number.parseInt(p || '0', 10));
            if (parts.length >= 2 && parts.every(Number.isFinite)) {
              handleMasks(parts);
            }
          }
        }
      });

      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        if (child !== proc) return;
        const msg = String(chunk || '').trim();
        if (msg && !/^#<\s*CLIXML|^<Objs[\s>]/i.test(msg)) {
          lastError = msg.slice(0, 200);
        }
      });

      proc.on('error', (err) => {
        if (child !== proc) return;
        lastError = err.message;
        child = null;
        active = false;
        isEnabled = false;
        emitStatus();
      });

      proc.on('exit', (code) => {
        if (child !== proc) return;
        child = null;
        active = false;
        if (code && code !== 0 && isEnabled) {
          lastError = lastError || `Key monitor exited with code ${code}`;
          isEnabled = false;
        }
        emitStatus();
      });
    } catch (err) {
      lastError = err?.message || String(err);
      active = false;
      isEnabled = false;
      emitStatus();
    }

    return getStatus();
  }

  function setEnabled(nextEnabled) {
    const target = Boolean(nextEnabled) && supported;
    if (target === isEnabled && (!target || child)) {
      return getStatus();
    }
    isEnabled = target;
    if (isEnabled) {
      start();
    } else {
      stopProcess();
      emitStatus();
    }
    return getStatus();
  }

  function stop() {
    isEnabled = false;
    stopProcess();
  }

  return {
    start,
    stop,
    setEnabled,
    getStatus,
  };
}

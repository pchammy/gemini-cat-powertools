import { spawn } from 'node:child_process';

/**
 * Allowlist key probes: 21-key HUD deck + 45-key extended desk keyboard (A-Z, 0-9, controls).
 * Disabled by default; when enabled on Windows, restricts polling strictly to allowed
 * foreground IDE processes (Antigravity / VS Code) so password boxes & other apps are never observed.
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

export const EXTENDED_KEYS = [
  ...MONITORED_KEYS,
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
];

const MONITORED_CODE_SET = new Set(MONITORED_KEYS.map((k) => k.code));

export const DEFAULT_ALLOWED_FOREGROUND_PROCESSES = [
  'antigravity',
  'code',
  'code - insiders',
  'cursor',
  'electron',
];

function buildPowerShellScript({ allowedProcesses = DEFAULT_ALLOWED_FOREGROUND_PROCESSES } = {}) {
  const vkList = EXTENDED_KEYS.map((k) => `0x${k.vk.toString(16)}`).join(', ');
  const procLiterals = (Array.isArray(allowedProcesses) && allowedProcesses.length
    ? allowedProcesses
    : DEFAULT_ALLOWED_FOREGROUND_PROCESSES
  )
    .map((p) => `'${String(p).toLowerCase().replace(/'/g, "''")}'`)
    .join(', ');
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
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
$allowedProcs = [System.Collections.Generic.HashSet[string]]::new([string[]]@(${procLiterals}), [System.StringComparer]::OrdinalIgnoreCase)
$prevLo = -1
$prevHi = -1
$lastFgHwnd = [IntPtr]::Zero
$lastFgAllowed = $false
$lastFgCheckTick = 0L
$idlePolls = 0
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while ($true) {
  $fgHwnd = [GcpKeyProbe]::GetForegroundWindow()
  $nowTick = [Environment]::TickCount64
  if ($fgHwnd -ne $lastFgHwnd -or ($nowTick - $lastFgCheckTick) -ge 250) {
    $lastFgHwnd = $fgHwnd
    $lastFgCheckTick = $nowTick
    $lastFgAllowed = $false
    if ($fgHwnd -ne [IntPtr]::Zero) {
      [uint32]$fgPid = 0
      [void][GcpKeyProbe]::GetWindowThreadProcessId($fgHwnd, [ref]$fgPid)
      if ($fgPid -gt 0) {
        try {
          $p = [System.Diagnostics.Process]::GetProcessById([int]$fgPid)
          $pname = $p.ProcessName
          if ($allowedProcs.Contains($pname)) {
            if ($pname -ieq 'electron') {
              $sb = [System.Text.StringBuilder]::new(256)
              [void][GcpKeyProbe]::GetWindowText($fgHwnd, $sb, 256)
              $lastFgAllowed = $sb.ToString() -match '(?i)Antigravity'
            } else {
              $lastFgAllowed = $true
            }
          }
        } catch {
          $lastFgAllowed = $false
        }
      }
    }
  }

  if (-not $lastFgAllowed) {
    if ($prevLo -gt 0 -or $prevHi -gt 0 -or $prevLo -eq -1) {
      [Console]::Out.WriteLine('MASK:0,0')
      [Console]::Out.Flush()
      $prevLo = 0
      $prevHi = 0
    }
    $idlePolls = 0
    Start-Sleep -Milliseconds 120
    continue
  }

  $lo = 0
  $hi = 0
  for ($i = 0; $i -lt $vks.Length; $i++) {
    if (([GcpKeyProbe]::GetAsyncKeyState($vks[$i]) -band 0x8000) -ne 0) {
      if ($i -lt 30) {
        $lo = $lo -bor (1 -shl $i)
      } else {
        $hi = $hi -bor (1 -shl ($i - 30))
      }
    }
  }
  if ($lo -ne $prevLo -or $hi -ne $prevHi) {
    [Console]::Out.WriteLine("MASK:$lo,$hi")
    [Console]::Out.Flush()
    $prevLo = $lo
    $prevHi = $hi
    $idlePolls = 0
  } elseif ($lo -eq 0 -and $hi -eq 0) {
    $idlePolls += 1
  } else {
    $idlePolls = 0
  }
  Start-Sleep -Milliseconds ($(if ($idlePolls -gt 180) { 50 } else { 16 }))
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

export function decodeExtendedBitmaskToCodes(loMask, hiMask = 0) {
  const codes = [];
  const lo = Number(loMask) || 0;
  const hi = Number(hiMask) || 0;
  for (let i = 0; i < EXTENDED_KEYS.length; i += 1) {
    if (i < 30) {
      if ((lo & (1 << i)) !== 0) codes.push(EXTENDED_KEYS[i].code);
    } else {
      if ((hi & (1 << (i - 30))) !== 0) codes.push(EXTENDED_KEYS[i].code);
    }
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
  let prevLo = 0;
  let prevHi = 0;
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

  function handleMasks(lo, hi) {
    if (lo === prevLo && hi === prevHi) return;
    const changed = [];
    for (let i = 0; i < EXTENDED_KEYS.length; i += 1) {
      const bit = i < 30 ? 1 << i : 1 << (i - 30);
      const prev = i < 30 ? prevLo : prevHi;
      const cur = i < 30 ? lo : hi;
      const wasDown = (prev & bit) !== 0;
      const isDown = (cur & bit) !== 0;
      if (wasDown !== isDown) {
        changed.push({ code: EXTENDED_KEYS[i].code, down: isDown });
      }
    }
    prevLo = lo;
    prevHi = hi;
    const extendedPressedCodes = decodeExtendedBitmaskToCodes(lo, hi);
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
    if (prevLo !== 0 || prevHi !== 0) {
      handleMasks(0, 0);
    }
    if (proc && !proc.killed) {
      try {
        proc.kill();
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
    const encoded = Buffer.from(script, 'utf16le').toString('base64');

    try {
      const proc = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-OutputFormat',
          'Text',
          '-WindowStyle',
          'Hidden',
          '-EncodedCommand',
          encoded,
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      child = proc;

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
            const parts = line.slice(5).split(',');
            const lo = Number.parseInt(parts[0] || '0', 10);
            const hi = Number.parseInt(parts[1] || '0', 10);
            if (Number.isFinite(lo) && Number.isFinite(hi)) {
              handleMasks(lo, hi);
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

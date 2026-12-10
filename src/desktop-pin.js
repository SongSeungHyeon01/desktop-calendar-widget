// Win32 창 제어 도우미. 네이티브 모듈 없이 백그라운드 PowerShell 하나를 띄워 처리합니다.
//  - bottom(): 창을 다른 모든 창 뒤(바탕화면 바로 위)로 보냄  (SetWindowPos HWND_BOTTOM)
//  - blur(on): 창 뒤 배경을 흐리게 비춤 (SetWindowCompositionAttribute)
//    Windows 11 기본 아크릴은 창이 비활성일 때 회색으로 바뀌지만, 이 방식은 항상 흐림이 유지됩니다.
const { spawn } = require('child_process');

class DesktopPin {
  constructor(win) {
    const buf = win.getNativeWindowHandle();
    const hwnd = buf.length === 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
    const script = [
      "$ProgressPreference = 'SilentlyContinue'",
      "Add-Type -TypeDefinition @'",
      'using System; using System.Runtime.InteropServices;',
      'public static class GCPin {',
      '  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);',
      '  [StructLayout(LayoutKind.Sequential)] public struct Accent { public int State; public int Flags; public int Color; public int Anim; }',
      '  [StructLayout(LayoutKind.Sequential)] public struct Data { public int Attr; public IntPtr Ptr; public int Size; }',
      '  [DllImport("user32.dll")] public static extern int SetWindowCompositionAttribute(IntPtr h, ref Data d);',
      '  public static void Blur(IntPtr h, int state) {',
      '    var a = new Accent { State = state };',
      '    int size = Marshal.SizeOf(a); IntPtr p = Marshal.AllocHGlobal(size);',
      '    Marshal.StructureToPtr(a, p, false);',
      '    var d = new Data { Attr = 19, Ptr = p, Size = size };', // WCA_ACCENT_POLICY
      '    SetWindowCompositionAttribute(h, ref d); Marshal.FreeHGlobal(p);',
      '  }',
      '}',
      "'@",
      `$h = [IntPtr]::new([Int64]${hwnd})`,
      'while ($true) {',
      '  $line = [Console]::In.ReadLine()',
      '  if ($line -eq $null) { break }',
      // HWND_BOTTOM = 1, SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE = 0x13
      "  if ($line -eq 'b') { [void][GCPin]::SetWindowPos($h, [IntPtr]1, 0, 0, 0, 0, 0x13) }",
      // ACCENT_ENABLE_BLURBEHIND = 3, ACCENT_DISABLED = 0
      "  if ($line -eq 'g1') { [GCPin]::Blur($h, 3) }",
      "  if ($line -eq 'g0') { [GCPin]::Blur($h, 0) }",
      '}',
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    this.proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] }
    );
    this.proc.stderr.on('data', (d) => console.error('[desktop-pin]', d.toString()));
    this.proc.on('exit', () => { this.proc = null; });
  }

  send(cmd) {
    if (this.proc && this.proc.stdin.writable) this.proc.stdin.write(cmd + '\n');
  }

  bottom() { this.send('b'); }
  blur(on) { this.send(on ? 'g1' : 'g0'); }

  dispose() {
    if (!this.proc) return;
    this.proc.stdin.end();
    this.proc.kill();
    this.proc = null;
  }
}

module.exports = DesktopPin;
